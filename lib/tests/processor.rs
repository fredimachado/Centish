use plugin::PluginProcessor;
use soundor::Parameters;
use soundor::choices::{BoostType, Eq, InEqType, Oversampling, RightBoostType, RightInEqType};
use soundor::testing::{TestProcessor, TestProcessorBuilder};
use std::f32::consts::{FRAC_1_SQRT_2, TAU};

/// Every parameter set explicitly, so the tests do not lean on the config's
/// defaults. Lead, EQ out with flat sliders, one voice, cab on, 8x.
fn panel(q: &mut Parameters) {
    q.input = 0.;
    q.gate = -40.;
    q.volume = 6.;
    q.treble = 6.;
    q.bass = 4.;
    q.mid = 5.;
    q.lead_drive = 5.;
    q.lead_master = 5.;
    q.master = 5.;
    q.lead = true;
    q.rhythm_bright = false;
    q.lead_bright = false;
    q.lead_fat = false;
    q.eq = Eq::Out;
    q.eq80 = 0.;
    q.eq240 = 0.;
    q.eq750 = 0.;
    q.eq2200 = 0.;
    q.eq6600 = 0.;
    q.output = 0.;
    q.double = false;
    q.spread = 6.;
    q.bypass = false;
    q.cab = true;
    q.oversampling = Oversampling::X8;
    q.input_boost = false;
    q.boost_type = BoostType::Neutral;
    q.boost_level = 12.;
    q.in_eq = false;
    q.in_eq_type = InEqType::Peaking;
    q.in_eq_freq = 1000.;
    q.in_eq_q = 0.707;
    q.in_eq_gain = 0.;
    q.in_low_cut = 20.;
    q.in_high_cut = 20_000.;
    q.definition = 0.;
    q.right_input_boost = false;
    q.right_boost_type = RightBoostType::Neutral;
    q.right_boost_level = 12.;
    q.right_in_eq = false;
    q.right_in_eq_type = RightInEqType::Peaking;
    q.right_in_eq_freq = 1000.;
    q.right_in_eq_q = 0.707;
    q.right_in_eq_gain = 0.;
    q.right_in_low_cut = 20.;
    q.right_in_high_cut = 20_000.;
    q.right_definition = 0.;
}

/// Everything at maximum, both voices on. Leaves `cab` and `oversampling`.
fn hot(q: &mut Parameters) {
    q.double = true;
    q.input = 24.;
    q.output = 12.;
    for v in [
        &mut q.volume,
        &mut q.treble,
        &mut q.bass,
        &mut q.mid,
        &mut q.lead_drive,
        &mut q.lead_master,
        &mut q.master,
        &mut q.eq80,
        &mut q.eq240,
        &mut q.eq750,
        &mut q.eq2200,
        &mut q.eq6600,
    ] {
        *v = 10.;
    }
    q.lead = true;
    q.rhythm_bright = true;
    q.lead_bright = true;
    q.lead_fat = true;
    q.eq = Eq::In;
}

fn amp() -> TestProcessorBuilder<PluginProcessor> {
    TestProcessor::<PluginProcessor>::new().parameters(panel)
}

/// Sliders that are far from flat, for tests that need the EQ to matter.
const SHAPED: [(&str, f64); 5] = [
    ("eq80", 6.),
    ("eq240", -4.),
    ("eq750", -8.),
    ("eq2200", 3.),
    ("eq6600", 7.),
];
fn shaped(mut p: TestProcessorBuilder<PluginProcessor>) -> TestProcessorBuilder<PluginProcessor> {
    for (id, v) in SHAPED {
        p = p.parameter(id, v);
    }
    p
}

fn chord(rate: f32, n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| {
            let t = i as f32 * TAU / rate;
            0.09 * (110. * t).sin() + 0.07 * (165. * t).sin() + 0.05 * (330. * t).sin()
        })
        .collect()
}

fn sine(rate: f32, hz: f32, level: f32, n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| level * (TAU * hz * i as f32 / rate).sin())
        .collect()
}

fn sum(a: &[f32], b: &[f32]) -> Vec<f32> {
    a.iter().zip(b).map(|(a, b)| a + b).collect()
}

fn diff(a: &[f32], b: &[f32]) -> Vec<f32> {
    a.iter().zip(b).map(|(a, b)| a - b).collect()
}

/// The chord with some treble on top, so that tone controls have something
/// to work on everywhere.
fn bright_chord(rate: f32, n: usize) -> Vec<f32> {
    let x = sum(&chord(rate, n), &sine(rate, 3000., 0.03, n));
    sum(&x, &sine(rate, 6000., 0.02, n))
}

fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|x| x * x).sum::<f32>() / x.len() as f32).sqrt()
}

fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0f32, |m, v| m.max(v.abs()))
}

/// RMS of the difference over the larger of the two RMS.
fn relative(a: &[f32], b: &[f32]) -> f32 {
    rms(&diff(a, b)) / rms(a).max(rms(b))
}

/// Normalised correlation: 1 for the same waveform at any level.
fn correlation(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(a, b)| a * b).sum();
    dot / (rms(a) * rms(b) * a.len() as f32)
}

/// The largest sample-to-sample step.
fn step(x: &[f32]) -> f32 {
    x.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0., f32::max)
}

/// Amplitude of the `hz` component of `x`. Give it whole cycles.
fn tone(x: &[f32], rate: f32, hz: f32) -> f32 {
    let (mut re, mut im) = (0f64, 0f64);
    for (i, &v) in x.iter().enumerate() {
        let ph = std::f64::consts::TAU * hz as f64 * i as f64 / rate as f64;
        re += v as f64 * ph.cos();
        im += v as f64 * ph.sin();
    }
    (2. * (re * re + im * im).sqrt() / x.len() as f64) as f32
}

#[test]
fn default_sound_is_centred_and_reports_levels() {
    let mut p = TestProcessor::<PluginProcessor>::new().build();
    let x = chord(48000., 12000);
    let y = p.process(&[&x]);
    assert_eq!(y[0], y[1]);
    assert_ne!(y[0], x);
    let (level, top) = (rms(&y[0][6000..]), peak(&y[0]));
    assert!(level > 0.03 && top < 0.8, "rms {level} peak {top}");
    let input = p.stream("inputPeak").unwrap();
    let output = p.stream("outputPeak").unwrap();
    // The meters hold the recent peak, decaying: never above the true peak,
    // and not far below it at the end of a steady signal.
    let db = |v: f32| 20. * f64::from(v).log10();
    assert!(
        input <= db(peak(&x)) + 0.01 && input > db(peak(&x)) - 6.,
        "{input}"
    );
    assert!(
        output <= db(top) + 0.01 && output > db(top) - 6.,
        "{output}"
    );
}

#[test]
fn quiet_power_chord_keeps_its_body_without_a_burst_of_high_harmonics() {
    // Only low partials at the input. Measure the distortion products on the
    // chord's 40 Hz grid over four whole periods, after the amp settles.
    for rate in [44100, 48000, 96000] {
        let n = rate / 10;
        let mut x = vec![0.; 3 * n];
        for (hz, level) in [
            (80., 0.01),
            (120., 0.006),
            (160., 0.005),
            (240., -0.012),
            (400., 0.004),
            (480., -0.005),
        ] {
            x = sum(&x, &sine(rate as f32, hz, level, x.len()));
        }
        let mut amp = TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate as f64)
            .parameter("oversampling", 2.)
            .parameter("gate", -90.)
            .build();
        let out = amp.process(&[x]);
        let tail = &out[0][2 * n..];
        let highs = (50..=125)
            .map(|k| tone(tail, rate as f32, (40 * k) as f32).powi(2))
            .sum::<f32>();
        let level = rms(tail);
        let ratio = 10. * (highs / (2. * level * level)).log10();
        assert!(
            level > 0.06 && ratio < -52.,
            "{rate}: rms {level}, highs {ratio} dB"
        );
    }
}

const GATES: [f64; 3] = [-90., -40., -20.];

#[test]
fn full_lead_drive_softens_fizz_between_picks() {
    let rate = 44100;
    let n = rate / 10;
    let mut x = vec![0.; n * 24];
    for (hz, level) in [(80., 0.01), (120., 0.008), (240., -0.012), (480., -0.004)] {
        x = sum(&x, &sine(rate as f32, hz, level, x.len()));
    }
    let pick = sine(rate as f32, 3000., 0.03, n);
    for start in [0, 23 * n] {
        for (y, p) in x[start..].iter_mut().zip(&pick) {
            *y += p;
        }
    }
    let mut amp = TestProcessor::<PluginProcessor>::new()
        .sample_rate(rate as f64)
        .parameter("leadDrive", 10.)
        .parameter("treble", 8.5)
        .parameter("oversampling", 2.)
        .parameter("gate", -90.)
        .build();
    let out = amp.process(&[x]);
    let y = &out[0];
    let early = &y[5 * n..6 * n];
    let late = &y[22 * n..23 * n];
    let highs = |s: &[f32]| {
        (50..=125)
            .map(|k| tone(s, rate as f32, (40 * k) as f32).powi(2))
            .sum::<f32>()
            .sqrt()
    };
    assert!(rms(late) > 0.7 * rms(early));
    assert!(highs(early) > 0.005 && highs(late) < 0.35 * highs(early));
    assert!(highs(&y[23 * n..]) > 0.7 * highs(&y[..n]));
}

#[test]
fn all_layouts_handle_silence_and_double_at_variable_block_sizes() {
    for rate in [44100., 48000., 96000.] {
        let x = chord(rate as f32, 6600);
        for gate in GATES {
            let build = |size, layout| {
                amp()
                    .block_size(size)
                    .sample_rate(rate)
                    .named_layout(layout)
                    .parameter("gate", gate)
                    .parameter("double", 1.)
                    .parameter("output", -12.)
            };
            let mut baseline = Vec::new();
            for size in [4096, 127, 1] {
                let mut p = build(size, "guitar").build();
                let y = p.process(&[&x]);
                if baseline.is_empty() {
                    baseline = y.clone();
                }
                assert_eq!(baseline, y, "{rate} gate {gate} {size}");
                // At a Spread of 6 ms the second take is never less than 4 ms behind.
                assert!(y[1][..(0.004 * rate) as usize].iter().all(|&s| s == 0.));
                assert!(rms(&y[1]) > 0.02, "{rate} gate {gate} {size}");
                assert!(y[0].iter().zip(&y[1]).any(|(a, b)| (a - b).abs() > 0.05));
                // The fold below is exact only with the limiter idle.
                assert!(peak(&y[0]) + peak(&y[1]) < 0.8 * 2f32.sqrt());
                p.reset();
                assert_eq!(p.process(&[&x]), y);
                p.reset();
                assert!(
                    p.process(&[vec![0.; 1024]])
                        .iter()
                        .flatten()
                        .all(|&s| s == 0.)
                );

                let mut stereo = build(size, "stereo").build();
                assert_eq!(stereo.process(&[&x, &x]), y);
                stereo.reset();
                let silence = stereo.process(&[vec![0.; 1024], vec![0.; 1024]]);
                assert!(silence.iter().flatten().all(|&s| s == 0.));

                let mut mono = build(size, "mono").parameter("double", 0.).build();
                assert_eq!(mono.process(&[&x])[0], y[0]);
                mono.set_parameter("double", 1.);
                mono.prepare(rate, size);
                let fold = mono.process(&[&x]);
                for (i, sample) in fold[0].iter().enumerate() {
                    let expected = (y[0][i] + y[1][i]) * FRAC_1_SQRT_2;
                    assert!(
                        (expected - sample).abs() < 1e-5,
                        "{rate} gate {gate} {size} {i}"
                    );
                }
                mono.reset();
                assert!(mono.process(&[vec![0.; 1024]])[0].iter().all(|&s| s == 0.));
            }
        }
    }
}

#[test]
fn bypass_preserves_the_actual_stereo_input_and_output_trim_is_in_db() {
    let x = chord(48000., 6000);
    let silent = vec![0.; x.len()];
    let mut p = amp()
        .named_layout("stereo")
        .parameter("bypass", 1.)
        .parameter("double", 1.)
        .build();
    assert_eq!(p.process(&[&x, &silent]), [x.clone(), silent]);
    let run = |db| {
        amp()
            .parameter("master", 3.)
            .parameter("output", db)
            .build()
            .process(&[&x])
    };
    let (quiet, loud) = (run(-20.), run(0.));
    assert!(peak(&loud[0]) < 0.8, "the limiter must be idle");
    let ratio = rms(&quiet[0]) / rms(&loud[0]);
    assert!((ratio - 0.1).abs() < 1e-4, "{ratio}");
}

const SLIDERS: [&str; 5] = ["eq80", "eq240", "eq750", "eq2200", "eq6600"];

#[test]
fn every_control_changes_the_audio() {
    let x = bright_chord(48000., 12000);
    let lead_only = ["leadDrive", "leadMaster", "leadBright", "leadFat", "lead"];
    let mut cases: Vec<(&str, f64, f64)> = [
        "volume",
        "treble",
        "bass",
        "mid",
        "leadDrive",
        "leadMaster",
        "master",
    ]
    .iter()
    .map(|&id| (id, 2., 9.))
    .collect();
    cases.extend([
        ("input", -12., 12.),
        ("lead", 0., 1.),
        ("rhythmBright", 0., 1.),
        ("leadBright", 0., 1.),
        ("leadFat", 0., 1.),
        ("eq", 0., 1.),
    ]);
    cases.extend(SLIDERS.map(|id| (id, -10., 10.)));
    let mut weak = Vec::new();
    for lead in [1., 0.] {
        for &(id, lo, hi) in &cases {
            if lead == 0. && lead_only.contains(&id) {
                continue;
            }
            // The sliders are off centre throughout, and in for their own test.
            let eq = if id.starts_with("eq") { 0. } else { 1. };
            let run = |v| {
                shaped(amp())
                    .parameter("lead", lead)
                    .parameter("output", -12.)
                    .parameter("eq", eq)
                    .parameter(id, v)
                    .build()
                    .process(&[&x])
            };
            let change = relative(&run(lo)[0][6000..], &run(hi)[0][6000..]);
            if change < 0.02 {
                weak.push(format!("lead {lead}: {id} changes the output by {change}"));
            }
        }
        // Quiet sine sits between -90 (Off) and -20 dB so Gate clearly changes it.
        let quiet = sine(48000., 220., 0.012, 12000);
        let run_gate = |v| {
            shaped(amp())
                .parameter("lead", lead)
                .parameter("output", -12.)
                .parameter("eq", 1.)
                .parameter("gate", v)
                .build()
                .process(&[&quiet])
        };
        let (off, closed) = (run_gate(-90.), run_gate(-20.));
        let reference = rms(&off[0][6000..]);
        let change = relative(&off[0][6000..], &closed[0][6000..]);
        if !(reference > 0. && change.is_finite() && change >= 0.02) {
            weak.push(format!(
                "lead {lead}: gate reference {reference}, change {change}"
            ));
        }
        // Input Boost switch (with nonzero Level), Type (while on) and Level (while on).
        for (label, set_a, set_b) in [
            (
                "inputBoost",
                [("inputBoost", 0.), ("boostType", 0.), ("boostLevel", 12.)],
                [("inputBoost", 1.), ("boostType", 0.), ("boostLevel", 12.)],
            ),
            (
                "boostType",
                [("inputBoost", 1.), ("boostType", 0.), ("boostLevel", 12.)],
                [("inputBoost", 1.), ("boostType", 1.), ("boostLevel", 12.)],
            ),
            (
                "boostLevel",
                [("inputBoost", 1.), ("boostType", 0.), ("boostLevel", 0.)],
                [("inputBoost", 1.), ("boostType", 0.), ("boostLevel", 24.)],
            ),
        ] {
            let run_boost = |pairs: [(&str, f64); 3]| {
                let mut b = shaped(amp())
                    .parameter("lead", lead)
                    .parameter("output", -12.)
                    .parameter("eq", 1.);
                for (id, v) in pairs {
                    b = b.parameter(id, v);
                }
                b.build().process(&[&x])
            };
            let change = relative(&run_boost(set_a)[0][6000..], &run_boost(set_b)[0][6000..]);
            if change < 0.02 {
                weak.push(format!(
                    "lead {lead}: {label} changes the output by {change}"
                ));
            }
        }
        // Input EQ: whole switch, Type, Frequency, Q, Gain, Low Cut, High Cut and Definition.
        type EqCase = (
            &'static str,
            &'static [(&'static str, f64)],
            &'static [(&'static str, f64)],
        );
        let eq_cases: &[EqCase] = &[
            (
                "inEq",
                &[("inEq", 0.), ("inEqFreq", 600.), ("inEqGain", 9.)],
                &[("inEq", 1.), ("inEqFreq", 600.), ("inEqGain", 9.)],
            ),
            (
                "inEqType",
                &[
                    ("inEq", 1.),
                    ("inEqType", 0.),
                    ("inEqFreq", 500.),
                    ("inEqGain", 10.),
                ],
                &[
                    ("inEq", 1.),
                    ("inEqType", 1.),
                    ("inEqFreq", 500.),
                    ("inEqGain", 10.),
                ],
            ),
            (
                "inEqFreq",
                &[
                    ("inEq", 1.),
                    ("inEqType", 0.),
                    ("inEqFreq", 160.),
                    ("inEqGain", 10.),
                ],
                &[
                    ("inEq", 1.),
                    ("inEqType", 0.),
                    ("inEqFreq", 3000.),
                    ("inEqGain", 10.),
                ],
            ),
            (
                "inEqQ",
                &[
                    ("inEq", 1.),
                    ("inEqType", 0.),
                    ("inEqFreq", 330.),
                    ("inEqQ", 0.2),
                    ("inEqGain", 10.),
                ],
                &[
                    ("inEq", 1.),
                    ("inEqType", 0.),
                    ("inEqFreq", 330.),
                    ("inEqQ", 4.),
                    ("inEqGain", 10.),
                ],
            ),
            (
                "inEqGain",
                &[("inEq", 1.), ("inEqFreq", 330.), ("inEqGain", -12.)],
                &[("inEq", 1.), ("inEqFreq", 330.), ("inEqGain", 12.)],
            ),
            (
                "inLowCut",
                &[("inEq", 1.), ("inLowCut", 20.)],
                &[("inEq", 1.), ("inLowCut", 500.)],
            ),
            (
                "inHighCut",
                &[("inEq", 1.), ("inHighCut", 20_000.)],
                &[("inEq", 1.), ("inHighCut", 1000.)],
            ),
            (
                "definition",
                &[("inEq", 1.), ("definition", -10.)],
                &[("inEq", 1.), ("definition", 10.)],
            ),
        ];
        for &(label, set_a, set_b) in eq_cases {
            let run_eq = |pairs: &[(&str, f64)]| {
                let mut b = shaped(amp())
                    .parameter("lead", lead)
                    .parameter("output", -12.)
                    .parameter("eq", 1.);
                for &(id, v) in pairs {
                    b = b.parameter(id, v);
                }
                b.build().process(&[&x])
            };
            let change = relative(&run_eq(set_a)[0][6000..], &run_eq(set_b)[0][6000..]);
            if change < 0.02 {
                weak.push(format!(
                    "lead {lead}: {label} changes the output by {change}"
                ));
            }
        }
    }
    assert!(weak.is_empty(), "{}", weak.join("\n"));
}

#[test]
fn each_eq_slider_boosts_its_own_band() {
    let rate = 48000.;
    let centres = [80., 240., 750., 2200., 6600.];
    let mut weak = Vec::new();
    for lead in [0., 1.] {
        for (i, id) in SLIDERS.into_iter().enumerate() {
            let (own, far) = (centres[i], centres[(i + 3) % 5]);
            let x = sum(&sine(rate, own, 0.02, 9600), &sine(rate, far, 0.02, 9600));
            let run = |v| {
                amp()
                    .parameter("lead", lead)
                    .parameter("cab", 0.)
                    .parameter("eq", 0.)
                    .parameter(id, v)
                    .build()
                    .process(&[&x])
            };
            let (cut, boost) = (run(-10.), run(10.));
            let gain = |hz| tone(&boost[0][4800..], rate, hz) / tone(&cut[0][4800..], rate, hz);
            let (own_gain, far_gain) = (gain(own), gain(far));
            if own_gain < 4. || own_gain < 3. * far_gain {
                weak.push(format!(
                    "lead {lead}: {id} moves {own} Hz by x{own_gain} and {far} Hz by x{far_gain}"
                ));
            }
        }
    }
    assert!(weak.is_empty(), "{}", weak.join("\n"));
}

#[test]
fn eq_out_ignores_the_sliders_and_auto_follows_lead() {
    let x = bright_chord(48000., 9600);
    let run = |eq, lead, sliders: Option<f64>| {
        let mut p = amp()
            .parameter("double", 1.)
            .parameter("output", -12.)
            .parameter("eq", eq)
            .parameter("lead", lead);
        match sliders {
            Some(v) => {
                for id in SLIDERS {
                    p = p.parameter(id, v);
                }
            }
            None => p = shaped(p),
        }
        p.build().process(&[&x])
    };
    for lead in [0., 1.] {
        let out = run(1., lead, Some(-10.));
        assert_eq!(out, run(1., lead, Some(10.)), "lead {lead}");
        assert_eq!(out, run(1., lead, None), "lead {lead}");
        assert_ne!(run(0., lead, None), out, "lead {lead}");
    }
    assert_eq!(run(2., 0., None), run(1., 0., None));
    assert_eq!(run(2., 1., None), run(0., 1., None));
}

#[test]
fn masters_are_volume_in_lead_and_lead_controls_rest_in_rhythm() {
    let x = chord(48000., 12000);
    for cab in [0., 1.] {
        for (id, lo, hi) in [("master", 3., 7.), ("leadMaster", 3., 8.)] {
            let run = |v| {
                amp()
                    .parameter("cab", cab)
                    .parameter("output", -18.)
                    .parameter(id, v)
                    .build()
                    .process(&[&x])
            };
            let (quiet, loud) = (run(lo), run(hi));
            let (quiet, loud) = (&quiet[0][6000..], &loud[0][6000..]);
            assert!(peak(loud) < 0.8, "cab {cab} {id}: the limiter must be idle");
            let (ratio, shape) = (rms(loud) / rms(quiet), correlation(quiet, loud));
            assert!(ratio > 2., "cab {cab} {id}: x{ratio}");
            assert!(shape > 0.99, "cab {cab} {id}: correlation {shape}");
        }
        let x = bright_chord(48000., 12000);
        for (id, lo, hi) in [
            ("leadMaster", 0., 10.),
            ("leadBright", 0., 1.),
            ("leadFat", 0., 1.),
        ] {
            let run = |v| {
                amp()
                    .parameter("lead", 0.)
                    .parameter("cab", cab)
                    .parameter("output", -12.)
                    .parameter(id, v)
                    .build()
                    .process(&[&x])
            };
            let change = relative(&run(lo)[0][6000..], &run(hi)[0][6000..]);
            assert!(change < 0.01, "cab {cab}: {id} changes Rhythm by {change}");
        }
    }
}

#[test]
fn cab_off_passes_highs_with_both_voices() {
    for rate in [44100., 48000., 96000.] {
        let high = sine(rate as f32, 8000., 0.08, 12000);
        for lead in [0., 1.] {
            let run = |size, cab| {
                amp()
                    .sample_rate(rate)
                    .block_size(size)
                    .parameter("lead", lead)
                    .parameter("cab", cab)
                    .parameter("double", 1.)
                    .build()
                    .process(&[&high])
            };
            let (speaker, raw) = (run(127, 1.), run(127, 0.));
            for c in 0..2 {
                let (level, cabbed) = (rms(&raw[c][6000..]), rms(&speaker[c][6000..]));
                assert!(
                    level > 0.02 && level > 4. * cabbed,
                    "{rate} lead {lead} channel {c}: {level} against {cabbed} through the cab"
                );
            }
            assert_ne!(raw[0], raw[1]);
            for n in [1, 4096] {
                assert_eq!(raw, run(n, 0.));
            }
        }
    }
}

#[test]
fn cab_switch_fades_from_the_running_signal_in_both_directions() {
    let x = chord(48000., 36000);
    for (from, to) in [(1., 0.), (0., 1.)] {
        let create = |cab| amp().parameter("cab", cab).build();
        let original = create(from).process(&[&x]);
        let target = create(to).process(&[&x]);
        let mut changing = create(from);
        let i = 4000;
        changing.process(&[&x[..i]]);
        changing.set_parameter("cab", to);
        let y = changing.process(&[&x[i..]]);
        let gap = (target[0][i] - original[0][i]).abs();
        let first = (y[0][0] - original[0][i]).abs();
        assert!(
            first < 0.005 && first < 0.1 * gap,
            "{from} to {to}: {first}"
        );
        assert!(step(&y[0][..480]) < 1.5 * step(&original[0]).max(step(&target[0])));
        let tail = x.len() - 512;
        for (a, b) in y[0][tail - i..].iter().zip(&target[0][tail..]) {
            assert!((a - b).abs() < 0.001, "{from} to {to}: {a} against {b}");
        }
    }
}

/// The chord as a square wave, as hot as an input gets.
fn square(rate: f32, n: usize) -> Vec<f32> {
    chord(rate, n).iter().map(|v| v.signum()).collect()
}

const RATES: [f64; 5] = [32000., 44100., 48000., 96000., 192000.];

#[test]
fn silence_bad_samples_and_minimum_settings_at_every_rate() {
    for rate in RATES {
        for cab in [0., 1.] {
            // Test the ungated path (Off) and the enabled gate's detector/floors (-40).
            for gate in [-90., -40.] {
                let mut p = amp()
                    .sample_rate(rate)
                    .parameters(hot)
                    .parameter("cab", cab)
                    .parameter("gate", gate)
                    .build();
                assert_eq!(p.process(&[vec![0.; 128]]), vec![vec![0.; 128]; 2]);
                let mut x = square(rate as f32, 12000);
                x[..4].copy_from_slice(&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::MAX]);
                x[6000] = f32::MIN;
                x[6001] = f32::NAN;
                let y = p.process(&[x]);
                assert!(
                    y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.),
                    "{rate} cab {cab} gate {gate}"
                );
                assert!(
                    rms(&y[0]) > 0.01 && rms(&y[1]) > 0.01,
                    "{rate} cab {cab} gate {gate}"
                );
                // Everything to its minimum while it plays; keep the selected Gate.
                for id in [
                    "volume",
                    "treble",
                    "bass",
                    "mid",
                    "leadDrive",
                    "leadMaster",
                    "master",
                    "lead",
                    "rhythmBright",
                    "leadBright",
                    "leadFat",
                    "double",
                    "eq",
                    "oversampling",
                ] {
                    p.set_parameter(id, 0.);
                }
                for id in SLIDERS {
                    p.set_parameter(id, -10.);
                }
                p.set_parameter("input", -24.);
                p.set_parameter("output", -36.);
                let y = p.process(&[chord(rate as f32, 16000)]);
                assert!(
                    y.iter().flatten().all(|s| s.is_finite()),
                    "{rate} cab {cab} gate {gate}"
                );
            }
        }
    }
}

#[test]
fn tail_dies_away_after_loud_input_at_maximum_settings() {
    // With every control at maximum a square wave at +24 dB drives the grids
    // far past their bias and charges the coupling capacitors, as it would
    // in the amp. Their recovery is what sounds on: measured at 0.30 to
    // 0.41 s to fall below this level, against about 0.1 s at ordinary
    // settings.
    const TAIL_SECONDS: f64 = 0.7;
    const TAIL_RMS: f32 = 1e-4;
    let mut loud = Vec::new();
    for rate in RATES {
        for cab in [0., 1.] {
            // -40 stays open longer than -20 after a stop, and Off tests the ungated path.
            for gate in [-90., -40.] {
                let mut p = amp()
                    .sample_rate(rate)
                    .parameters(hot)
                    .parameter("cab", cab)
                    .parameter("gate", gate)
                    .build();
                p.process(&[square(rate as f32, 12000)]);
                let tail = p.process(&[vec![0.; (rate * TAIL_SECONDS) as usize]]);
                for (c, channel) in tail.iter().enumerate() {
                    let level = rms(&channel[channel.len() - 256..]);
                    if level >= TAIL_RMS {
                        loud.push(format!(
                            "{rate} Hz, cab {cab}, gate {gate}, channel {c}: RMS {level:.3e} after {TAIL_SECONDS} s"
                        ));
                    }
                }
            }
        }
    }
    assert!(loud.is_empty(), "{}", loud.join("\n"));
}

#[test]
fn loud_burst_at_maximum_settles_to_exact_zeros() {
    // Set by the owner of the DSP; see the report on the second voice at 192 kHz.
    const SETTLE_SECONDS: f64 = 4.;
    let mut residue = Vec::new();
    for rate in RATES {
        for cab in [0., 1.] {
            // -40 stays open longer than -20 after a stop, and Off tests the ungated path.
            for gate in [-90., -40.] {
                let mut p = amp()
                    .sample_rate(rate)
                    .parameters(hot)
                    .parameter("cab", cab)
                    .parameter("gate", gate)
                    .build();
                p.process(&[square(rate as f32, 12000)]);
                // Render a little past the bound, so that "reached zero" also
                // means "stayed there".
                let n = (rate * (SETTLE_SECONDS + 0.25)) as usize;
                let tail = p.process(&[vec![0.; n]]);
                for (c, channel) in tail.iter().enumerate() {
                    let last = channel.iter().rposition(|&s| s != 0.).unwrap_or(0);
                    if last as f64 >= rate * SETTLE_SECONDS {
                        let end = &channel[n - (rate * 0.1) as usize..];
                        residue.push(format!(
                            "{rate} Hz, cab {cab}, gate {gate}, channel {c}: non-zero at {:.3} s, \
                             peak of the last 0.1 s {:.3e}",
                            last as f64 / rate,
                            peak(end)
                        ));
                    }
                }
            }
        }
    }
    assert!(residue.is_empty(), "{}", residue.join("\n"));
}

#[test]
fn oversampling_options_sound_nearly_the_same() {
    for rate in [44100., 48000., 96000.] {
        let x = chord(rate as f32, (rate * 0.4) as usize);
        let half = x.len() / 2;
        for lead in [0., 1.] {
            let run = |os| {
                amp()
                    .sample_rate(rate)
                    .parameter("lead", lead)
                    .parameter("double", 1.)
                    .parameter("oversampling", os)
                    .build()
                    .process(&[&x])
            };
            let ys = [run(0.), run(1.), run(2.)];
            for (a, b) in [(0, 1), (1, 2), (0, 2)] {
                assert_ne!(ys[a], ys[b]);
                for (c, (ya, yb)) in ys[a].iter().zip(&ys[b]).enumerate() {
                    let (ya, yb) = (&ya[half..], &yb[half..]);
                    let db = 20. * (rms(ya) / rms(yb)).log10();
                    let change = relative(ya, yb);
                    assert!(db.abs() < 0.1, "{rate} lead {lead} {a}/{b} ch {c}: {db} dB");
                    assert!(change < 0.03, "{rate} lead {lead} {a}/{b} ch {c}: {change}");
                }
            }
        }
    }
}

#[test]
fn each_oversampling_option_is_deterministic_and_silent_at_rest() {
    for rate in [44100., 96000.] {
        let x = chord(rate as f32, 4800);
        for os in [0., 1., 2.] {
            for gate in GATES {
                let mut baseline = Vec::new();
                for size in [4096, 127, 1] {
                    let mut p = amp()
                        .sample_rate(rate)
                        .block_size(size)
                        .parameter("gate", gate)
                        .parameter("double", 1.)
                        .parameter("oversampling", os)
                        .build();
                    assert!(
                        p.process(&[vec![0.; 512]])
                            .iter()
                            .flatten()
                            .all(|&s| s == 0.)
                    );
                    p.reset();
                    let y = p.process(&[&x]);
                    if baseline.is_empty() {
                        baseline = y.clone();
                    }
                    assert_eq!(baseline, y, "{rate} {os} gate {gate} {size}");
                    p.reset();
                    assert_eq!(p.process(&[&x]), y, "{rate} {os} gate {gate} {size}");
                    p.reset();
                    assert!(
                        p.process(&[vec![0.; 512]])
                            .iter()
                            .flatten()
                            .all(|&s| s == 0.)
                    );
                }
            }
        }
    }
}

#[test]
fn changing_oversampling_mid_stream_is_smooth_and_settles() {
    let mut bad = Vec::new();
    for rate in [44100., 48000., 96000.] {
        let x = chord(rate as f32, (rate * 0.4) as usize);
        let i = x.len() / 4;
        for lead in [0., 1.] {
            let create = |os| {
                amp()
                    .sample_rate(rate)
                    .parameter("lead", lead)
                    .parameter("double", 1.)
                    .parameter("oversampling", os)
                    .build()
            };
            let steady = [0., 1., 2.].map(|os| create(os).process(&[&x]));
            for (from, to) in [(0, 1), (1, 2), (2, 0), (1, 0)] {
                let mut p = create(from as f64);
                let head = p.process(&[&x[..i]]);
                p.set_parameter("oversampling", to as f64);
                let y = p.process(&[&x[i..]]);
                let case = format!("{rate} lead {lead} {from} to {to}");
                assert!(
                    y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.),
                    "{case}"
                );
                for c in 0..2 {
                    let own = step(&steady[from][c]).max(step(&steady[to][c]));
                    let mut joined = head[c][i - 8..].to_vec();
                    joined.extend(&y[c][..(rate * 0.03) as usize]);
                    let jump = step(&joined);
                    let s = (rate * 0.1) as usize;
                    let w = s..s + (rate * 0.02) as usize;
                    let error = relative(&y[c][w.clone()], &steady[to][c][i + w.start..i + w.end]);
                    if jump > 1.5 * own {
                        bad.push(format!(
                            "{case}, channel {c}: a step of {jump:.4} where the signal's own \
                             largest is {own:.4} (x{:.2})",
                            jump / own
                        ));
                    }
                    if error > 0.01 {
                        bad.push(format!(
                            "{case}, channel {c}: {error:.4} away from the new option after 0.1 s"
                        ));
                    }
                }
            }
        }
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}

#[test]
fn double_switched_mid_stream_starts_idle_and_recentres() {
    let x = chord(48000., 30000);
    let single = amp().build().process(&[&x]);
    let mut p = amp().build();
    let a = p.process(&[&x[..6000]]);
    assert_eq!(a[0], a[1]);
    p.set_parameter("double", 1.);
    let b = p.process(&[&x[6000..12000]]);
    p.set_parameter("double", 0.);
    let c = p.process(&[&x[12000..]]);
    // The left channel never hears Double.
    let left: Vec<f32> = [&a[0], &b[0], &c[0]]
        .into_iter()
        .flatten()
        .copied()
        .collect();
    assert_eq!(left, single[0]);
    // The second voice comes in from the first, without a jump, and then
    // plays a take of its own.
    let start = (b[1][0] - b[0][0]).abs();
    assert!(start < 1e-3, "{start}");
    assert!(step(&b[1][..960]) < 1.5 * step(&single[0]));
    assert!(relative(&b[0][3000..], &b[1][3000..]) > 0.05);
    // Off again, the channels become identical once the fade is over.
    let last = c[0].iter().zip(&c[1]).rposition(|(l, r)| l != r);
    assert!(c[0][6000..] == c[1][6000..], "still apart at {last:?}");
    // The second voice rests while Double is off and restarts from idle: one
    // that played before, then rested, comes back exactly as one that never
    // played.
    let mut q = amp().parameter("double", 1.).build();
    q.process(&[&x[..2000]]);
    q.set_parameter("double", 0.);
    q.process(&[&x[2000..6000]]);
    q.set_parameter("double", 1.);
    assert_eq!(q.process(&[&x[6000..12000]]), b);
}

#[test]
fn spread_sets_how_far_behind_the_second_take_plays() {
    // A plucked burst of noise after silence: one onset to time on each side.
    let rate = 48000.;
    let mut seed = 1u32;
    let x: Vec<f32> = (0..12000)
        .map(|i| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let noise = (seed >> 8) as f32 / 8388608. - 1.;
            if i < 4800 {
                0.
            } else {
                0.3 * noise * (-((i - 4800) as f32) / 2000.).exp()
            }
        })
        .collect();
    let onset = |y: &[f32]| {
        let threshold = 0.1 * peak(y);
        y.iter().position(|v| v.abs() > threshold).unwrap() as f32 / rate
    };
    let mut lags = Vec::new();
    for ms in [3., 6., 20.] {
        let y = amp()
            .parameter("double", 1.)
            .parameter("spread", ms)
            .build()
            .process(&[&x]);
        let lag = (onset(&y[1]) - onset(&y[0])) * 1000.;
        assert!(
            (0.6 * ms..=1.4 * ms).contains(&(lag as f64)),
            "{ms} ms: lag {lag} ms"
        );
        lags.push(lag);
    }
    assert!(lags[0] < lags[1] && lags[1] < lags[2], "{lags:?}");
}

#[test]
fn gate_reads_the_trimmed_guitar_before_both_voices() {
    let x = sine(48000., 220., 0.012, 12000);
    let db = |v: f32| 20. * f64::from(v).log10();

    // Below -20's lower knee (~0.0273): both wet channels stay silent while
    // the input meter still reads the signal before attenuation.
    let mut closed = amp()
        .sample_rate(48000.)
        .parameter("gate", -20.)
        .parameter("double", 1.)
        .build();
    let y_closed = closed.process(&[&x]);
    assert_eq!(peak(&y_closed[0]), 0.);
    assert_eq!(peak(&y_closed[1]), 0.);
    assert_eq!(closed.stream("gateGain"), Some(0.));
    let input_meter = closed.stream("inputPeak").unwrap();
    assert!(
        input_meter <= db(peak(&x)) + 0.01 && input_meter > db(peak(&x)) - 6.,
        "input meter {input_meter}"
    );

    // Above -40 and at Off: both wet channels produce audio and gate is open.
    for gate in [-40., -90.] {
        let mut open = amp()
            .sample_rate(48000.)
            .parameter("gate", gate)
            .parameter("double", 1.)
            .build();
        let y = open.process(&[&x]);
        assert!(
            rms(&y[0][6000..]) > 0.01 && rms(&y[1][6000..]) > 0.01,
            "gate {gate}"
        );
        assert!(
            (open.stream("gateGain").unwrap() - 1.).abs() < 2e-6,
            "gate {gate}: {:?}",
            open.stream("gateGain")
        );
    }

    // Moving Input and Gate together by the same dB holds the settled gain.
    let mid_knee = sine(48000., 220., 0.0063, 12000);
    let settled = |input_db, gate_db| {
        let mut p = amp()
            .sample_rate(48000.)
            .parameter("input", input_db)
            .parameter("gate", gate_db)
            .build();
        p.process(&[&mid_knee]);
        p.stream("gateGain").unwrap()
    };
    let g_base = settled(0., -40.);
    let g_shifted = settled(6., -34.);
    assert!(
        g_base > 0.3 && g_base < 0.7 && (g_base - g_shifted).abs() < 1e-4,
        "base {g_base} shifted {g_shifted}"
    );

    // Moving Input alone crosses the knee.
    assert_eq!(settled(-12., -40.), 0.);
    assert!((settled(12., -40.) - 1.).abs() < 2e-6);

    // Mono, equal stereo, and cancelling stereo folding.
    let mut mono = amp()
        .sample_rate(48000.)
        .named_layout("mono")
        .parameter("gate", -40.)
        .build();
    let y_mono = mono.process(&[&x]);
    assert!(rms(&y_mono[0][6000..]) > 0.01);
    assert!((mono.stream("gateGain").unwrap() - 1.).abs() < 2e-6);

    let mut equal = amp()
        .sample_rate(48000.)
        .named_layout("stereo")
        .parameter("gate", -40.)
        .build();
    let y_equal = equal.process(&[&x, &x]);
    assert_eq!(y_equal[0], y_mono[0]);
    assert!((equal.stream("gateGain").unwrap() - 1.).abs() < 2e-6);

    let neg_x: Vec<f32> = x.iter().map(|v| -v).collect();
    let mut cancel = amp()
        .sample_rate(48000.)
        .named_layout("stereo")
        .parameter("gate", -40.)
        .parameter("double", 1.)
        .build();
    let y_cancel = cancel.process(&[&x, &neg_x]);
    assert_eq!(peak(&y_cancel[0]), 0.);
    assert_eq!(peak(&y_cancel[1]), 0.);
    assert_eq!(cancel.stream("gateGain"), Some(0.));
}

#[test]
fn gate_gain_reports_the_last_sample_of_each_block() {
    let mut p = amp()
        .sample_rate(48000.)
        .block_size(4800)
        .parameter("gate", -20.)
        .build();

    // Closed block.
    p.process(&[vec![0.01_f32; 480]]);
    assert_eq!(p.stream("gateGain"), Some(0.));

    // Opening block (~0.56 ms = 27 samples of 0.5 reaches ~0.9).
    p.process(&[vec![0.5_f32; 27]]);
    let opened = p.stream("gateGain").unwrap();
    assert!((0.88..0.93).contains(&opened), "opening gain {opened}");

    // Zero-length block publishes the current gain without advancing the detector.
    p.process(&[Vec::<f32>::new()]);
    assert_eq!(p.stream("gateGain"), Some(opened));

    // Sustained loud block reaches unity.
    p.process(&[vec![0.5_f32; 4800]]);
    assert!((p.stream("gateGain").unwrap() - 1.).abs() < 2e-6);

    // Closing block after loud stop: 48 ms of silence is partway down.
    p.process(&[vec![0.0_f32; 2304]]);
    let closing = p.stream("gateGain").unwrap();
    assert!(closing > 0.05 && closing < 0.9, "closing gain {closing}");

    // Long silence block reaches exact zero.
    p.process(&[vec![0.0_f32; 14400]]);
    assert_eq!(p.stream("gateGain"), Some(0.));

    // Block partitioning preserves both audio and final published gain.
    let mut seq = vec![0.5_f32; 1200];
    seq.extend(std::iter::repeat_n(0.0_f32, 2304));
    let mut reference = amp()
        .sample_rate(48000.)
        .block_size(seq.len())
        .parameter("gate", -40.)
        .build();
    let ref_y = reference.process(&[&seq]);
    let ref_gain = reference.stream("gateGain").unwrap();
    for size in [127, 1] {
        let mut parted = amp()
            .sample_rate(48000.)
            .block_size(size)
            .parameter("gate", -40.)
            .build();
        let y = parted.process(&[&seq]);
        assert_eq!(y, ref_y, "size {size}");
        assert_eq!(parted.stream("gateGain"), Some(ref_gain), "size {size}");
    }
}

#[test]
fn moving_gate_eases_the_linear_threshold_all_the_way_to_off() {
    let mut p = amp().sample_rate(48000.).parameter("gate", -20.).build();

    p.process(&[vec![0.01_f32; 4800]]);
    assert_eq!(p.stream("gateGain"), Some(0.));

    p.set_parameter("gate", -90.);
    p.process(&[vec![0.01_f32; 48]]);
    assert_eq!(p.stream("gateGain"), Some(0.));

    p.process(&[vec![0.01_f32; 432]]);
    let mid = p.stream("gateGain").unwrap();
    assert!(
        (mid - 0.325).abs() < 0.01,
        "10 ms checkpoint: got {mid}, want ~0.325"
    );

    p.process(&[vec![0.01_f32; 4320]]);
    assert!((p.stream("gateGain").unwrap() - 1.).abs() < 2e-6);

    for frames in [19200, 4800] {
        p.process(&[vec![0_f32; frames]]);
        assert!((p.stream("gateGain").unwrap() - 1.).abs() < 2e-6);
    }

    // Returning to -20 closes on the same sub-knee signal.
    p.set_parameter("gate", -20.);
    p.process(&[vec![0.01_f32; 24000]]);
    assert_eq!(p.stream("gateGain"), Some(0.));

    // Partition invariance when moves happen at the same sample.
    let run_partition = |size| {
        let mut q = amp()
            .sample_rate(48000.)
            .block_size(size)
            .parameter("gate", -20.)
            .build();
        let a = q.process(&[vec![0.01_f32; 4800]]);
        q.set_parameter("gate", -90.);
        let b = q.process(&[vec![0.01_f32; 480]]);
        (a, b, q.stream("gateGain").unwrap())
    };
    let ref_part = run_partition(4800);
    for size in [128, 1] {
        assert_eq!(run_partition(size), ref_part, "partition size {size}");
    }

    // -89.9 <-> Off with a steady input below -89.9's lower knee (~8.72e-6).
    let mut low = amp().sample_rate(48000.).parameter("gate", -89.9).build();
    low.process(&[vec![0.000005_f32; 4800]]);
    assert_eq!(low.stream("gateGain"), Some(0.));

    low.set_parameter("gate", -90.);
    low.process(&[vec![0.000005_f32; 4800]]);
    assert!((low.stream("gateGain").unwrap() - 1.).abs() < 2e-6);

    for frames in [19200, 4800] {
        low.process(&[vec![0_f32; frames]]);
        assert!((low.stream("gateGain").unwrap() - 1.).abs() < 2e-6);
    }

    low.set_parameter("gate", -89.9);
    low.process(&[vec![0.000005_f32; 24000]]);
    assert_eq!(low.stream("gateGain"), Some(0.));
}

#[test]
fn bypass_preserves_a_signal_the_gate_closes() {
    let left = sine(48000., 220., 0.005, 6000);
    let right: Vec<f32> = (0..6000)
        .map(|i| 0.002 * (TAU * 330. * i as f32 / 48000.).cos())
        .collect();
    let mut bypassed = amp()
        .sample_rate(48000.)
        .named_layout("stereo")
        .parameter("gate", -20.)
        .parameter("double", 1.)
        .parameter("bypass", 1.)
        .build();
    assert_eq!(
        bypassed.process(&[&left, &right]),
        [left.clone(), right.clone()]
    );

    let mut active = amp()
        .sample_rate(48000.)
        .named_layout("stereo")
        .parameter("gate", -20.)
        .parameter("double", 1.)
        .parameter("bypass", 0.)
        .build();
    let wet = active.process(&[&left, &right]);
    assert_eq!(peak(&wet[0]), 0.);
    assert_eq!(peak(&wet[1]), 0.);
    assert_eq!(active.stream("gateGain"), Some(0.));
}

#[test]
fn boost_off_ignores_type_and_level_on_both_voices() {
    let x = bright_chord(48000., 12000);
    let reference = amp()
        .parameter("double", 1.)
        .parameter("inputBoost", 0.)
        .parameter("boostType", 0.)
        .parameter("boostLevel", 12.)
        .build()
        .process(&[&x]);
    assert!(rms(&reference[0]) > 0.01 && rms(&reference[1]) > 0.01);

    for kind in BoostType::ALL {
        for level in [0., 12., 24.] {
            let y = amp()
                .parameter("double", 1.)
                .parameter("inputBoost", 0.)
                .parameter("boostType", f64::from(kind.index()))
                .parameter("boostLevel", level)
                .build()
                .process(&[&x]);
            assert_eq!(y, reference, "kind={kind:?} level={level}");
        }
    }

    // Moving Type and Level mid-stream while off leaves both channels identical.
    let mut moving = amp()
        .parameter("double", 1.)
        .parameter("inputBoost", 0.)
        .build();
    let mut out: [Vec<f32>; 2] = [Vec::new(), Vec::new()];
    for (i, (kind, level)) in [(1., 24.), (4., 0.), (2., 18.5), (3., 24.)]
        .into_iter()
        .enumerate()
    {
        moving.set_parameter("boostType", kind);
        moving.set_parameter("boostLevel", level);
        let chunk = moving.process(&[&x[i * 3000..(i + 1) * 3000]]);
        out[0].extend(&chunk[0]);
        out[1].extend(&chunk[1]);
    }
    assert_eq!(out[0], reference[0]);
    assert_eq!(out[1], reference[1]);
}

#[test]
fn boost_changes_both_voices_before_the_valves() {
    let x = bright_chord(48000., 12000);
    for lead in [1., 0.] {
        let run = |on, kind: BoostType, level| {
            amp()
                .parameter("lead", lead)
                .parameter("double", 1.)
                .parameter("output", -12.)
                .parameter("inputBoost", on)
                .parameter("boostType", f64::from(kind.index()))
                .parameter("boostLevel", level)
                .build()
                .process(&[&x])
        };
        let off = run(0., BoostType::Neutral, 12.);
        let neutral_0 = run(1., BoostType::Neutral, 0.);
        let neutral_12 = run(1., BoostType::Neutral, 12.);
        for c in 0..2 {
            assert!(
                relative(&neutral_0[c][6000..], &neutral_12[c][6000..]) > 0.05,
                "lead {lead} ch {c}: Neutral 0 vs 12 dB"
            );
            assert!(
                relative(&off[c][6000..], &neutral_12[c][6000..]) > 0.05,
                "lead {lead} ch {c}: Off vs Neutral 12 dB"
            );
        }
        for kind in [
            BoostType::T808,
            BoostType::SuperOd,
            BoostType::AcBoost,
            BoostType::TrebleBoost,
        ] {
            let shaped = run(1., kind, 12.);
            for c in 0..2 {
                assert!(
                    relative(&neutral_12[c][6000..], &shaped[c][6000..]) > 0.03,
                    "lead {lead} ch {c}: Neutral vs {kind:?}"
                );
            }
        }
    }
}

#[test]
fn boost_does_not_open_the_gate_or_move_the_input_meter() {
    // 0.012 sits below -20 dB's lower knee (~0.0273), while +24 dB would push it to ~0.19.
    let quiet = sine(48000., 220., 0.012, 12000);
    for kind in BoostType::ALL {
        let mut boosted = amp()
            .sample_rate(48000.)
            .parameter("gate", -20.)
            .parameter("double", 1.)
            .parameter("inputBoost", 1.)
            .parameter("boostType", f64::from(kind.index()))
            .parameter("boostLevel", 24.)
            .build();
        let y = boosted.process(&[&quiet]);
        assert_eq!(peak(&y[0]), 0., "{kind:?} ch 0");
        assert_eq!(peak(&y[1]), 0., "{kind:?} ch 1");
        assert_eq!(boosted.stream("gateGain"), Some(0.), "{kind:?}");
    }

    // Above threshold: boost changes the amp output, never the input meter or gate detector.
    let loud = sine(48000., 220., 0.15, 12000);
    let mut dry = amp()
        .sample_rate(48000.)
        .parameter("gate", -40.)
        .parameter("double", 1.)
        .parameter("inputBoost", 0.)
        .build();
    let y_dry = dry.process(&[&loud]);
    let meter_dry = dry.stream("inputPeak").unwrap();
    let gate_dry = dry.stream("gateGain").unwrap();

    let mut hot_boost = amp()
        .sample_rate(48000.)
        .parameter("gate", -40.)
        .parameter("double", 1.)
        .parameter("inputBoost", 1.)
        .parameter("boostType", f64::from(BoostType::T808.index()))
        .parameter("boostLevel", 24.)
        .build();
    let y_hot = hot_boost.process(&[&loud]);
    assert!(rms(&y_hot[0][6000..]) > 0.01 && rms(&y_hot[1][6000..]) > 0.01);
    assert!(relative(&y_dry[0][6000..], &y_hot[0][6000..]) > 0.05);
    assert_eq!(hot_boost.stream("inputPeak").unwrap(), meter_dry);
    assert_eq!(hot_boost.stream("gateGain").unwrap(), gate_dry);
}

#[test]
fn neutral_gain_matches_more_input_with_gate_off() {
    let x = bright_chord(48000., 12000);
    for lead in [0., 1.] {
        let mut via_boost = amp()
            .sample_rate(48000.)
            .parameter("lead", lead)
            .parameter("gate", -90.)
            .parameter("double", 1.)
            .parameter("input", 0.)
            .parameter("inputBoost", 1.)
            .parameter("boostType", f64::from(BoostType::Neutral.index()))
            .parameter("boostLevel", 12.)
            .build();
        let y_boost = via_boost.process(&[&x]);

        let mut via_input = amp()
            .sample_rate(48000.)
            .parameter("lead", lead)
            .parameter("gate", -90.)
            .parameter("double", 1.)
            .parameter("input", 12.)
            .parameter("inputBoost", 0.)
            .build();
        let y_input = via_input.process(&[&x]);

        for c in 0..2 {
            assert!(rms(&y_input[c][6000..]) > 0.01, "lead {lead} ch {c}");
            let err = relative(&y_boost[c][6000..], &y_input[c][6000..]);
            assert!(err < 1e-3, "lead {lead} ch {c}: relative error {err}");
        }
        let meter_diff =
            via_input.stream("inputPeak").unwrap() - via_boost.stream("inputPeak").unwrap();
        assert!(
            (meter_diff - 12.).abs() < 0.1,
            "lead {lead} meter diff {meter_diff}"
        );
    }
}

#[test]
fn boost_switch_level_and_type_moves_are_smooth() {
    let rate = 48000.;
    let x = bright_chord(rate, 24000);
    let switch_at = 4800;

    // Both switch directions and level endpoints.
    for (id, from, to) in [
        ("inputBoost", 0., 1.),
        ("inputBoost", 1., 0.),
        ("boostLevel", 0., 24.),
        ("boostLevel", 24., 0.),
    ] {
        let make = |value| {
            amp()
                .sample_rate(f64::from(rate))
                .parameter("inputBoost", 1.)
                .parameter("boostType", f64::from(BoostType::T808.index()))
                .parameter("boostLevel", 12.)
                .parameter(id, value)
                .build()
        };
        let orig = make(from).process(&[&x]);
        let targ = make(to).process(&[&x]);
        let mut changing = make(from);
        let head = changing.process(&[&x[..switch_at]]);
        changing.set_parameter(id, to);
        let tail = changing.process(&[&x[switch_at..]]);
        assert!(
            tail.iter()
                .flatten()
                .all(|s| s.is_finite() && s.abs() <= 1.)
        );
        let own = step(&orig[0]).max(step(&targ[0]));
        let mut joined = head[0][switch_at - 8..].to_vec();
        joined.extend(&tail[0][..480]);
        assert!(
            step(&joined) < 1.5 * own,
            "{id} {from}->{to}: jump {} vs own {own}",
            step(&joined)
        );
        let check_from = 12000;
        let err = relative(&tail[0][check_from..], &targ[0][switch_at + check_from..]);
        assert!(err < 0.02, "{id} {from}->{to}: settled err {err}");
    }

    // Every ordered pair of distinct boost types.
    let steady: Vec<Vec<Vec<f32>>> = BoostType::ALL
        .iter()
        .map(|kind| {
            amp()
                .sample_rate(f64::from(rate))
                .parameter("inputBoost", 1.)
                .parameter("boostType", f64::from(kind.index()))
                .parameter("boostLevel", 12.)
                .build()
                .process(&[&x])
        })
        .collect();

    for from in BoostType::ALL {
        for to in BoostType::ALL {
            if from == to {
                continue;
            }
            let mut changing = amp()
                .sample_rate(f64::from(rate))
                .parameter("inputBoost", 1.)
                .parameter("boostType", f64::from(from.index()))
                .parameter("boostLevel", 12.)
                .build();
            let head = changing.process(&[&x[..switch_at]]);
            changing.set_parameter("boostType", f64::from(to.index()));
            let tail = changing.process(&[&x[switch_at..]]);
            assert!(
                tail.iter()
                    .flatten()
                    .all(|s| s.is_finite() && s.abs() <= 1.)
            );
            let own =
                step(&steady[from.index() as usize][0]).max(step(&steady[to.index() as usize][0]));
            let mut joined = head[0][switch_at - 8..].to_vec();
            joined.extend(&tail[0][..480]);
            assert!(
                step(&joined) < 1.5 * own,
                "{from:?}->{to:?}: jump {} vs own {own}",
                step(&joined)
            );
            let check_from = 12000;
            let err = relative(
                &tail[0][check_from..],
                &steady[to.index() as usize][0][switch_at + check_from..],
            );
            assert!(err < 0.02, "{from:?}->{to:?}: settled err {err}");
        }
    }

    // Rapid retargeting before prior fades finish converges cleanly to the final type.
    let mut rapid = amp()
        .sample_rate(f64::from(rate))
        .parameter("inputBoost", 1.)
        .parameter("boostType", 0.)
        .parameter("boostLevel", 12.)
        .build();
    let mut pos = 0;
    let mut rendered = Vec::new();
    for (kind, frames) in [(0., 4800), (1., 32), (2., 24), (4., 48), (3., 19096)] {
        rapid.set_parameter("boostType", kind);
        let chunk = rapid.process(&[&x[pos..pos + frames]]);
        assert!(
            chunk
                .iter()
                .flatten()
                .all(|s| s.is_finite() && s.abs() <= 1.)
        );
        rendered.extend(&chunk[0]);
        pos += frames;
    }
    let own = steady.iter().map(|s| step(&s[0])).fold(0f32, f32::max);
    assert!(
        step(&rendered[4792..5400]) < 1.5 * own,
        "rapid retarget jump {} vs own {own}",
        step(&rendered[4792..5400])
    );
    let err = relative(
        &rendered[18000..],
        &steady[BoostType::AcBoost.index() as usize][0][18000..],
    );
    assert!(err < 0.02, "rapid retarget settled err {err}");
}

#[test]
fn reset_during_a_boost_move_starts_at_the_target() {
    let x = bright_chord(48000., 12000);
    for (id, from, to) in [
        ("boostType", 0., 1.),
        ("boostLevel", 0., 24.),
        ("inputBoost", 0., 1.),
        ("inputBoost", 1., 0.),
    ] {
        let build = |value| {
            amp()
                .parameter("double", 1.)
                .parameter("inputBoost", 1.)
                .parameter(id, value)
                .build()
        };

        let mut changing = build(from);
        changing.process(&[&x[..4000]]);
        changing.set_parameter(id, to);
        // 64 frames is ~1.33 ms into the 6 ms smoother.
        let mid_fade = changing.process(&[&x[4000..4064]]);
        assert_eq!(changing.reset(), soundor::testing::Status::Ok);

        let expected = build(to).process(&[&x]);
        assert!(rms(&expected[0]) > 0.);
        assert!(rms(&expected[1]) > 0.);
        assert_eq!(changing.process(&[&x]), expected, "{id} {from}->{to}");

        // Live change without reset slides gradually: first sample stays close to `from`,
        // then diverges over the 64-frame window.
        let from_steady = build(from).process(&[&x[..4064]]);
        let mut live = build(from);
        live.process(&[&x[..4000]]);
        live.set_parameter(id, to);
        let still_sliding = live.process(&[&x[4000..4064]]);
        assert_eq!(still_sliding, mid_fade);
        assert!(
            (still_sliding[0][0] - from_steady[0][4000]).abs() < 0.01,
            "{id} {from}->{to}: first sample jumped"
        );
        assert!(
            relative(&still_sliding[0], &from_steady[0][4000..4064]) > 0.005,
            "{id} {from}->{to}: live move did not progress"
        );
    }
}

#[test]
fn reset_initializes_the_whole_panel_from_the_next_audio_block() {
    let x = bright_chord(48000., 12000);
    let expected = amp()
        .parameter("output", -6.)
        .parameter("volume", 7.5)
        .parameter("treble", 7.)
        .parameter("eq", 0.)
        .parameter("eq750", 4.)
        .parameter("double", 1.)
        .parameter("spread", 15.)
        .parameter("gate", -40.)
        .parameter("oversampling", 2.)
        .parameter("inputBoost", 1.)
        .parameter("boostType", f64::from(BoostType::SuperOd.index()))
        .parameter("boostLevel", 14.5)
        .build()
        .process(&[&x]);
    assert!(rms(&expected[0]) > 0.01 && rms(&expected[1]) > 0.01);

    // Run both without and with a second reset after the empty block so an empty block
    // that wrongly consumes the restart cannot be masked by a later reset.
    for second_reset in [false, true] {
        let mut p = amp()
            .parameter("output", 0.)
            .parameter("volume", 3.)
            .parameter("treble", 3.)
            .parameter("eq", 0.)
            .parameter("eq750", -8.)
            .parameter("double", 0.)
            .parameter("spread", 3.)
            .parameter("gate", -20.)
            .parameter("oversampling", 0.)
            .build();
        p.process(&[&x[..4000]]);
        p.set_parameter("output", -12.);
        p.set_parameter("volume", 8.);
        p.set_parameter("treble", 9.);
        p.set_parameter("eq750", 8.);
        p.set_parameter("double", 1.);
        p.set_parameter("spread", 18.);
        p.set_parameter("gate", -90.);
        p.set_parameter("oversampling", 2.);
        p.process(&[&x[4000..4064]]);

        assert_eq!(p.reset(), soundor::testing::Status::Ok);
        // Intermediate values during an empty block must not consume the pending restart.
        p.set_parameter("output", -24.);
        p.set_parameter("spread", 10.);
        p.set_parameter("oversampling", 1.);
        p.process(&[Vec::<f32>::new()]);

        if second_reset {
            assert_eq!(p.reset(), soundor::testing::Status::Ok);
        }
        p.set_parameter("output", -6.);
        p.set_parameter("volume", 7.5);
        p.set_parameter("treble", 7.);
        p.set_parameter("eq750", 4.);
        p.set_parameter("double", 1.);
        p.set_parameter("spread", 15.);
        p.set_parameter("gate", -40.);
        p.set_parameter("oversampling", 2.);
        p.set_parameter("inputBoost", 1.);
        p.set_parameter("boostType", f64::from(BoostType::SuperOd.index()));
        p.set_parameter("boostLevel", 14.5);

        assert_eq!(p.process(&[&x]), expected, "second_reset={second_reset}");
    }
}

#[test]
fn boost_reset_rate_changes_and_block_splits_are_deterministic() {
    for kind in BoostType::ALL {
        let rate = 48000.;
        let x = bright_chord(rate as f32, 4800);
        let mut baseline = Vec::new();
        for size in [4096, 127, 1] {
            let mut p = amp()
                .sample_rate(rate)
                .block_size(size)
                .parameter("double", 1.)
                .parameter("inputBoost", 1.)
                .parameter("boostType", f64::from(kind.index()))
                .parameter("boostLevel", 15.)
                .build();
            p.process(&[Vec::<f32>::new()]);
            let y = p.process(&[&x]);
            if baseline.is_empty() {
                baseline = y.clone();
            }
            assert_eq!(y, baseline, "{kind:?} size {size}");
            assert_eq!(p.reset(), soundor::testing::Status::Ok);
            assert_eq!(p.reset(), soundor::testing::Status::Ok);
            assert_eq!(p.process(&[&x]), baseline, "{kind:?} reset size {size}");
        }

        let mut p = amp()
            .sample_rate(44100.)
            .parameter("double", 1.)
            .parameter("inputBoost", 1.)
            .parameter("boostType", f64::from(kind.index()))
            .parameter("boostLevel", 15.)
            .build();
        p.process(&[&bright_chord(44100., 4096)]);
        for next_rate in [96000., 48000.] {
            let y_x = bright_chord(next_rate as f32, 4096);
            p.prepare(next_rate, 512);
            let fresh = amp()
                .sample_rate(next_rate)
                .parameter("double", 1.)
                .parameter("inputBoost", 1.)
                .parameter("boostType", f64::from(kind.index()))
                .parameter("boostLevel", 15.)
                .build()
                .process(&[&y_x]);
            assert_eq!(p.process(&[&y_x]), fresh, "{kind:?} reprepare {next_rate}");
        }
    }
}

#[test]
fn boost_and_bypass_preserve_the_original_stereo_di() {
    let left = bright_chord(48000., 6000);
    let right = sine(48000., 440., 0.12, 6000);
    for kind in BoostType::ALL {
        let mut p = amp()
            .named_layout("stereo")
            .parameter("bypass", 1.)
            .parameter("double", 1.)
            .parameter("inputBoost", 1.)
            .parameter("boostType", f64::from(kind.index()))
            .parameter("boostLevel", 24.)
            .build();
        assert_eq!(
            p.process(&[&left, &right]),
            [left.clone(), right.clone()],
            "{kind:?}"
        );
    }
}

#[test]
fn boosted_all_layouts_oversampling_and_extreme_bounds() {
    // Silence, reset and block-size invariance across every boost type and oversampling factor.
    let x = chord(48000., 4800);
    for kind in BoostType::ALL {
        for os in [0., 1., 2.] {
            let mut baseline = Vec::new();
            for size in [4096, 127, 1] {
                let mut p = amp()
                    .sample_rate(48000.)
                    .block_size(size)
                    .parameter("double", 1.)
                    .parameter("oversampling", os)
                    .parameter("inputBoost", 1.)
                    .parameter("boostType", f64::from(kind.index()))
                    .parameter("boostLevel", 15.)
                    .build();
                assert!(
                    p.process(&[vec![0.; 512]])
                        .iter()
                        .flatten()
                        .all(|&s| s == 0.)
                );
                p.reset();
                let y = p.process(&[&x]);
                if baseline.is_empty() {
                    baseline = y.clone();
                }
                assert_eq!(y, baseline, "{kind:?} os {os} size {size}");
            }
        }
    }

    // Live oversampling change with a running shaped boost is smooth and settles.
    let long = chord(48000., 19200);
    let i = long.len() / 4;
    let create = |os| {
        amp()
            .sample_rate(48000.)
            .parameter("double", 1.)
            .parameter("oversampling", os)
            .parameter("inputBoost", 1.)
            .parameter("boostType", f64::from(BoostType::T808.index()))
            .parameter("boostLevel", 12.)
            .build()
    };
    let steady = [0., 1., 2.].map(|os| create(os).process(&[&long]));
    for (from, to) in [(0, 1), (1, 2), (2, 0)] {
        let mut p = create(from as f64);
        let head = p.process(&[&long[..i]]);
        p.set_parameter("oversampling", to as f64);
        let y = p.process(&[&long[i..]]);
        assert!(y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.));
        for c in 0..2 {
            let own = step(&steady[from][c]).max(step(&steady[to][c]));
            let mut joined = head[c][i - 8..].to_vec();
            joined.extend(&y[c][..1440]);
            assert!(step(&joined) < 1.5 * own, "boosted os {from}->{to} ch {c}");
            let err = relative(&y[c][4800..5760], &steady[to][c][i + 4800..i + 5760]);
            assert!(err < 0.01, "boosted os {from}->{to} ch {c}: err {err}");
        }
    }

    // Bad samples, extreme +24 dB boost and moving back to minimum at every rate, cab and voice.
    for rate in RATES {
        for kind in BoostType::ALL {
            for cab in [0., 1.] {
                for lead in [1., 0.] {
                    let mut p = amp()
                        .sample_rate(rate)
                        .parameters(hot)
                        .parameter("cab", cab)
                        .parameter("lead", lead)
                        .parameter("gate", -90.)
                        .parameter("inputBoost", 1.)
                        .parameter("boostType", f64::from(kind.index()))
                        .parameter("boostLevel", 24.)
                        .build();
                    assert_eq!(p.process(&[vec![0.; 128]]), vec![vec![0.; 128]; 2]);
                    let mut bad = square(rate as f32, 6000);
                    bad[..4].copy_from_slice(&[
                        f32::NAN,
                        f32::INFINITY,
                        f32::NEG_INFINITY,
                        f32::MAX,
                    ]);
                    bad[3000] = f32::MIN;
                    bad[3001] = f32::NAN;
                    let y = p.process(&[bad]);
                    assert!(
                        y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.),
                        "{rate} {kind:?} cab {cab} lead {lead}"
                    );
                    assert!(
                        rms(&y[0]) > 0.01 && rms(&y[1]) > 0.01,
                        "{rate} {kind:?} cab {cab} lead {lead}"
                    );
                    p.set_parameter("boostType", 0.);
                    p.set_parameter("boostLevel", 0.);
                    p.set_parameter("inputBoost", 0.);
                    let y = p.process(&[chord(rate as f32, 4096)]);
                    assert!(
                        y.iter().flatten().all(|s| s.is_finite()),
                        "{rate} {kind:?} cab {cab} lead {lead}"
                    );
                }
            }
        }
    }
}

#[test]
fn tail_dies_away_with_boost_at_maximum_settings() {
    const TAIL_SECONDS: f64 = 0.7;
    const TAIL_RMS: f32 = 1e-4;
    let mut loud = Vec::new();
    for kind in BoostType::ALL {
        for rate in RATES {
            for cab in [0., 1.] {
                let mut p = amp()
                    .sample_rate(rate)
                    .parameters(hot)
                    .parameter("cab", cab)
                    .parameter("gate", -90.)
                    .parameter("inputBoost", 1.)
                    .parameter("boostType", f64::from(kind.index()))
                    .parameter("boostLevel", 24.)
                    .build();
                p.process(&[square(rate as f32, 12000)]);
                let tail = p.process(&[vec![0.; (rate * TAIL_SECONDS) as usize]]);
                for (c, channel) in tail.iter().enumerate() {
                    let level = rms(&channel[channel.len() - 256..]);
                    if level >= TAIL_RMS {
                        loud.push(format!(
                            "{kind:?} {rate} Hz, cab {cab}, ch {c}: RMS {level:.3e} after {TAIL_SECONDS} s"
                        ));
                    }
                }
            }
        }
    }
    assert!(loud.is_empty(), "{}", loud.join("\n"));
}

fn check_boosted_loud_burst_settles(kind: BoostType) {
    const SETTLE_SECONDS: f64 = 4.;
    let mut residue = Vec::new();
    for rate in RATES {
        for cab in [0., 1.] {
            let mut p = amp()
                .sample_rate(rate)
                .parameters(hot)
                .parameter("cab", cab)
                .parameter("gate", -90.)
                .parameter("inputBoost", 1.)
                .parameter("boostType", f64::from(kind.index()))
                .parameter("boostLevel", 24.)
                .build();
            p.process(&[square(rate as f32, 12000)]);
            let n = (rate * (SETTLE_SECONDS + 0.25)) as usize;
            let tail = p.process(&[vec![0.; n]]);
            for (c, channel) in tail.iter().enumerate() {
                let last = channel.iter().rposition(|&s| s != 0.).unwrap_or(0);
                if last as f64 >= rate * SETTLE_SECONDS {
                    let end = &channel[n - (rate * 0.1) as usize..];
                    residue.push(format!(
                        "{kind:?} {rate} Hz, cab {cab}, ch {c}: non-zero at {:.3} s, \
                         peak of the last 0.1 s {:.3e}",
                        last as f64 / rate,
                        peak(end)
                    ));
                }
            }
        }
    }
    assert!(residue.is_empty(), "{}", residue.join("\n"));
}

#[test]
fn loud_burst_with_neutral_boost_settles_to_exact_zeros() {
    check_boosted_loud_burst_settles(BoostType::Neutral);
}
#[test]
fn loud_burst_with_t808_boost_settles_to_exact_zeros() {
    check_boosted_loud_burst_settles(BoostType::T808);
}
#[test]
fn loud_burst_with_super_od_boost_settles_to_exact_zeros() {
    check_boosted_loud_burst_settles(BoostType::SuperOd);
}
#[test]
fn loud_burst_with_ac_boost_settles_to_exact_zeros() {
    check_boosted_loud_burst_settles(BoostType::AcBoost);
}
#[test]
fn loud_burst_with_treble_boost_settles_to_exact_zeros() {
    check_boosted_loud_burst_settles(BoostType::TrebleBoost);
}

#[test]
fn input_eq_range_contract_enforces_q_max_four() {
    let mut p = Parameters::default();
    assert!(soundor::testing::set_parameter(&mut p, "inEqQ", 4.0).is_ok());
    assert_eq!(p.in_eq_q, 4.0);
    assert!(soundor::testing::set_parameter(&mut p, "inEqQ", 4.001).is_err());
    assert!(soundor::testing::set_parameter(&mut p, "inEqQ", 0.1).is_ok());
    assert!(soundor::testing::set_parameter(&mut p, "inEqQ", 0.099).is_err());
}

#[test]
fn off_input_eq_ignores_every_stored_setting() {
    let x = bright_chord(48000., 8000);
    let baseline = amp()
        .parameter("double", 1.)
        .parameter("inputBoost", 1.)
        .parameter("boostType", 1.)
        .parameter("boostLevel", 12.)
        .build()
        .process(&[&x]);

    let mut p = amp()
        .parameter("double", 1.)
        .parameter("inputBoost", 1.)
        .parameter("boostType", 1.)
        .parameter("boostLevel", 12.)
        .parameter("inEq", 0.)
        .parameter("inEqType", 2.)
        .parameter("inEqFreq", 400.)
        .parameter("inEqQ", 4.)
        .parameter("inEqGain", 12.)
        .parameter("inLowCut", 800.)
        .parameter("inHighCut", 1200.)
        .parameter("definition", -10.)
        .build();
    let y1 = p.process(&[&x[..4000]]);
    // Further live edits while resting cannot alter a single sample.
    p.set_parameter("inEqType", 1.);
    p.set_parameter("inEqFreq", 6000.);
    p.set_parameter("inEqQ", 0.1);
    p.set_parameter("inEqGain", -12.);
    p.set_parameter("inLowCut", 20.);
    p.set_parameter("inHighCut", 20_000.);
    p.set_parameter("definition", 10.);
    let y2 = p.process(&[&x[4000..]]);
    for ch in 0..2 {
        let mut combined = y1[ch].clone();
        combined.extend(&y2[ch]);
        assert_eq!(combined, baseline[ch], "off EQ changed ch {ch}");
    }
}

#[test]
fn neutral_input_eq_does_not_change_a_sample() {
    for rate in RATES {
        let x = bright_chord(rate as f32, 4096);
        for os in [0., 1., 2.] {
            for double in [0., 1.] {
                let off = amp()
                    .sample_rate(rate)
                    .parameter("oversampling", os)
                    .parameter("double", double)
                    .parameter("inEq", 0.)
                    .build()
                    .process(&[&x]);
                for kind in InEqType::ALL {
                    let on = amp()
                        .sample_rate(rate)
                        .parameter("oversampling", os)
                        .parameter("double", double)
                        .parameter("inEq", 1.)
                        .parameter("inEqType", f64::from(kind.index()))
                        .parameter("inEqFreq", 640.)
                        .parameter("inEqQ", 3.5)
                        .parameter("inEqGain", 0.)
                        .parameter("inLowCut", 20.)
                        .parameter("inHighCut", 20_000.)
                        .parameter("definition", 0.)
                        .build()
                        .process(&[&x]);
                    assert_eq!(on, off, "rate {rate} os {os} double {double} kind {kind:?}");
                }
            }
        }
    }
}

#[test]
fn switching_input_eq_type_is_smooth_and_settles() {
    let rate = 48000.;
    let x = bright_chord(rate as f32, 24000);
    let split = 4800;
    for gain in [9., -9.] {
        let create = |kind: f64, g: f64| {
            amp()
                .sample_rate(rate)
                .parameter("double", 1.)
                .parameter("output", -12.)
                .parameter("inEq", 1.)
                .parameter("inEqType", kind)
                .parameter("inEqFreq", 600.)
                .parameter("inEqQ", 1.5)
                .parameter("inEqGain", g)
                .build()
        };
        let steady = [0., 1., 2.].map(|k| create(k, gain).process(&[&x]));
        let neutral = create(0., 0.).process(&[&x]);
        for (from, to) in [(0, 1), (0, 2), (1, 0), (1, 2), (2, 0), (2, 1)] {
            let mut p = create(from as f64, gain);
            let head = p.process(&[&x[..split]]);
            p.set_parameter("inEqType", to as f64);
            let tail = p.process(&[&x[split..]]);
            assert!(
                tail.iter()
                    .flatten()
                    .all(|s| s.is_finite() && s.abs() <= 1.)
            );
            for ch in 0..2 {
                assert!(
                    relative(&steady[from][ch][split..], &steady[to][ch][split..]) > 0.02,
                    "gain {gain} {from}->{to} ch {ch}: steady shapes too similar"
                );
                let ref_step = step(&steady[from][ch])
                    .max(step(&steady[to][ch]))
                    .max(step(&neutral[ch]));
                let mut joined = head[ch][split - 8..].to_vec();
                joined.extend(&tail[ch][..9600]);
                assert!(
                    step(&joined) < 1.5 * ref_step,
                    "gain {gain} {from}->{to} ch {ch}: step {} vs ref {}",
                    step(&joined),
                    ref_step
                );
                let end = tail[ch].len() - 4096;
                let err = relative(&tail[ch][end..], &steady[to][ch][split + end..]);
                assert!(err < 0.01, "gain {gain} {from}->{to} ch {ch}: err {err}");
            }
        }
    }
}

#[test]
fn input_eq_precedes_the_valves_and_leaves_input_detection_alone() {
    let x = sum(
        &sine(48000., 120., 0.015, 8000),
        &sine(48000., 2500., 0.01, 8000),
    );
    let run = |eq_on: f64, low_cut: f64, gain: f64, def: f64| {
        let mut p = amp()
            .parameter("gate", -40.)
            .parameter("eq", 1.) // graphic EQ Out
            .parameter("output", -12.)
            .parameter("inEq", eq_on)
            .parameter("inEqFreq", 600.)
            .parameter("inEqGain", gain)
            .parameter("inLowCut", low_cut)
            .parameter("definition", def)
            .build();
        let y = p.process(&[&x]);
        (
            y,
            p.stream("inputPeak").unwrap(),
            p.stream("gateGain").unwrap(),
        )
    };
    let (dry, peak_dry, gate_dry) = run(0., 20., 0., 0.);
    let (shaped_out, peak_eq, gate_eq) = run(1., 400., 12., 8.);
    assert_eq!(peak_eq, peak_dry, "input EQ must not alter inputPeak");
    assert_eq!(gate_eq, gate_dry, "input EQ must not alter gateGain");
    assert!(
        relative(&dry[0][4000..], &shaped_out[0][4000..]) > 0.1,
        "input EQ must shape output even with graphic EQ Out"
    );
}

#[test]
fn input_eq_restart_uses_the_first_nonempty_blocks_settings() {
    let rate = 48000.;
    let x = bright_chord(rate as f32, 4096);

    let mut p = amp()
        .sample_rate(rate)
        .parameter("double", 1.)
        .parameter("inEq", 1.)
        .parameter("inEqType", 0.)
        .parameter("inEqFreq", 800.)
        .parameter("inEqQ", 2.0)
        .parameter("inEqGain", 9.)
        .parameter("inLowCut", 200.)
        .parameter("inHighCut", 6000.)
        .parameter("definition", 4.)
        .build();
    p.process(&[&x[..1024]]);
    p.set_parameter("inEq", 0.);
    p.set_parameter("inEqType", 1.);
    p.process(&[&x[1024..1088]]); // mid-fade
    p.reset();
    p.set_parameter("inEq", 1.);
    p.set_parameter("inEqType", 2.);
    p.set_parameter("inEqFreq", 2400.);
    p.set_parameter("inEqQ", 1.2);
    p.set_parameter("inEqGain", -6.);
    p.set_parameter("inLowCut", 320.);
    p.set_parameter("inHighCut", 9000.);
    p.set_parameter("definition", -5.);
    p.set_parameter("oversampling", 2.);
    p.set_parameter("double", 1.);
    p.set_parameter("spread", 14.);
    // Empty blocks and repeated resets must not consume the pending restart.
    p.process(&[Vec::<f32>::new()]);
    p.reset();
    p.process(&[Vec::<f32>::new()]);
    let restarted = p.process(&[&x]);

    let fresh = amp()
        .sample_rate(rate)
        .parameter("inEq", 1.)
        .parameter("inEqType", 2.)
        .parameter("inEqFreq", 2400.)
        .parameter("inEqQ", 1.2)
        .parameter("inEqGain", -6.)
        .parameter("inLowCut", 320.)
        .parameter("inHighCut", 9000.)
        .parameter("definition", -5.)
        .parameter("oversampling", 2.)
        .parameter("double", 1.)
        .parameter("spread", 14.)
        .build()
        .process(&[&x]);
    assert_eq!(restarted, fresh, "changed shape restart differed");

    // Active EQ -> reset -> On->Off restart starts immediately dry.
    p.reset();
    p.set_parameter("inEq", 0.);
    p.process(&[Vec::<f32>::new()]);
    let restarted_off = p.process(&[&x]);
    let fresh_off = amp()
        .sample_rate(rate)
        .parameter("inEq", 0.)
        .parameter("inEqType", 2.)
        .parameter("inEqFreq", 2400.)
        .parameter("inEqQ", 1.2)
        .parameter("inEqGain", -6.)
        .parameter("inLowCut", 320.)
        .parameter("inHighCut", 9000.)
        .parameter("definition", -5.)
        .parameter("oversampling", 2.)
        .parameter("double", 1.)
        .parameter("spread", 14.)
        .build()
        .process(&[&x]);
    assert_eq!(restarted_off, fresh_off, "On->Off restart differed");

    // Off EQ -> reset -> Off->On restart starts immediately wet (no fade-in).
    p.reset();
    p.set_parameter("inEq", 1.);
    p.set_parameter("inEqType", 1.);
    p.set_parameter("inEqGain", 8.);
    let restarted_on = p.process(&[&x]);
    let fresh_on = amp()
        .sample_rate(rate)
        .parameter("inEq", 1.)
        .parameter("inEqType", 1.)
        .parameter("inEqFreq", 2400.)
        .parameter("inEqQ", 1.2)
        .parameter("inEqGain", 8.)
        .parameter("inLowCut", 320.)
        .parameter("inHighCut", 9000.)
        .parameter("definition", -5.)
        .parameter("oversampling", 2.)
        .parameter("double", 1.)
        .parameter("spread", 14.)
        .build()
        .process(&[&x]);
    assert_eq!(restarted_on, fresh_on, "Off->On restart differed");
}

#[test]
fn input_eq_all_layouts_oversampling_double_and_extreme_bounds() {
    // All layouts (guitar, stereo, mono) with non-neutral active EQ: block-size invariance,
    // stereo equivalence, mono fold, silence and reset.
    for rate in [44100., 48000., 96000.] {
        let x = chord(rate as f32, 4800);
        let build = |size, layout| {
            amp()
                .block_size(size)
                .sample_rate(rate)
                .named_layout(layout)
                .parameter("double", 1.)
                .parameter("output", -12.)
                .parameter("inEq", 1.)
                .parameter("inEqType", 0.)
                .parameter("inEqFreq", 800.)
                .parameter("inEqQ", 1.8)
                .parameter("inEqGain", 6.)
                .parameter("inLowCut", 220.)
                .parameter("inHighCut", 7500.)
                .parameter("definition", 4.)
        };
        let mut baseline = Vec::new();
        for size in [4096, 127, 1] {
            let mut p = build(size, "guitar").build();
            let y = p.process(&[&x]);
            if baseline.is_empty() {
                baseline = y.clone();
            }
            assert_eq!(baseline, y, "guitar {rate} {size}");
            assert!(rms(&y[1]) > 0.02, "guitar {rate} {size}");
            assert!(y[0].iter().zip(&y[1]).any(|(a, b)| (a - b).abs() > 0.05));
            assert!(peak(&y[0]) + peak(&y[1]) < 0.8 * 2f32.sqrt());
            p.reset();
            assert_eq!(p.process(&[&x]), y);
            p.reset();
            assert!(
                p.process(&[vec![0.; 1024]])
                    .iter()
                    .flatten()
                    .all(|&s| s == 0.)
            );

            let mut stereo = build(size, "stereo").build();
            assert_eq!(stereo.process(&[&x, &x]), y, "stereo {rate} {size}");
            stereo.reset();
            let silence = stereo.process(&[vec![0.; 1024], vec![0.; 1024]]);
            assert!(silence.iter().flatten().all(|&s| s == 0.));

            let mut mono = build(size, "mono").parameter("double", 0.).build();
            assert_eq!(mono.process(&[&x])[0], y[0], "mono off {rate} {size}");
            mono.set_parameter("double", 1.);
            mono.prepare(rate, size);
            let fold = mono.process(&[&x]);
            for (i, sample) in fold[0].iter().enumerate() {
                let expected = (y[0][i] + y[1][i]) * FRAC_1_SQRT_2;
                assert!(
                    (expected - sample).abs() < 1e-5,
                    "mono fold {rate} {size} {i}"
                );
            }
            mono.reset();
            assert!(mono.process(&[vec![0.; 1024]])[0].iter().all(|&s| s == 0.));
        }
    }

    let x = chord(48000., 4800);
    // Block-size invariance, silence and reset across all shapes and oversampling factors.
    for kind in InEqType::ALL {
        for os in [0., 1., 2.] {
            let mut baseline = Vec::new();
            for size in [4096, 127, 1] {
                let mut p = amp()
                    .sample_rate(48000.)
                    .block_size(size)
                    .parameter("double", 1.)
                    .parameter("oversampling", os)
                    .parameter("inEq", 1.)
                    .parameter("inEqType", f64::from(kind.index()))
                    .parameter("inEqFreq", 800.)
                    .parameter("inEqQ", 1.8)
                    .parameter("inEqGain", 6.)
                    .parameter("inLowCut", 220.)
                    .parameter("inHighCut", 7500.)
                    .parameter("definition", 4.)
                    .build();
                assert!(
                    p.process(&[vec![0.; 512]])
                        .iter()
                        .flatten()
                        .all(|&s| s == 0.)
                );
                p.reset();
                let y = p.process(&[&x]);
                if baseline.is_empty() {
                    baseline = y.clone();
                }
                assert_eq!(y, baseline, "{kind:?} os {os} size {size}");
            }
        }
    }

    // Live oversampling change while EQ is active is smooth and settles.
    let long = chord(48000., 19200);
    let i = long.len() / 4;
    let create = |os| {
        amp()
            .sample_rate(48000.)
            .parameter("double", 1.)
            .parameter("oversampling", os)
            .parameter("inEq", 1.)
            .parameter("inEqType", 1.)
            .parameter("inEqFreq", 600.)
            .parameter("inEqQ", 1.4)
            .parameter("inEqGain", 6.)
            .parameter("inLowCut", 180.)
            .parameter("inHighCut", 8000.)
            .parameter("definition", 3.)
            .build()
    };
    let steady = [0., 1., 2.].map(|os| create(os).process(&[&long]));
    for (from, to) in [(0, 1), (1, 2), (2, 0)] {
        let mut p = create(from as f64);
        let head = p.process(&[&long[..i]]);
        p.set_parameter("oversampling", to as f64);
        let y = p.process(&[&long[i..]]);
        assert!(y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.));
        for c in 0..2 {
            let own = step(&steady[from][c]).max(step(&steady[to][c]));
            let mut joined = head[c][i - 8..].to_vec();
            joined.extend(&y[c][..1440]);
            assert!(step(&joined) < 1.5 * own, "eq os {from}->{to} ch {c}");
            let err = relative(&y[c][4800..5760], &steady[to][c][i + 4800..i + 5760]);
            assert!(err < 0.01, "eq os {from}->{to} ch {c}: err {err}");
        }
    }

    // Double rests, shape changes while voice two rests, global disable while voice two rests, then wake.
    let shape_swap_frames = |rate: f64, gain_db: f64| -> usize {
        const SMOOTH_SECONDS: f64 = 0.006;
        const SNAP: f64 = 1e-5;
        const REFRESH: usize = 16;
        let a = f64::from(1_f32 - (-1_f32 / (rate as f32 * SMOOTH_SECONDS as f32)).exp());
        let decay = (1. - a).ln();
        let fade_out = ((SNAP / gain_db.abs().max(1.)).ln() / decay).ceil() as usize + 1;
        let fade_in = (SNAP.ln() / decay).ceil() as usize + 1;
        // Both legs plus margin for the neutral-refresh swap and final settled refresh.
        fade_out + fade_in + 4 * REFRESH
    };
    let mut p = amp()
        .sample_rate(48000.)
        .parameter("double", 1.)
        .parameter("inEq", 1.)
        .parameter("inEqType", 0.)
        .parameter("inEqFreq", 800.)
        .parameter("inEqGain", 9.)
        .build();
    p.process(&[&x]);
    p.set_parameter("double", 0.);
    p.process(&[&x]); // voice 2 rests
    p.set_parameter("inEqType", 2.);
    let swap_n = shape_swap_frames(48000., 9.);
    p.process(&[&chord(48000., swap_n)]); // full shape transition while voice 2 rests
    p.set_parameter("inEq", 0.);
    p.process(&[&x]); // global disable while voice 2 rests
    p.set_parameter("inEq", 1.);
    p.set_parameter("double", 1.);
    let woken = p.process(&[&bright_chord(48000., 9600)]);
    assert!(
        woken
            .iter()
            .flatten()
            .all(|s| s.is_finite() && s.abs() <= 1.)
    );
    assert!(rms(&woken[0][4800..]) > 0.01 && rms(&woken[1][4800..]) > 0.01);

    // Extreme shelves, both tilt signs, active boost, bad samples at every rate, cab and channel mode.
    for rate in RATES {
        for &(kind, gain, def) in &[(1., 12., 10.), (2., -12., -10.)] {
            for cab in [0., 1.] {
                let mut p = amp()
                    .sample_rate(rate)
                    .parameters(hot)
                    .parameter("cab", cab)
                    .parameter("gate", -90.)
                    .parameter("inputBoost", 1.)
                    .parameter("boostType", 1.)
                    .parameter("boostLevel", 24.)
                    .parameter("inEq", 1.)
                    .parameter("inEqType", kind)
                    .parameter("inEqFreq", 1200.)
                    .parameter("inEqQ", 4.)
                    .parameter("inEqGain", gain)
                    .parameter("inLowCut", 300.)
                    .parameter("inHighCut", 4000.)
                    .parameter("definition", def)
                    .build();
                assert_eq!(p.process(&[vec![0.; 128]]), vec![vec![0.; 128]; 2]);
                let mut bad = square(rate as f32, 6000);
                bad[..4].copy_from_slice(&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::MAX]);
                bad[3000] = f32::MIN;
                bad[3001] = f32::NAN;
                let y = p.process(&[bad]);
                assert!(
                    y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.),
                    "{rate} kind {kind} cab {cab}"
                );
                assert!(
                    rms(&y[0]) > 0.01 && rms(&y[1]) > 0.01,
                    "{rate} kind {kind} cab {cab}"
                );
            }
        }
    }
}

fn check_active_input_eq_tail_and_settle(kind: f64, gain: f64, def: f64) {
    const TAIL_SECONDS: f64 = 0.7;
    const TAIL_RMS: f32 = 1e-4;
    const SETTLE_SECONDS: f64 = 4.;
    for rate in RATES {
        for cab in [0., 1.] {
            for gate in [-90., -40.] {
                let mut p = amp()
                    .sample_rate(rate)
                    .parameters(hot)
                    .parameter("cab", cab)
                    .parameter("gate", gate)
                    .parameter("inputBoost", 1.)
                    .parameter("boostType", 1.)
                    .parameter("boostLevel", 24.)
                    .parameter("inEq", 1.)
                    .parameter("inEqType", kind)
                    .parameter("inEqFreq", 1200.)
                    .parameter("inEqQ", 4.)
                    .parameter("inEqGain", gain)
                    .parameter("inLowCut", 300.)
                    .parameter("inHighCut", 4000.)
                    .parameter("definition", def)
                    .build();
                p.process(&[square(rate as f32, 12000)]);
                let n = (rate * (SETTLE_SECONDS + 0.25)) as usize;
                let tail = p.process(&[vec![0.; n]]);
                let idx07 = (rate * TAIL_SECONDS) as usize;
                for (c, channel) in tail.iter().enumerate() {
                    let level = rms(&channel[idx07 - 256..idx07]);
                    assert!(
                        level < TAIL_RMS,
                        "rate {rate} kind {kind} cab {cab} gate {gate} ch {c}: RMS {level:.3e} after {TAIL_SECONDS} s"
                    );
                    let last = channel.iter().rposition(|&s| s != 0.).unwrap_or(0);
                    assert!(
                        (last as f64) < rate * SETTLE_SECONDS,
                        "rate {rate} kind {kind} cab {cab} gate {gate} ch {c}: non-zero at {:.3} s",
                        last as f64 / rate
                    );
                }
            }
        }
    }
}

#[test]
fn tail_dies_away_and_settles_with_active_low_shelf_input_eq() {
    check_active_input_eq_tail_and_settle(1., 12., 10.);
}

#[test]
fn tail_dies_away_and_settles_with_active_high_shelf_input_eq() {
    check_active_input_eq_tail_and_settle(2., -12., -10.);
}

#[test]
fn subsonic_high_q_peaking_input_eq_stays_bounded_and_settles_within_five_seconds() {
    // Owner-accepted exception to the 0.7 s / 4 s gates: a 20 Hz, Q 4, +12 dB
    // Peaking band at maximum gain rings ahead of the valves (measured worst
    // case: 4.589 s to exact zero at 192 kHz, cab off, channel 0).
    const SETTLE_SECONDS: f64 = 5.;
    let mut residue = Vec::new();
    for rate in RATES {
        let burst = sine(rate as f32, 20., 0.5, (rate * 0.25) as usize);
        let n = (rate * (SETTLE_SECONDS + 0.25)) as usize;
        let silence = vec![0.; n];
        for cab in [0., 1.] {
            for gate in [-90., -40.] {
                let mut p = amp()
                    .sample_rate(rate)
                    .parameters(hot)
                    .parameter("cab", cab)
                    .parameter("gate", gate)
                    .parameter("inEq", 1.)
                    .parameter("inEqType", 0.)
                    .parameter("inEqFreq", 20.)
                    .parameter("inEqQ", 4.)
                    .parameter("inEqGain", 12.)
                    .parameter("inLowCut", 20.)
                    .parameter("inHighCut", 20_000.)
                    .parameter("definition", 0.)
                    .build();
                let driven = p.process(&[&burst]);
                assert!(
                    driven
                        .iter()
                        .flatten()
                        .all(|s| s.is_finite() && s.abs() <= 1.),
                    "{rate} Hz cab {cab} gate {gate}: burst out of bounds"
                );
                let tail = p.process(&[&silence]);
                assert!(
                    tail.iter()
                        .flatten()
                        .all(|s| s.is_finite() && s.abs() <= 1.),
                    "{rate} Hz cab {cab} gate {gate}: tail out of bounds"
                );
                for (c, channel) in tail.iter().enumerate() {
                    let last = channel.iter().rposition(|&s| s != 0.).unwrap_or(0);
                    if last as f64 >= rate * SETTLE_SECONDS {
                        residue.push(format!(
                            "{rate} Hz, cab {cab}, gate {gate}, ch {c}: non-zero at {:.3} s",
                            last as f64 / rate
                        ));
                    }
                }
            }
        }
    }
    assert!(residue.is_empty(), "{}", residue.join("\n"));
}
