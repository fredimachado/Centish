use plugin::PluginProcessor;
use soundor::Parameters;
use soundor::choices::{Eq, Oversampling};
use soundor::testing::{TestProcessor, TestProcessorBuilder};
use std::f32::consts::{FRAC_1_SQRT_2, TAU};

/// Every parameter set explicitly, so the tests do not lean on the config's
/// defaults. Lead, EQ out with flat sliders, one voice, cab on, 8x.
fn panel(q: &mut Parameters) {
    q.input = 0.;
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
fn all_layouts_handle_silence_and_double_at_variable_block_sizes() {
    for rate in [44100., 48000., 96000.] {
        let x = chord(rate as f32, 6600);
        let build = |size, layout| {
            amp()
                .block_size(size)
                .sample_rate(rate)
                .named_layout(layout)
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
            assert_eq!(baseline, y, "{rate} {size}");
            // At a Spread of 6 ms the second take is never less than 4 ms behind.
            assert!(y[1][..(0.004 * rate) as usize].iter().all(|&s| s == 0.));
            assert!(rms(&y[1]) > 0.02);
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
                assert!((expected - sample).abs() < 1e-5, "{rate} {size} {i}");
            }
            mono.reset();
            assert!(mono.process(&[vec![0.; 1024]])[0].iter().all(|&s| s == 0.));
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
            let mut p = amp()
                .sample_rate(rate)
                .parameters(hot)
                .parameter("cab", cab)
                .build();
            assert_eq!(p.process(&[vec![0.; 128]]), vec![vec![0.; 128]; 2]);
            let mut x = square(rate as f32, 12000);
            x[..4].copy_from_slice(&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::MAX]);
            x[6000] = f32::MIN;
            x[6001] = f32::NAN;
            let y = p.process(&[x]);
            assert!(
                y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.),
                "{rate} cab {cab}"
            );
            assert!(rms(&y[0]) > 0.01 && rms(&y[1]) > 0.01, "{rate} cab {cab}");
            // Everything to its minimum while it plays.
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
                "{rate} cab {cab}"
            );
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
            let mut p = amp()
                .sample_rate(rate)
                .parameters(hot)
                .parameter("cab", cab)
                .build();
            p.process(&[square(rate as f32, 12000)]);
            let tail = p.process(&[vec![0.; (rate * TAIL_SECONDS) as usize]]);
            for (c, channel) in tail.iter().enumerate() {
                let level = rms(&channel[channel.len() - 256..]);
                if level >= TAIL_RMS {
                    loud.push(format!(
                        "{rate} Hz, cab {cab}, channel {c}: RMS {level:.3e} after {TAIL_SECONDS} s"
                    ));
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
            let mut p = amp()
                .sample_rate(rate)
                .parameters(hot)
                .parameter("cab", cab)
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
                        "{rate} Hz, cab {cab}, channel {c}: non-zero at {:.3} s, \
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
            let mut baseline = Vec::new();
            for size in [4096, 127, 1] {
                let mut p = amp()
                    .sample_rate(rate)
                    .block_size(size)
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
                assert_eq!(baseline, y, "{rate} {os} {size}");
                p.reset();
                assert_eq!(p.process(&[&x]), y, "{rate} {os} {size}");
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
