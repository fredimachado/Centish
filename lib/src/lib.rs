#[cfg(test)]
mod boost;
mod cabinet;
mod controller;
mod double;
mod filters;
mod gate;
mod graphic;
mod network;
#[cfg(test)]
mod one_pole;
mod preamp;
mod processor;
mod triode;

pub use controller::PluginController;
pub use processor::PluginProcessor;

fn migrate(from: u32, doc: &mut soundor::Document) {
    use soundor::json::Json;

    if from < 2
        && matches!(doc.state("compareOther"), Some(Json::Object(_)))
        && let Some(Json::Object(members)) = doc.state_mut("compareOther")
    {
        for (key, value) in [
            ("inputBoost", Json::from(false)),
            ("boostType", Json::from("neutral")),
            ("boostLevel", Json::from(12)),
        ] {
            if !members.iter().any(|(name, _)| name == key) {
                members.push((key.to_owned(), value));
            }
        }
    }
}

soundor::export!(PluginProcessor, PluginController, migrate);

#[cfg(test)]
mod tests {
    use super::migrate;
    use soundor::Document;
    use soundor::json::Json;

    fn compare_member<'a>(doc: &'a Document, key: &str) -> Option<&'a Json> {
        let Json::Object(members) = doc.state("compareOther")? else {
            return None;
        };
        members
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
    }

    #[test]
    fn migration_fills_missing_boost_members_without_changing_the_setup() {
        let source = r#"{"version":1,"kind":"project","schema":1,"parameters":{"leadDrive":6.5},"state":{"compareSide":"b","compareOther":{"volume":4,"treble":2.5,"leadFat":true,"eq":"in","extra":"keep","preset":{"source":"factory","id":"clean"}},"unrelated":7}}"#;
        let mut doc = Document::from_json(source).unwrap();
        migrate(1, &mut doc);

        assert_eq!(doc.parameter_f64("leadDrive"), Some(6.5));
        assert_eq!(doc.state("compareSide"), Some(&Json::from("b")));
        assert_eq!(doc.state("unrelated"), Some(&Json::from(7)));
        assert_eq!(compare_member(&doc, "volume"), Some(&Json::from(4)));
        assert_eq!(compare_member(&doc, "treble"), Some(&Json::from(2.5)));
        assert_eq!(compare_member(&doc, "leadFat"), Some(&Json::from(true)));
        assert_eq!(compare_member(&doc, "extra"), Some(&Json::from("keep")));
        assert_eq!(
            compare_member(&doc, "preset"),
            Some(&Json::Object(vec![
                ("source".into(), Json::from("factory")),
                ("id".into(), Json::from("clean")),
            ]))
        );
        assert_eq!(compare_member(&doc, "inputBoost"), Some(&Json::from(false)));
        assert_eq!(
            compare_member(&doc, "boostType"),
            Some(&Json::from("neutral"))
        );
        assert_eq!(compare_member(&doc, "boostLevel"), Some(&Json::from(12)));

        // Running migration again is idempotent and does not duplicate keys.
        let once = doc.to_json();
        migrate(1, &mut doc);
        assert_eq!(doc.to_json(), once);
    }

    #[test]
    fn migration_preserves_present_members_including_zero() {
        // Explicit 0 dB, true, and non-neutral choice are kept intact.
        let mut zero_level = Document::from_json(
            r#"{"version":1,"schema":1,"state":{"compareSide":"b","compareOther":{"volume":5,"boostLevel":0}}}"#,
        )
        .unwrap();
        migrate(1, &mut zero_level);
        assert_eq!(
            compare_member(&zero_level, "inputBoost"),
            Some(&Json::from(false))
        );
        assert_eq!(
            compare_member(&zero_level, "boostType"),
            Some(&Json::from("neutral"))
        );
        assert_eq!(
            compare_member(&zero_level, "boostLevel"),
            Some(&Json::from(0))
        );

        let mut partial = Document::from_json(
            r#"{"version":1,"schema":1,"state":{"compareSide":"b","compareOther":{"inputBoost":true,"boostType":"t808"}}}"#,
        )
        .unwrap();
        migrate(1, &mut partial);
        assert_eq!(
            compare_member(&partial, "inputBoost"),
            Some(&Json::from(true))
        );
        assert_eq!(
            compare_member(&partial, "boostType"),
            Some(&Json::from("t808"))
        );
        assert_eq!(
            compare_member(&partial, "boostLevel"),
            Some(&Json::from(12))
        );

        // Existing null or malformed values remain for Soundor's runtime validator.
        let mut malformed = Document::from_json(
            r#"{"version":1,"schema":1,"state":{"compareSide":"b","compareOther":{"inputBoost":null,"boostType":42,"boostLevel":"bad"}}}"#,
        )
        .unwrap();
        let before = malformed.to_json();
        migrate(1, &mut malformed);
        assert_eq!(malformed.to_json(), before);
    }

    #[test]
    fn migration_leaves_unused_or_unrelated_state_alone() {
        let untouched_v1 = [
            r#"{"version":1,"kind":"preset","schema":1,"parameters":{"volume":5}}"#,
            r#"{"version":1,"schema":1,"parameters":{"volume":5},"state":null}"#,
            r#"{"version":1,"schema":1,"state":{"compareSide":"a"}}"#,
            r#"{"version":1,"schema":1,"state":{"compareSide":"a","compareOther":null}}"#,
            r#"{"version":1,"schema":1,"state":{"compareSide":"b","compareOther":[1,2,3]}}"#,
            r#"{"version":1,"schema":1,"state":{"compareSide":"b","compareOther":"wrong"}}"#,
            r#"{"version":1,"schema":1,"state":{"compareSide":"b","CompareOther":{"volume":4}}}"#,
        ];
        for text in untouched_v1 {
            let mut doc = Document::from_json(text).unwrap();
            let before = doc.to_json();
            migrate(1, &mut doc);
            assert_eq!(doc.to_json(), before, "v1 case: {text}");
        }

        // Schema 2 or newer is untouched even if compareOther is an object missing keys.
        let newer =
            r#"{"version":1,"schema":2,"state":{"compareSide":"b","compareOther":{"volume":4}}}"#;
        for version in [2, 3] {
            let mut doc = Document::from_json(newer).unwrap();
            let before = doc.to_json();
            migrate(version, &mut doc);
            assert_eq!(doc.to_json(), before, "schema version {version}");
        }
    }
}
