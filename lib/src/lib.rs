mod boost;
mod cabinet;
mod controller;
// Public for examples/ir_bench.rs.
#[doc(hidden)]
pub mod convolver;
#[cfg(not(target_arch = "wasm32"))]
mod dialog;
mod double;
mod filters;
mod gate;
mod graphic;
mod input_eq;
mod ir;
mod ir_level;
mod lead_tail;
mod network;
mod one_pole;
mod preamp;
mod processor;
mod triode;

pub use controller::PluginController;
// Public for examples/ir_bench.rs.
#[cfg(not(target_arch = "wasm32"))]
#[doc(hidden)]
pub use dialog::read_file;
pub use ir::{Capture, Ir};
// The plugin matches no response yet: public for examples/ir_level.rs.
#[doc(hidden)]
pub use ir_level::{BUILT_IN, LIFT, Match, Reference, gated_power, match_trim};
pub use processor::PluginProcessor;

const INPUT_PAIRS: [(&str, &str); 11] = [
    ("inputBoost", "rightInputBoost"),
    ("boostType", "rightBoostType"),
    ("boostLevel", "rightBoostLevel"),
    ("inEq", "rightInEq"),
    ("inEqType", "rightInEqType"),
    ("inEqFreq", "rightInEqFreq"),
    ("inEqQ", "rightInEqQ"),
    ("inEqGain", "rightInEqGain"),
    ("inLowCut", "rightInLowCut"),
    ("inHighCut", "rightInHighCut"),
    ("definition", "rightDefinition"),
];

fn migrate(from: u32, doc: &mut soundor::Document) {
    use soundor::json::Json;

    if from >= 4 {
        return;
    }

    for (left, right) in INPUT_PAIRS {
        if doc.parameter(right).is_none()
            && let Some(value) = doc.parameter(left).cloned()
        {
            doc.set_parameter(right, value);
        }
    }

    if !matches!(doc.state("compareOther"), Some(Json::Object(_))) {
        return;
    }

    if let Some(Json::Object(members)) = doc.state_mut("compareOther") {
        {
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

        for (left, right) in INPUT_PAIRS {
            if members.iter().any(|(key, _)| key == right) {
                continue;
            }
            if let Some((_, value)) = members.iter().find(|(key, _)| key == left) {
                let value = value.clone();
                members.push((right.to_owned(), value));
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
    fn migration_copies_visible_inputs_without_compare_state() {
        let params = r#""volume":4,"leadDrive":8,"inputBoost":true,"boostType":"t808","boostLevel":17.3,"inEq":true,"inEqType":"lowShelf","inEqFreq":800,"inEqQ":1.8,"inEqGain":6.2,"inLowCut":300,"inHighCut":7000,"definition":4.5"#;
        for version in [1, 2, 3] {
            let cases = [
                format!(
                    r#"{{"version":1,"kind":"preset","schema":{version},"name":"Old","parameters":{{{params}}}}}"#
                ),
                format!(
                    r#"{{"version":1,"kind":"project","schema":{version},"parameters":{{{params}}}}}"#
                ),
                format!(
                    r#"{{"version":1,"kind":"project","schema":{version},"parameters":{{{params}}},"state":{{"compareSide":"a","compareOther":null}}}}"#
                ),
            ];
            for source in cases {
                let mut doc = Document::from_json(&source).unwrap();
                let had_state = doc.state("compareSide").is_some();
                migrate(version, &mut doc);

                assert_eq!(doc.parameter("volume"), Some(&Json::from(4)));
                assert_eq!(doc.parameter("leadDrive"), Some(&Json::from(8)));
                for (left, right) in [
                    ("inputBoost", "rightInputBoost"),
                    ("boostType", "rightBoostType"),
                    ("boostLevel", "rightBoostLevel"),
                    ("inEq", "rightInEq"),
                    ("inEqType", "rightInEqType"),
                    ("inEqFreq", "rightInEqFreq"),
                    ("inEqQ", "rightInEqQ"),
                    ("inEqGain", "rightInEqGain"),
                    ("inLowCut", "rightInLowCut"),
                    ("inHighCut", "rightInHighCut"),
                    ("definition", "rightDefinition"),
                ] {
                    assert_eq!(
                        doc.parameter(right),
                        doc.parameter(left),
                        "v{version} {right} != {left} in {source}"
                    );
                }
                assert_eq!(doc.parameter("rightInputBoost"), Some(&Json::from(true)));
                assert_eq!(doc.parameter("rightBoostType"), Some(&Json::from("t808")));
                assert_eq!(doc.parameter("rightBoostLevel"), Some(&Json::from(17.3)));
                assert_eq!(doc.parameter("rightInEq"), Some(&Json::from(true)));
                assert_eq!(
                    doc.parameter("rightInEqType"),
                    Some(&Json::from("lowShelf"))
                );
                assert_eq!(doc.parameter("rightInEqFreq"), Some(&Json::from(800)));
                assert_eq!(doc.parameter("rightInEqQ"), Some(&Json::from(1.8)));
                assert_eq!(doc.parameter("rightInEqGain"), Some(&Json::from(6.2)));
                assert_eq!(doc.parameter("rightInLowCut"), Some(&Json::from(300)));
                assert_eq!(doc.parameter("rightInHighCut"), Some(&Json::from(7000)));
                assert_eq!(doc.parameter("rightDefinition"), Some(&Json::from(4.5)));
                if !had_state {
                    assert!(
                        !doc.to_json().contains(r#""state""#),
                        "v{version} invented state section"
                    );
                }

                let once = doc.to_json();
                migrate(version, &mut doc);
                assert_eq!(doc.to_json(), once);
            }
        }
    }

    #[test]
    fn migration_copies_each_setup_from_its_own_left_values() {
        // Schema 1: hidden compareOther gets cumulative Boost + EQ defaults copied to Right,
        // independently of visible parameters' non-default Left values.
        let mut v1 = Document::from_json(
            r#"{"version":1,"kind":"project","schema":1,"parameters":{"volume":6,"inputBoost":true,"boostType":"t808","boostLevel":17.3,"inEq":true,"inEqType":"highShelf","inEqFreq":3200,"inEqQ":2.8,"inEqGain":-4.2,"inLowCut":90,"inHighCut":12000,"definition":-5.4},"state":{"compareSide":"b","compareOther":{"volume":4,"extra":"keep","preset":{"source":"factory","id":"clean"}}}}"#,
        )
        .unwrap();
        migrate(1, &mut v1);
        assert_eq!(v1.parameter("rightInputBoost"), Some(&Json::from(true)));
        assert_eq!(v1.parameter("rightBoostType"), Some(&Json::from("t808")));
        assert_eq!(v1.parameter("rightBoostLevel"), Some(&Json::from(17.3)));
        assert_eq!(v1.parameter("rightInEq"), Some(&Json::from(true)));
        assert_eq!(
            v1.parameter("rightInEqType"),
            Some(&Json::from("highShelf"))
        );
        assert_eq!(v1.parameter("rightInEqFreq"), Some(&Json::from(3200)));
        assert_eq!(v1.parameter("rightInEqQ"), Some(&Json::from(2.8)));
        assert_eq!(v1.parameter("rightInEqGain"), Some(&Json::from(-4.2)));
        assert_eq!(v1.parameter("rightInLowCut"), Some(&Json::from(90)));
        assert_eq!(v1.parameter("rightInHighCut"), Some(&Json::from(12000)));
        assert_eq!(v1.parameter("rightDefinition"), Some(&Json::from(-5.4)));
        assert_eq!(compare_member(&v1, "extra"), Some(&Json::from("keep")));
        assert_eq!(
            compare_member(&v1, "preset"),
            Some(&Json::Object(vec![
                ("source".into(), Json::from("factory")),
                ("id".into(), Json::from("clean")),
            ]))
        );
        assert_eq!(
            compare_member(&v1, "rightInputBoost"),
            Some(&Json::from(false))
        );
        assert_eq!(
            compare_member(&v1, "rightBoostType"),
            Some(&Json::from("neutral"))
        );
        assert_eq!(
            compare_member(&v1, "rightBoostLevel"),
            Some(&Json::from(12))
        );
        assert_eq!(compare_member(&v1, "rightInEq"), Some(&Json::from(false)));
        assert_eq!(
            compare_member(&v1, "rightInEqType"),
            Some(&Json::from("peaking"))
        );
        assert_eq!(
            compare_member(&v1, "rightInEqFreq"),
            Some(&Json::from(1000.0_f32))
        );
        assert_eq!(
            compare_member(&v1, "rightInEqQ"),
            Some(&Json::from(0.707_f32))
        );
        assert_eq!(
            compare_member(&v1, "rightInEqGain"),
            Some(&Json::from(0.0_f32))
        );
        assert_eq!(
            compare_member(&v1, "rightInLowCut"),
            Some(&Json::from(20.0_f32))
        );
        assert_eq!(
            compare_member(&v1, "rightInHighCut"),
            Some(&Json::from(20000.0_f32))
        );
        assert_eq!(
            compare_member(&v1, "rightDefinition"),
            Some(&Json::from(0.0_f32))
        );

        // Schema 2: hidden preserves its own Boost, gets EQ defaults, and copies each to hidden Right,
        // distinct from visible's own Boost and EQ values.
        let mut v2 = Document::from_json(
            r#"{"version":1,"kind":"project","schema":2,"parameters":{"inputBoost":false,"boostType":"trebleBoost","boostLevel":4.5,"inEq":true,"inEqType":"lowShelf","inEqFreq":600,"inEqQ":1.5,"inEqGain":5.0,"inLowCut":150,"inHighCut":8000,"definition":3.0},"state":{"compareSide":"b","compareOther":{"volume":4,"inputBoost":true,"boostType":"t808","boostLevel":17.5,"preset":{"source":"factory","id":"clean"}}}}"#,
        )
        .unwrap();
        migrate(2, &mut v2);
        assert_eq!(v2.parameter("rightInputBoost"), Some(&Json::from(false)));
        assert_eq!(
            v2.parameter("rightBoostType"),
            Some(&Json::from("trebleBoost"))
        );
        assert_eq!(v2.parameter("rightBoostLevel"), Some(&Json::from(4.5)));
        assert_eq!(v2.parameter("rightInEq"), Some(&Json::from(true)));
        assert_eq!(v2.parameter("rightInEqFreq"), Some(&Json::from(600)));
        assert_eq!(
            compare_member(&v2, "rightInputBoost"),
            Some(&Json::from(true))
        );
        assert_eq!(
            compare_member(&v2, "rightBoostType"),
            Some(&Json::from("t808"))
        );
        assert_eq!(
            compare_member(&v2, "rightBoostLevel"),
            Some(&Json::from(17.5))
        );
        assert_eq!(compare_member(&v2, "rightInEq"), Some(&Json::from(false)));
        assert_eq!(
            compare_member(&v2, "rightInEqType"),
            Some(&Json::from("peaking"))
        );
        assert_eq!(
            compare_member(&v2, "rightInEqFreq"),
            Some(&Json::from(1000.0_f32))
        );

        // Schema 2 missing hidden boost keys leaves hidden right boost keys absent (never copied from visible).
        let mut v2_missing_boost = Document::from_json(
            r#"{"version":1,"schema":2,"parameters":{"inputBoost":true,"boostType":"t808","boostLevel":18},"state":{"compareSide":"b","compareOther":{"volume":4}}}"#,
        )
        .unwrap();
        migrate(2, &mut v2_missing_boost);
        assert_eq!(compare_member(&v2_missing_boost, "inputBoost"), None);
        assert_eq!(compare_member(&v2_missing_boost, "rightInputBoost"), None);
        assert_eq!(compare_member(&v2_missing_boost, "rightBoostType"), None);
        assert_eq!(compare_member(&v2_missing_boost, "rightBoostLevel"), None);

        // Schema 3: both visible (B) and hidden (A) have distinct complete Input sections;
        // each side copies from its own Left values.
        let mut v3 = Document::from_json(
            r#"{"version":1,"kind":"project","schema":3,"parameters":{"volume":6.5,"inputBoost":false,"boostType":"trebleBoost","boostLevel":4.5,"inEq":true,"inEqType":"highShelf","inEqFreq":3200,"inEqQ":2.8,"inEqGain":-4.2,"inLowCut":90,"inHighCut":12000,"definition":-5.4},"state":{"compareSide":"b","compareOther":{"volume":4,"inputBoost":true,"boostType":"t808","boostLevel":17.3,"inEq":false,"inEqType":"lowShelf","inEqFreq":800,"inEqQ":1.8,"inEqGain":6.2,"inLowCut":300,"inHighCut":7000,"definition":4.5,"extra":"keep","preset":{"source":"factory","id":"clean"}},"unrelated":11}}"#,
        )
        .unwrap();
        migrate(3, &mut v3);

        assert_eq!(v3.parameter("volume"), Some(&Json::from(6.5)));
        assert_eq!(v3.state("unrelated"), Some(&Json::from(11)));
        assert_eq!(v3.parameter("rightInputBoost"), Some(&Json::from(false)));
        assert_eq!(
            v3.parameter("rightBoostType"),
            Some(&Json::from("trebleBoost"))
        );
        assert_eq!(v3.parameter("rightBoostLevel"), Some(&Json::from(4.5)));
        assert_eq!(v3.parameter("rightInEq"), Some(&Json::from(true)));
        assert_eq!(
            v3.parameter("rightInEqType"),
            Some(&Json::from("highShelf"))
        );
        assert_eq!(v3.parameter("rightInEqFreq"), Some(&Json::from(3200)));
        assert_eq!(v3.parameter("rightInEqQ"), Some(&Json::from(2.8)));
        assert_eq!(v3.parameter("rightInEqGain"), Some(&Json::from(-4.2)));
        assert_eq!(v3.parameter("rightInLowCut"), Some(&Json::from(90)));
        assert_eq!(v3.parameter("rightInHighCut"), Some(&Json::from(12000)));
        assert_eq!(v3.parameter("rightDefinition"), Some(&Json::from(-5.4)));

        assert_eq!(compare_member(&v3, "volume"), Some(&Json::from(4)));
        assert_eq!(compare_member(&v3, "extra"), Some(&Json::from("keep")));
        assert_eq!(
            compare_member(&v3, "preset"),
            Some(&Json::Object(vec![
                ("source".into(), Json::from("factory")),
                ("id".into(), Json::from("clean")),
            ]))
        );
        assert_eq!(
            compare_member(&v3, "rightInputBoost"),
            Some(&Json::from(true))
        );
        assert_eq!(
            compare_member(&v3, "rightBoostType"),
            Some(&Json::from("t808"))
        );
        assert_eq!(
            compare_member(&v3, "rightBoostLevel"),
            Some(&Json::from(17.3))
        );
        assert_eq!(compare_member(&v3, "rightInEq"), Some(&Json::from(false)));
        assert_eq!(
            compare_member(&v3, "rightInEqType"),
            Some(&Json::from("lowShelf"))
        );
        assert_eq!(compare_member(&v3, "rightInEqFreq"), Some(&Json::from(800)));
        assert_eq!(compare_member(&v3, "rightInEqQ"), Some(&Json::from(1.8)));
        assert_eq!(compare_member(&v3, "rightInEqGain"), Some(&Json::from(6.2)));
        assert_eq!(compare_member(&v3, "rightInLowCut"), Some(&Json::from(300)));
        assert_eq!(
            compare_member(&v3, "rightInHighCut"),
            Some(&Json::from(7000))
        );
        assert_eq!(
            compare_member(&v3, "rightDefinition"),
            Some(&Json::from(4.5))
        );
    }

    #[test]
    fn migration_preserves_present_right_members() {
        // Partial, explicit true/false, zero, null, unknown choice, wrong type, wrong case
        // and unrelated keys in both visible parameters and hidden compareOther.
        let mut doc = Document::from_json(
            r#"{"version":1,"kind":"project","schema":3,"parameters":{"inputBoost":true,"boostType":"t808","boostLevel":18,"inEq":true,"inEqType":"lowShelf","inEqFreq":900,"inEqQ":2.1,"inEqGain":5.5,"inLowCut":250,"inHighCut":8000,"definition":4.2,"rightInputBoost":false,"rightBoostType":"UnknownBoost","rightBoostLevel":0,"rightInEq":null,"rightInEqFreq":"bad","rightDefinition":0,"RightInEqGain":1.5,"extraParam":"keep"},"state":{"compareSide":"b","compareOther":{"inputBoost":false,"boostType":"trebleBoost","boostLevel":6,"inEq":false,"inEqType":"highShelf","inEqFreq":2400,"inEqQ":1.4,"inEqGain":-3.2,"inLowCut":120,"inHighCut":11000,"definition":-2.5,"rightInputBoost":true,"rightBoostType":99,"rightBoostLevel":0,"rightInEq":null,"rightInEqFreq":"wrong","rightDefinition":0,"RightInEqQ":3.3,"extraHidden":"keep"}}}"#,
        )
        .unwrap();
        migrate(3, &mut doc);

        // Visible: present Right keys survive verbatim; wrong-case does not block canonical copy.
        assert_eq!(doc.parameter("rightInputBoost"), Some(&Json::from(false)));
        assert_eq!(
            doc.parameter("rightBoostType"),
            Some(&Json::from("UnknownBoost"))
        );
        assert_eq!(doc.parameter("rightBoostLevel"), Some(&Json::from(0)));
        assert_eq!(doc.parameter("rightInEq"), Some(&Json::Null));
        assert_eq!(doc.parameter("rightInEqFreq"), Some(&Json::from("bad")));
        assert_eq!(doc.parameter("rightDefinition"), Some(&Json::from(0)));
        assert_eq!(doc.parameter("RightInEqGain"), Some(&Json::from(1.5)));
        assert_eq!(doc.parameter("extraParam"), Some(&Json::from("keep")));
        // Missing canonical visible Right keys copied from Left.
        assert_eq!(
            doc.parameter("rightInEqType"),
            Some(&Json::from("lowShelf"))
        );
        assert_eq!(doc.parameter("rightInEqQ"), Some(&Json::from(2.1)));
        assert_eq!(doc.parameter("rightInEqGain"), Some(&Json::from(5.5)));
        assert_eq!(doc.parameter("rightInLowCut"), Some(&Json::from(250)));
        assert_eq!(doc.parameter("rightInHighCut"), Some(&Json::from(8000)));

        // Hidden: present Right keys survive verbatim; wrong-case does not block canonical copy.
        assert_eq!(
            compare_member(&doc, "rightInputBoost"),
            Some(&Json::from(true))
        );
        assert_eq!(
            compare_member(&doc, "rightBoostType"),
            Some(&Json::from(99))
        );
        assert_eq!(
            compare_member(&doc, "rightBoostLevel"),
            Some(&Json::from(0))
        );
        assert_eq!(compare_member(&doc, "rightInEq"), Some(&Json::Null));
        assert_eq!(
            compare_member(&doc, "rightInEqFreq"),
            Some(&Json::from("wrong"))
        );
        assert_eq!(
            compare_member(&doc, "rightDefinition"),
            Some(&Json::from(0))
        );
        assert_eq!(compare_member(&doc, "RightInEqQ"), Some(&Json::from(3.3)));
        assert_eq!(
            compare_member(&doc, "extraHidden"),
            Some(&Json::from("keep"))
        );
        // Missing canonical hidden Right keys copied from Left.
        assert_eq!(
            compare_member(&doc, "rightInEqType"),
            Some(&Json::from("highShelf"))
        );
        assert_eq!(compare_member(&doc, "rightInEqQ"), Some(&Json::from(1.4)));
        assert_eq!(
            compare_member(&doc, "rightInEqGain"),
            Some(&Json::from(-3.2))
        );
        assert_eq!(
            compare_member(&doc, "rightInLowCut"),
            Some(&Json::from(120))
        );
        assert_eq!(
            compare_member(&doc, "rightInHighCut"),
            Some(&Json::from(11000))
        );

        // Idempotent across repeated runs with no duplicate keys.
        let once = doc.to_json();
        migrate(3, &mut doc);
        assert_eq!(doc.to_json(), once);
    }

    #[test]
    fn migration_does_not_create_missing_sections() {
        for version in [1, 2, 3] {
            // Missing, null, wrong-type and wrongly-cased sections without readable Left sources
            // stay byte-for-byte unchanged.
            let unchanged = [
                format!(r#"{{"version":1,"schema":{version}}}"#),
                format!(r#"{{"version":1,"schema":{version},"parameters":null,"state":null}}"#),
                format!(r#"{{"version":1,"schema":{version},"parameters":[1,2],"state":"bad"}}"#),
                format!(r#"{{"version":1,"schema":{version},"parameters":"bad","state":[1,2]}}"#),
                format!(
                    r#"{{"version":1,"schema":{version},"Parameters":{{"inputBoost":true}},"State":{{"compareOther":{{"volume":4}}}}}}"#
                ),
                format!(r#"{{"version":1,"schema":{version},"parameters":{{"volume":5}}}}"#),
            ];
            for text in unchanged {
                let mut doc = Document::from_json(&text).unwrap();
                let before = doc.to_json();
                migrate(version, &mut doc);
                assert_eq!(doc.to_json(), before, "v{version} unchanged: {text}");
            }

            // Valid visible inputs still migrate when state or compareOther is missing or malformed,
            // without creating or replacing state.
            let visible_without_valid_state = [
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":{{"inputBoost":true}}}}"#
                    ),
                    None,
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":{{"inputBoost":true}},"state":null}}"#
                    ),
                    Some(r#""state":null"#),
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":{{"inputBoost":true}},"state":"bad"}}"#
                    ),
                    Some(r#""state":"bad""#),
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":{{"inputBoost":true}},"state":[1,2]}}"#
                    ),
                    Some(r#""state":[1,2]"#),
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":{{"inputBoost":true}},"state":{{"compareOther":null}}}}"#
                    ),
                    Some(r#""compareOther":null"#),
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":{{"inputBoost":true}},"state":{{"CompareOther":{{"volume":4}}}}}}"#
                    ),
                    Some(r#""CompareOther":{"volume":4}"#),
                ),
            ];
            for (text, preserved_fragment) in visible_without_valid_state {
                let mut doc = Document::from_json(&text).unwrap();
                migrate(version, &mut doc);
                assert_eq!(
                    doc.parameter("rightInputBoost"),
                    Some(&Json::from(true)),
                    "v{version} visible migrate: {text}"
                );
                let out = doc.to_json();
                match preserved_fragment {
                    None => assert!(
                        !out.contains(r#""state""#),
                        "v{version} invented state: {out}"
                    ),
                    Some(fragment) => assert!(
                        out.contains(fragment),
                        "v{version} lost {fragment} in {out}"
                    ),
                }
            }

            // Valid hidden compareOther still migrates when parameters is missing or malformed,
            // without creating or replacing parameters.
            let hidden_without_valid_params = [
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"state":{{"compareSide":"b","compareOther":{{"inputBoost":true}}}}}}"#
                    ),
                    None,
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":null,"state":{{"compareSide":"b","compareOther":{{"inputBoost":true}}}}}}"#
                    ),
                    Some(r#""parameters":null"#),
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":"bad","state":{{"compareSide":"b","compareOther":{{"inputBoost":true}}}}}}"#
                    ),
                    Some(r#""parameters":"bad""#),
                ),
                (
                    format!(
                        r#"{{"version":1,"schema":{version},"parameters":[1,2],"state":{{"compareSide":"b","compareOther":{{"inputBoost":true}}}}}}"#
                    ),
                    Some(r#""parameters":[1,2]"#),
                ),
            ];
            for (text, preserved_fragment) in hidden_without_valid_params {
                let mut doc = Document::from_json(&text).unwrap();
                migrate(version, &mut doc);
                assert_eq!(
                    compare_member(&doc, "rightInputBoost"),
                    Some(&Json::from(true)),
                    "v{version} hidden migrate: {text}"
                );
                let out = doc.to_json();
                match preserved_fragment {
                    None => assert!(
                        !out.contains(r#""parameters""#),
                        "v{version} invented parameters: {out}"
                    ),
                    Some(fragment) => assert!(
                        out.contains(fragment),
                        "v{version} lost {fragment} in {out}"
                    ),
                }
            }
        }
    }

    #[test]
    fn migration_leaves_unused_unrelated_and_current_state_alone() {
        for version in [1, 2, 3] {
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

        for version in [4, 5] {
            let newer = format!(
                r#"{{"version":1,"schema":{version},"parameters":{{"inputBoost":true,"boostType":"t808","inEqFreq":800}},"state":{{"compareSide":"b","compareOther":{{"volume":4,"inputBoost":true,"boostType":"t808","inEqFreq":800}}}}}}"#
            );
            let mut doc = Document::from_json(&newer).unwrap();
            let before = doc.to_json();
            migrate(version, &mut doc);
            assert_eq!(doc.to_json(), before, "current/later schema {version}");
        }
    }
}
