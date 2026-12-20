mod boost;
mod cabinet;
mod controller;
mod double;
mod filters;
mod gate;
mod graphic;
mod input_eq;
mod lead_tail;
mod network;
mod one_pole;
mod preamp;
mod processor;
mod triode;

pub use controller::PluginController;
pub use processor::PluginProcessor;

fn migrate(from: u32, doc: &mut soundor::Document) {
    use soundor::json::Json;

    if from >= 3 || !matches!(doc.state("compareOther"), Some(Json::Object(_))) {
        return;
    }

    if let Some(Json::Object(members)) = doc.state_mut("compareOther") {
        let mut fill = |key: &str, value: Json| {
            if !members.iter().any(|(name, _)| name == key) {
                members.push((key.to_owned(), value));
            }
        };

        if from < 2 {
            fill("inputBoost", Json::from(false));
            fill("boostType", Json::from("neutral"));
            fill("boostLevel", Json::from(12));
        }

        if from < 3 {
            let p = soundor::Parameters::default();
            fill("inEq", Json::from(p.in_eq));
            fill("inEqType", Json::from(p.in_eq_type.value()));
            fill("inEqFreq", Json::from(p.in_eq_freq));
            fill("inEqQ", Json::from(p.in_eq_q));
            fill("inEqGain", Json::from(p.in_eq_gain));
            fill("inLowCut", Json::from(p.in_low_cut));
            fill("inHighCut", Json::from(p.in_high_cut));
            fill("definition", Json::from(p.definition));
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

    fn assert_neutral_input_eq(doc: &Document) {
        assert_eq!(compare_member(doc, "inEq"), Some(&Json::from(false)));
        assert_eq!(
            compare_member(doc, "inEqType"),
            Some(&Json::from("peaking"))
        );
        assert_eq!(
            compare_member(doc, "inEqFreq"),
            Some(&Json::from(1000.0_f32))
        );
        assert_eq!(compare_member(doc, "inEqQ"), Some(&Json::from(0.707_f32)));
        assert_eq!(compare_member(doc, "inEqGain"), Some(&Json::from(0.0_f32)));
        assert_eq!(compare_member(doc, "inLowCut"), Some(&Json::from(20.0_f32)));
        assert_eq!(
            compare_member(doc, "inHighCut"),
            Some(&Json::from(20000.0_f32))
        );
        assert_eq!(
            compare_member(doc, "definition"),
            Some(&Json::from(0.0_f32))
        );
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
        assert_neutral_input_eq(&doc);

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
        assert_neutral_input_eq(&zero_level);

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
        assert_neutral_input_eq(&partial);

        // Existing null or malformed values remain for Soundor's runtime validator,
        // while the missing EQ defaults are still added.
        let mut malformed = Document::from_json(
            r#"{"version":1,"schema":1,"state":{"compareSide":"b","compareOther":{"inputBoost":null,"boostType":42,"boostLevel":"bad"}}}"#,
        )
        .unwrap();
        migrate(1, &mut malformed);
        assert_eq!(compare_member(&malformed, "inputBoost"), Some(&Json::Null));
        assert_eq!(
            compare_member(&malformed, "boostType"),
            Some(&Json::from(42))
        );
        assert_eq!(
            compare_member(&malformed, "boostLevel"),
            Some(&Json::from("bad"))
        );
        assert_neutral_input_eq(&malformed);

        let once = malformed.to_json();
        migrate(1, &mut malformed);
        assert_eq!(malformed.to_json(), once);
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

        // Schema 3 or newer is untouched even if compareOther is an object missing keys.
        for version in [3, 4] {
            let newer = format!(
                r#"{{"version":1,"schema":{version},"state":{{"compareSide":"b","compareOther":{{"volume":4}}}}}}"#
            );
            let mut doc = Document::from_json(&newer).unwrap();
            let before = doc.to_json();
            migrate(version, &mut doc);
            assert_eq!(doc.to_json(), before, "schema version {version}");
        }
    }

    #[test]
    fn migration_fills_boost_and_eq_members_from_schema_one() {
        let source = r#"{"version":1,"kind":"project","schema":1,"parameters":{"leadDrive":6.5,"volume":5},"state":{"compareSide":"b","compareOther":{"volume":4,"treble":2.5,"leadFat":true,"eq":"in","extra":"keep","preset":{"source":"factory","id":"clean"}},"unrelated":9}}"#;
        let mut doc = Document::from_json(source).unwrap();
        migrate(1, &mut doc);

        assert_eq!(doc.parameter_f64("leadDrive"), Some(6.5));
        assert_eq!(doc.parameter_f64("volume"), Some(5.0));
        assert_eq!(doc.state("compareSide"), Some(&Json::from("b")));
        assert_eq!(doc.state("unrelated"), Some(&Json::from(9)));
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
        assert_neutral_input_eq(&doc);

        let once = doc.to_json();
        migrate(1, &mut doc);
        assert_eq!(doc.to_json(), once);
    }

    #[test]
    fn migration_adds_only_eq_members_from_schema_two() {
        // Enabled non-neutral boost is preserved and all eight EQ defaults are added.
        let mut enabled = Document::from_json(
            r#"{"version":1,"kind":"project","schema":2,"parameters":{"leadDrive":8},"state":{"compareSide":"b","compareOther":{"volume":4,"inputBoost":true,"boostType":"t808","boostLevel":17.5,"preset":{"source":"factory","id":"clean"}}}}"#,
        )
        .unwrap();
        migrate(2, &mut enabled);
        assert_eq!(enabled.parameter_f64("leadDrive"), Some(8.0));
        assert_eq!(
            compare_member(&enabled, "inputBoost"),
            Some(&Json::from(true))
        );
        assert_eq!(
            compare_member(&enabled, "boostType"),
            Some(&Json::from("t808"))
        );
        assert_eq!(
            compare_member(&enabled, "boostLevel"),
            Some(&Json::from(17.5))
        );
        assert_neutral_input_eq(&enabled);
        let once = enabled.to_json();
        migrate(2, &mut enabled);
        assert_eq!(enabled.to_json(), once);

        // Disabled boost with legitimate 0 dB is preserved.
        let mut zero_disabled = Document::from_json(
            r#"{"version":1,"schema":2,"state":{"compareSide":"b","compareOther":{"inputBoost":false,"boostType":"trebleBoost","boostLevel":0}}}"#,
        )
        .unwrap();
        migrate(2, &mut zero_disabled);
        assert_eq!(
            compare_member(&zero_disabled, "inputBoost"),
            Some(&Json::from(false))
        );
        assert_eq!(
            compare_member(&zero_disabled, "boostType"),
            Some(&Json::from("trebleBoost"))
        );
        assert_eq!(
            compare_member(&zero_disabled, "boostLevel"),
            Some(&Json::from(0))
        );
        assert_neutral_input_eq(&zero_disabled);

        // Schema-2 migration does not fill absent boost keys.
        let mut missing_boost = Document::from_json(
            r#"{"version":1,"schema":2,"state":{"compareSide":"b","compareOther":{"volume":4}}}"#,
        )
        .unwrap();
        migrate(2, &mut missing_boost);
        assert_eq!(compare_member(&missing_boost, "inputBoost"), None);
        assert_eq!(compare_member(&missing_boost, "boostType"), None);
        assert_eq!(compare_member(&missing_boost, "boostLevel"), None);
        assert_neutral_input_eq(&missing_boost);
    }

    #[test]
    fn migration_preserves_present_eq_members() {
        // Partial object with valid, zero, false, null, malformed, wrong-case and unrelated members.
        let mut doc = Document::from_json(
            r#"{"version":1,"schema":2,"state":{"compareSide":"b","compareOther":{"inEq":false,"inEqType":"lowShelf","inEqFreq":800,"inEqGain":0,"inLowCut":null,"inHighCut":"bad","InEqQ":2.5,"extra":"keep"}}}"#,
        )
        .unwrap();
        migrate(2, &mut doc);

        assert_eq!(compare_member(&doc, "inEq"), Some(&Json::from(false)));
        assert_eq!(
            compare_member(&doc, "inEqType"),
            Some(&Json::from("lowShelf"))
        );
        assert_eq!(compare_member(&doc, "inEqFreq"), Some(&Json::from(800)));
        assert_eq!(compare_member(&doc, "inEqGain"), Some(&Json::from(0)));
        assert_eq!(compare_member(&doc, "inLowCut"), Some(&Json::Null));
        assert_eq!(compare_member(&doc, "inHighCut"), Some(&Json::from("bad")));
        // Wrong-case InEqQ does not satisfy canonical inEqQ, and is left intact.
        assert_eq!(compare_member(&doc, "InEqQ"), Some(&Json::from(2.5)));
        assert_eq!(compare_member(&doc, "inEqQ"), Some(&Json::from(0.707_f32)));
        assert_eq!(
            compare_member(&doc, "definition"),
            Some(&Json::from(0.0_f32))
        );
        assert_eq!(compare_member(&doc, "extra"), Some(&Json::from("keep")));

        let once = doc.to_json();
        migrate(2, &mut doc);
        assert_eq!(doc.to_json(), once);
    }

    #[test]
    fn migration_leaves_unused_unrelated_and_current_state_alone() {
        for version in [1, 2] {
            let untouched = [
                format!(
                    r#"{{"version":1,"kind":"preset","schema":{version},"parameters":{{"volume":5}}}}"#
                ),
                format!(r#"{{"version":1,"schema":{version},"parameters":{{"volume":5}}}}"#),
                format!(
                    r#"{{"version":1,"schema":{version},"parameters":{{"volume":5}},"state":null}}"#
                ),
                format!(r#"{{"version":1,"schema":{version},"state":{{"compareSide":"a"}}}}"#),
                format!(
                    r#"{{"version":1,"schema":{version},"state":{{"compareSide":"a","compareOther":null}}}}"#
                ),
                format!(
                    r#"{{"version":1,"schema":{version},"state":{{"compareSide":"b","compareOther":[1,2,3]}}}}"#
                ),
                format!(
                    r#"{{"version":1,"schema":{version},"state":{{"compareSide":"b","compareOther":"wrong"}}}}"#
                ),
                format!(
                    r#"{{"version":1,"schema":{version},"state":{{"compareSide":"b","CompareOther":{{"volume":4}}}}}}"#
                ),
            ];
            for text in untouched {
                let mut doc = Document::from_json(&text).unwrap();
                let before = doc.to_json();
                migrate(version, &mut doc);
                assert_eq!(doc.to_json(), before, "v{version} case: {text}");
            }
        }

        for version in [3, 4] {
            let newer = format!(
                r#"{{"version":1,"schema":{version},"state":{{"compareSide":"b","compareOther":{{"volume":4}}}}}}"#
            );
            let mut doc = Document::from_json(&newer).unwrap();
            let before = doc.to_json();
            migrate(version, &mut doc);
            assert_eq!(doc.to_json(), before, "current/later schema {version}");
        }
    }
}
