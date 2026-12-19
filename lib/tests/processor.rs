use plugin::PluginProcessor;
use soundor::testing::TestProcessor;
use std::f32::consts::TAU;

fn chord(rate: f32, n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| {
            let t = i as f32 * TAU / rate;
            0.09 * (110. * t).sin() + 0.07 * (165. * t).sin() + 0.05 * (330. * t).sin()
        })
        .collect()
}

fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|x| x * x).sum::<f32>() / x.len() as f32).sqrt()
}

#[test]
fn default_is_centered_and_reports_levels() {
    let mut p = TestProcessor::<PluginProcessor>::new().build();
    let x = chord(48000., 12000);
    let out = p.process(&[&x]);
    assert!(rms(&out[0]) > 0.025);
    assert_ne!(out[0], x);
    assert_eq!(out[0], out[1]);
    for s in ["inputPeak", "outputPeak"] {
        assert!((-35.0..0.0).contains(&p.stream(s).unwrap()));
    }
}

#[test]
fn all_layouts_handle_silence_and_double_at_variable_block_sizes() {
    for rate in [44100., 48000., 96000.] {
        let x = chord(rate, 6600);
        let mut baseline = Vec::new();
        for size in [4096, 127, 1] {
            let mut p = TestProcessor::<PluginProcessor>::new()
                .block_size(size)
                .sample_rate(rate as f64)
                .parameter("double", 1.)
                .build();
            let y = p.process(&[&x]);
            if baseline.is_empty() {
                baseline = y.clone();
            }
            assert_eq!(baseline, y);
            assert!(y[1][..350].iter().all(|&s| s == 0.));
            assert!(rms(&y[1]) > 0.02);
            assert!(y[0].iter().zip(&y[1]).any(|(a, b)| (a - b).abs() > 0.1));
            p.reset();
            assert_eq!(p.process(&[&x]), y);
            let mut stereo = TestProcessor::<PluginProcessor>::new()
                .block_size(size)
                .sample_rate(rate as f64)
                .named_layout("stereo")
                .parameter("double", 1.)
                .build();
            assert_eq!(stereo.process(&[&x, &x]), y);
            let mut mono = TestProcessor::<PluginProcessor>::new()
                .block_size(size)
                .sample_rate(rate as f64)
                .named_layout("mono")
                .build();
            assert_eq!(mono.process(&[&x])[0], y[0]);
            mono.set_parameter("double", 1.);
            mono.prepare(rate as f64, size);
            let fold = mono.process(&[&x]);
            for (i, sample) in fold[0].iter().enumerate() {
                let expected = (y[0][i] + y[1][i]) * std::f32::consts::FRAC_1_SQRT_2;
                assert!((expected - sample).abs() < 1e-5);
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
    let mut p = TestProcessor::<PluginProcessor>::new()
        .named_layout("stereo")
        .parameter("bypass", 1.)
        .parameter("double", 1.)
        .build();
    assert_eq!(p.process(&[&x, &silent]), [x.clone(), silent]);
    let run = |db| {
        TestProcessor::<PluginProcessor>::new()
            .parameter("output", db)
            .build()
            .process(&[&x])
    };
    let ratio = rms(&run(-20.)[0]) / rms(&run(0.)[0]);
    assert!((ratio - 0.1).abs() < 0.0001);
}

#[test]
fn every_knob_changes_audio_and_the_eq_bands_boost_their_centres() {
    for (id, hz) in [
        ("bass", 132.),
        ("mid", 720.),
        ("treble", 2120.),
        ("presence", 3960.),
        ("input", 330.),
        ("gain", 330.),
    ] {
        let x: Vec<f32> = (0..12000)
            .map(|i| 0.06 * (TAU * hz * (i as f32) / 48000.).sin())
            .collect();
        let run = |v| {
            TestProcessor::<PluginProcessor>::new()
                .parameter(id, v)
                .build()
                .process(&[&x])
        };
        let a = run(0.);
        let b = run(10.);
        if matches!(id, "input" | "gain") {
            let diff: Vec<_> = a[0].iter().zip(&b[0]).map(|(x, y)| x - y).collect();
            assert!(rms(&diff) > 0.001, "{id}");
        } else {
            assert!(rms(&b[0]) > 1.5 * rms(&a[0]), "{id}");
        }
    }
}

#[test]
fn silence_extremes_bad_samples_and_tail() {
    for rate in [32000., 44100., 48000., 96000., 192000.] {
        let mut p = TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .parameters(|q| {
                q.double = true;
                q.input = 24.;
                q.output = 12.;
                q.gain = 10.;
                q.treble = 10.;
                q.mid = 10.;
                q.bass = 10.;
                q.presence = 10.;
            })
            .build();
        assert_eq!(p.process(&[vec![0.; 128]]), vec![vec![0.; 128]; 2]);
        let mut x = chord(rate as f32, 12000);
        for v in &mut x {
            *v = v.signum();
        }
        x[..4].copy_from_slice(&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::MAX]);
        let y = p.process(&[x]);
        assert!(y.iter().flatten().all(|s| s.is_finite() && s.abs() <= 1.));
        assert!(rms(&y[0]) > 0.01);
        let tail = p.process(&[vec![0.; (rate * 0.20) as usize]]);
        for c in tail {
            assert!(rms(&c[c.len() - 256..]) < 0.0001, "{rate}");
        }
        p.set_parameter("input", -24.);
        p.set_parameter("output", -36.);
        for id in ["bass", "mid", "treble", "presence", "gain"] {
            p.set_parameter(id, 0.);
        }
        assert!(
            p.process(&[chord(rate as f32, 16000)])
                .iter()
                .flatten()
                .all(|s| s.is_finite())
        );
    }
}
