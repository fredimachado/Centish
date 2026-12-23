//! Measures impulse responses: `cargo run --release --example ir_bench [a.wav ...]`.
use plugin::convolver::{BLOCK, Convolver, Partitioner, dot};
use plugin::{Ir, PluginProcessor};
use soundor::testing::TestProcessor;
use std::hint::black_box;
use std::time::Instant;

fn noise(length: usize) -> Vec<f32> {
    let mut seed = 1_u32;
    (0..length)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed as f32 / u32::MAX as f32 - 0.5) * 0.2
        })
        .collect()
}

fn response(rate: u32, seconds: f32) -> Ir {
    let length = (rate as f32 * seconds) as usize;
    let mut samples = noise(length);
    for (i, x) in samples.iter_mut().enumerate() {
        *x *= (-7. * i as f32 / length as f32).exp();
    }
    Ir {
        name: "Bench".into(),
        rate,
        samples,
        truncated: false,
    }
}

/// The best of several runs, in percent of real time.
fn load(rate: f64, frames: usize, mut run: impl FnMut()) -> f64 {
    let best = (0..5)
        .map(|_| {
            let start = Instant::now();
            run();
            start.elapsed().as_secs_f64()
        })
        .fold(f64::INFINITY, f64::min);
    100. * best * rate / frames as f64
}

fn convolution() {
    println!("two voices, 200 ms, % of one core in real time:");
    for rate in [48_000_u32, 96_000, 192_000] {
        let ir = response(rate, 0.2);
        let frames = rate as usize / 4;
        let input = noise(frames);
        let taps = ir.samples.len();
        let reversed: Vec<f32> = ir.samples.iter().rev().copied().collect();
        let mut padded = vec![0.; taps];
        padded.extend(&input);
        let direct = load(f64::from(rate), frames, || {
            for voice in 0..2 {
                for n in 0..frames {
                    black_box(dot(&reversed, &padded[n + voice..][..taps]));
                }
            }
        });
        print!("  {rate} Hz, {taps} taps: direct FIR {direct:.2}");
        for block in [64, 128, 256, 512] {
            let kernel = Partitioner::new(block).kernel(&ir.samples);
            let mut voices = [Convolver::default(), Convolver::default()];
            for voice in &mut voices {
                voice.prepare(rate as f32, taps, block);
                voice.select(1, Some(&kernel), true);
            }
            let cost = load(f64::from(rate), frames, || {
                for x in &input {
                    for voice in &mut voices {
                        black_box(voice.tick(*x, 0.));
                    }
                }
            });
            print!(", partitions of {block} {cost:.2}");
        }
        println!();
    }
}

/// One 128-sample partition boundary holds all of its FFT work.
fn bursts() {
    println!("longest calls, two voices, 200 ms, microseconds:");
    for rate in [48_000_u32, 192_000] {
        let ir = response(rate, 0.2);
        let kernel = Partitioner::new(BLOCK).kernel(&ir.samples);
        let mut voices = [Convolver::default(), Convolver::default()];
        for voice in &mut voices {
            voice.prepare(rate as f32, ir.samples.len(), BLOCK);
            voice.select(1, Some(&kernel), true);
        }
        let mut spans: Vec<f64> = noise(BLOCK * 4_000)
            .chunks(BLOCK)
            .map(|chunk| {
                let start = Instant::now();
                for x in chunk {
                    for voice in &mut voices {
                        black_box(voice.tick(*x, 0.));
                    }
                }
                start.elapsed().as_secs_f64() * 1e6
            })
            .collect();
        let mut switches: Vec<f64> = (2..200)
            .map(|id| {
                let start = Instant::now();
                for voice in &mut voices {
                    voice.select(id, Some(&kernel), true);
                }
                start.elapsed().as_secs_f64() * 1e6
            })
            .collect();
        spans.sort_by(f64::total_cmp);
        switches.sort_by(f64::total_cmp);
        println!(
            "  {rate} Hz: per 128 samples median {:.1}, 99.9% {:.1} (budget {:.0}); switching both median {:.1}, max {:.1}",
            spans[spans.len() / 2],
            spans[spans.len() * 999 / 1000],
            1e6 * BLOCK as f64 / f64::from(rate),
            switches[switches.len() / 2],
            switches[switches.len() - 1],
        );
    }
}

fn amp() {
    println!("the whole amp, 8x, blocks of 64, % of one core in real time:");
    for rate in [48_000_u32, 96_000] {
        for double in [0., 1.] {
            let ir = response(rate, 0.2);
            let frames = rate as usize;
            let input = [noise(frames)];
            let cost = |words: &[u32]| {
                let mut plugin = TestProcessor::<PluginProcessor>::new()
                    .named_layout("guitar")
                    .sample_rate(f64::from(rate))
                    .block_size(64)
                    .parameter("double", double)
                    .build();
                assert!(plugin.state_mut().ir_left.set(words));
                plugin.prepare(f64::from(rate), 64);
                load(f64::from(rate), frames, || {
                    black_box(plugin.process(&input));
                })
            };
            let (before, after) = (cost(&[]), cost(&ir.to_words()));
            println!("  {rate} Hz, double {double}: built-in {before:.2}, responses {after:.2}");
        }
    }
}

fn preparation() {
    println!("off the audio thread, milliseconds:");
    for rate in [44_100_u32, 48_000, 192_000] {
        let ir = response(rate, 0.2);
        // `load` of one frame at 1 Hz is seconds, in percent.
        let time = |run: &mut dyn FnMut()| load(1., 1, run) * 10.;
        let words = ir.to_words();
        let read = time(&mut || {
            black_box(Ir::from_words(&words));
        });
        let rates = [44_100., 48_000., 88_200., 96_000., 176_400., 192_000.];
        let kernels = time(&mut || {
            black_box(ir.kernels(&rates));
        });
        let one = time(&mut || {
            black_box(Partitioner::new(BLOCK).kernel(&ir.at_rate(48_000.)));
        });
        println!(
            "  200 ms at {rate} Hz: read from state {read:.2}, kernels for six rates {kernels:.2} ({} KiB), for one {one:.2}",
            ir.kernels(&rates).len() * 4 / 1024
        );
    }
}

/// What resampling to `to` changes, against the response at its own rate.
fn fidelity(path: &str) {
    let bytes = std::fs::read(path).expect("a WAV");
    let ir = match Ir::from_wav("", &bytes) {
        Ok(ir) => ir,
        Err(error) => return println!("  {path}: {error}"),
    };
    let gain = |x: &[f32], rate: f64, hz: f64| {
        let w = std::f64::consts::TAU * hz / rate;
        let (re, im) = x.iter().enumerate().fold((0., 0.), |(re, im), (i, x)| {
            let (sin, cos) = (w * i as f64).sin_cos();
            (re + f64::from(*x) * cos, im - f64::from(*x) * sin)
        });
        10. * f64::log10(re * re + im * im)
    };
    let name = std::path::Path::new(path).file_name().unwrap().display();
    let level = gain(&ir.samples, f64::from(ir.rate), 1000.);
    print!(
        "  {name}: {} Hz, {:.0} ms, {level:.1} dB at 1 kHz;",
        ir.rate,
        1e3 * ir.samples.len() as f64 / f64::from(ir.rate)
    );
    // Zeros ahead of the response keep what resampling rings ahead of it.
    for to in [44_100., 48_000., 96_000.] {
        if to == f64::from(ir.rate) {
            continue;
        }
        print!(" to {to}:");
        for lead in [0, 2, 4, 8, 16] {
            let mut later = ir.clone();
            later.samples.splice(0..0, vec![0.; lead]);
            let there = later.at_rate(to);
            let worst = |low: f64, high: f64| {
                (0..60)
                    .map(|i| low * (high / low).powf(f64::from(i) / 59.))
                    .map(|hz| {
                        (gain(&there, to, hz) - gain(&ir.samples, f64::from(ir.rate), hz)).abs()
                    })
                    .fold(0., f64::max)
            };
            print!(
                " [{lead}] {:.2}/{:.2}",
                worst(70., 6000.),
                worst(6000., 12_000.)
            );
        }
        print!(";");
    }
    println!();
}

fn main() {
    let files: Vec<String> = std::env::args().skip(1).collect();
    if files.is_empty() {
        convolution();
        bursts();
        amp();
        preparation();
    }
    for path in &files {
        fidelity(path);
    }
}
