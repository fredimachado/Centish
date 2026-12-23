//! Checks the automatic trim through the whole amp, and writes a listening
//! comparison to judge it by ear.
//!
//!     cargo run -q --release --manifest-path lib/Cargo.toml --example ir_level -- \
//!         <folder of responses> <reference.wav> <folder to write to> [<measured>]
//!
//! Without `-q`, Cargo prints the folders' and the reference's names. Needs
//! `npm run gen` first. It measures at most `<measured>` of the folder's
//! responses (500), spread over it, and writes numbered excerpts and a
//! README.txt to the last folder, which has to be new or empty and apart from
//! what is read. It says counts and levels only, and names no
//! file: the responses may be anyone's. What it writes is processed guitar:
//! the trim is applied to the responses in memory.
use plugin::{
    BUILT_IN, Capture, Ir, LIFT, Match, PluginProcessor, gated_power, match_trim, read_file,
};
use rustfft::{FftPlanner, num_complex::Complex};
use soundor::json::{Json, member, parse};
use soundor::testing::{Status, TestProcessor};
use std::f64::consts::TAU;
use std::fmt::Write as _;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};

const RATE: u32 = 48_000;
const BLOCK: usize = 512;
/// A listening excerpt, in seconds: the DI, then its start again.
const EXCERPT: usize = 12;

/// Parameters that are not at their defaults.
type Settings = Vec<(String, f64)>;

/// The DI, at [`RATE`].
fn guitar() -> Vec<f32> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/audio/dry-di.wav");
    let mut file = hound::WavReader::open(path).unwrap();
    let spec = file.spec();
    let samples = file
        .samples::<i16>()
        .step_by(usize::from(spec.channels))
        .map(|x| f32::from(x.unwrap()) / 32_768.)
        .collect();
    // Resampled as a response is, which keeps a filter's gain and not a
    // signal's level.
    let level = RATE as f32 / spec.sample_rate as f32;
    let di = Ir {
        name: String::new(),
        rate: spec.sample_rate,
        samples,
        truncated: false,
    };
    di.at_rate(RATE.into()).iter().map(|x| x * level).collect()
}

/// The state field for `ir` turned by `trim` tenths of a dB: what a saved trim
/// will sound like.
fn turned(ir: &Ir, trim: i16) -> Vec<u32> {
    let gain = 10_f32.powf(f32::from(trim) / 200.);
    let mut ir = ir.clone();
    ir.samples.iter_mut().for_each(|x| *x *= gain);
    let words = ir.to_words();
    // The amp would play its built-in cabinet instead, and say nothing.
    assert!(Ir::from_words(&words).is_some(), "too loud to be played");
    words
}

/// The whole plugin over `di`, its left and right outputs: the built-in
/// cabinet, or `capture` turned by `trim`. A stereo capture's channels go to
/// one voice each, so Double has to be on to hear both.
fn render(
    di: &[f32],
    capture: Option<&Capture>,
    trim: i16,
    double: bool,
    settings: &Settings,
) -> Vec<Vec<f32>> {
    let (left, right) = match capture {
        None => (vec![], vec![]),
        Some(Capture::Mono(ir) | Capture::LeftOnly(ir)) => (turned(ir, trim), vec![]),
        Some(Capture::Stereo { left, right }) => (turned(left, trim), turned(right, trim)),
    };
    let mut builder = TestProcessor::<PluginProcessor>::new()
        .named_layout("guitar")
        .sample_rate(RATE.into())
        .block_size(BLOCK)
        .parameter("double", f64::from(u8::from(double)));
    for (id, value) in settings {
        builder = builder.parameter(id, *value);
    }
    let mut plugin = builder.build();
    let state = plugin.state_mut();
    state.ir_linked = right.is_empty();
    assert!(state.ir_left.set(&left) && state.ir_right.set(&right));
    assert_eq!(plugin.prepare(RATE.into(), BLOCK), Status::Ok);
    plugin.process(&[di])
}

/// The level of a render, in dB: the mean of its two channels' gated powers.
fn level(output: &[Vec<f32>]) -> f64 {
    10. * ((gated_power(&output[0]) + gated_power(&output[1])) / 2.).log10()
}

/// How much louder than the built-in cabinet `capture` plays, turned by `trim`.
fn error(
    di: &[f32],
    capture: &Capture,
    trim: i16,
    settings: &Settings,
    built_in: &[f64; 2],
) -> f64 {
    let stereo = matches!(capture, Capture::Stereo { .. });
    level(&render(di, Some(capture), trim, stereo, settings)) - built_in[usize::from(stereo)]
}

/// The built-in cabinet's levels, with Double off and on.
fn built_in_levels(di: &[f32], settings: &Settings) -> [f64; 2] {
    [false, true].map(|double| level(&render(di, None, 0, double, settings)))
}

/// Responses of several kinds, at several rates and levels.
fn generated() -> Vec<Ir> {
    let mut irs = vec![];
    for (i, rate) in [44_100_u32, 48_000, 96_000].into_iter().enumerate() {
        let length = rate as usize / 20;
        // One pole's impulse response at `hz`, with a gain of 1 at 0 Hz.
        let low = |hz: f64| {
            let pole = (-TAU * hz / f64::from(rate)).exp();
            (0..length).map(move |n| (1. - pole) * pole.powi(n as i32))
        };
        let click = |n: usize| f64::from(u8::from(n == 0));
        // A sum of decaying tones, the same in seconds and in gain at any rate.
        let resonances = (0..length).map(|n| {
            let t = n as f64 / f64::from(rate);
            let tones = [
                (110., 120., 1.2),
                (420., 250., 0.6),
                (1_300., 500., 0.8),
                (2_600., 700., 1.0),
                (4_200., 1_500., 0.5),
            ];
            let sum: f64 = tones
                .iter()
                .map(|(hz, decay, gain): &(f64, f64, f64)| {
                    gain * 2. * decay * (-decay * t).exp() * (TAU * hz * t).sin()
                })
                .sum();
            sum / f64::from(rate)
        });
        let mut seed = 1 + i as u32;
        let noise = (0..length).map(|n| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let noise = f64::from(seed) / f64::from(u32::MAX) * 2. - 1.;
            0.08 * noise * (-7. * n as f64 / length as f64).exp()
        });
        let shapes: [Vec<f64>; 6] = [
            (0..1).map(click).collect(),
            low(2_500.).collect(),
            // High-pass, then tilted towards the treble.
            low(300.).enumerate().map(|(n, x)| click(n) - x).collect(),
            (0..2)
                .map(|n| click(n) - 0.7 * click(n.wrapping_sub(1)))
                .collect(),
            resonances.collect(),
            noise.collect(),
        ];
        for (j, shape) in shapes.into_iter().enumerate() {
            let gain = [1.5, 3., 6.][(i + j) % 3];
            irs.push(Ir {
                name: String::new(),
                rate,
                samples: shape.iter().map(|x| (gain * x) as f32).collect(),
                truncated: false,
            });
        }
    }
    irs
}

/// Of errors in dB.
struct Summary {
    count: usize,
    median: f64,
    absolute: f64,
    /// The 95th percentile of the absolute errors.
    most: f64,
    lowest: f64,
    highest: f64,
}

impl Summary {
    /// `None` when there are none.
    fn of(errors: &[f64]) -> Option<Self> {
        if errors.is_empty() {
            return None;
        }
        let sorted = |mut x: Vec<f64>| {
            x.sort_by(f64::total_cmp);
            x
        };
        let at = |x: &[f64], share: f64| {
            let place = share * (x.len() - 1) as f64;
            let (low, high) = (x[place.floor() as usize], x[place.ceil() as usize]);
            low + (high - low) * place.fract()
        };
        let signed = sorted(errors.to_vec());
        let absolute = sorted(errors.iter().map(|x| x.abs()).collect());
        Some(Self {
            count: errors.len(),
            median: at(&signed, 0.5),
            absolute: at(&absolute, 0.5),
            most: at(&absolute, 0.95),
            lowest: signed[0],
            highest: signed[signed.len() - 1],
        })
    }

    /// What to say of these errors.
    fn line(of: &str, errors: &[f64]) -> String {
        let Some(x) = Self::of(errors) else {
            return format!("{of}: none to measure");
        };
        format!(
            "{of}: {} measured, signed median {:+.2} dB, median absolute {:.2} dB, \
             95th percentile {:.2} dB, from {:+.2} to {:+.2} dB",
            x.count, x.median, x.absolute, x.most, x.lowest, x.highest
        )
    }
}

/// Whether the tool may write to `out`: a folder that is new or empty, so that
/// it overwrites nothing, outside the ones it reads. Paths are compared as they
/// resolve, not as they are spelled.
fn output_folder(out: &Path, responses: &Path, reference: &Path) -> Result<(), String> {
    let read = |path: &Path| {
        path.canonicalize()
            .map_err(|_| "the responses or the reference cannot be found".to_owned())
    };
    let responses = read(responses)?;
    let mut beside = read(reference)?;
    beside.pop();
    // A folder still to be made resolves as far as it exists. What is below
    // that may not step back up, or it could lead anywhere.
    let unusable = || "the folder to write to cannot be used".to_owned();
    let out = std::path::absolute(out).map_err(|_| unusable())?;
    let there = out.ancestors().find(|x| x.exists()).ok_or_else(unusable)?;
    let to_make = out.strip_prefix(there).map_err(|_| unusable())?;
    if to_make.components().any(|x| x == Component::ParentDir) {
        return Err(unusable());
    }
    let resolved = there.canonicalize().map_err(|_| unusable())?.join(to_make);
    if resolved.starts_with(responses) || resolved.starts_with(beside) {
        return Err("nothing is written among the responses or beside the reference".into());
    }
    let empty = || std::fs::read_dir(&out).is_ok_and(|mut x| x.next().is_none());
    if there == out && !empty() {
        return Err("the folder to write to must be new or empty".into());
    }
    Ok(())
}

/// `f` of every item, in their order, on half the machine's threads.
fn parallel<T: Sync, U: Send>(items: &[T], f: impl Fn(&T) -> U + Sync) -> Vec<U> {
    let next = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get() / 2);
    let mut done: Vec<(usize, U)> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads.max(1))
            .map(|_| {
                scope.spawn(|| {
                    let mut done = vec![];
                    loop {
                        let i = next.fetch_add(1, Relaxed);
                        let Some(item) = items.get(i) else {
                            return done;
                        };
                        done.push((i, f(item)));
                    }
                })
            })
            .collect();
        let done = workers.into_iter().flat_map(|w| w.join().unwrap());
        done.collect()
    });
    done.sort_by_key(|(i, _)| *i);
    done.into_iter().map(|(_, x)| x).collect()
}

/// Reads a response for linked cabinets. Its errors name no file.
fn load(path: &Path) -> Result<Capture, String> {
    let (name, wav) = read_file(path, &AtomicBool::new(false))?;
    Capture::from_wav(&name, &wav, true)
}

fn wavs(folder: &Path) -> Vec<PathBuf> {
    let mut folders = vec![folder.to_owned()];
    let mut files = vec![];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).expect("a folder that can be read") {
            let entry = entry.expect("a folder that can be read");
            let path = entry.path();
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                folders.push(path);
            } else if path
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("wav"))
            {
                files.push(path);
            }
        }
    }
    files.sort();
    files
}

/// Whether it starts like a cabinet's response, and not like a recording: its
/// peak within 10 ms, and most of its energy within 50 ms.
fn like_a_response(ir: &Ir) -> bool {
    let energy = |x: &[f32]| x.iter().map(|x| f64::from(x * x)).sum::<f64>();
    let early = ir.samples.len().min(ir.rate as usize / 20);
    let peak = ir
        .samples
        .iter()
        .enumerate()
        .max_by(|(_, a), (_, b)| a.abs().total_cmp(&b.abs()));
    peak.is_some_and(|(at, _)| at < ir.rate as usize / 100)
        && energy(&ir.samples[..early]) >= 0.8 * energy(&ir.samples)
}

/// How much more `ir` passes from 2 to 6 kHz than from 150 to 600 Hz, in dB.
fn brightness(ir: &Ir) -> f64 {
    const SIZE: usize = 65_536;
    let mut bins: Vec<Complex<f64>> = ir
        .at_rate(RATE.into())
        .into_iter()
        .map(|x| Complex::new(x.into(), 0.))
        .collect();
    bins.resize(SIZE, Complex::default());
    FftPlanner::new().plan_fft_forward(SIZE).process(&mut bins);
    let mean = |from: usize, to: usize| {
        let bins = &bins[from * SIZE / RATE as usize..to * SIZE / RATE as usize];
        bins.iter().map(Complex::norm_sqr).sum::<f64>() / bins.len() as f64
    };
    10. * (mean(2_000, 6_000) / mean(150, 600)).log10()
}

/// What is kept of a response that was read and matched.
struct Found {
    path: PathBuf,
    /// Its left channel's: copies of a file share it.
    id: u32,
    trim: Match,
    stereo: bool,
    like_a_response: bool,
    brightness: f64,
    /// How much further a stereo pair's one side would be turned than its
    /// other, in tenths of a dB.
    apart: i16,
}

fn find(path: &Path) -> Result<Found, String> {
    let capture = load(path)?;
    let trim = match_trim(&capture, &BUILT_IN)?;
    let (first, stereo, apart) = match &capture {
        Capture::Mono(ir) | Capture::LeftOnly(ir) => (ir, false, 0),
        Capture::Stereo { left, right } => {
            let side = |ir: &Ir| match_trim(&Capture::Mono(ir.clone()), &BUILT_IN);
            (left, true, (side(left)?.tenths - side(right)?.tenths).abs())
        }
    };
    Ok(Found {
        path: path.to_owned(),
        id: first.id(),
        trim,
        stereo,
        like_a_response: like_a_response(first),
        brightness: brightness(first),
        apart,
    })
}

/// The factory presets' ids and settings, as `soundor gen` wrote them.
fn presets() -> Vec<(String, Settings)> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../.soundor/generated/runtimes/web/manifest.json"
    );
    let manifest = parse(&std::fs::read_to_string(path).expect("run `npm run gen`")).unwrap();
    let get = |of: &Json, name: &str| match of {
        Json::Object(members) => member(members, name).unwrap().clone(),
        other => panic!("no object: {other:?}"),
    };
    let list = |of: &Json, name: &str| match get(of, name) {
        Json::Array(items) => items,
        other => panic!("no list: {other:?}"),
    };
    let named = |items: Vec<Json>, key: &str, name: &str| {
        let wanted = Json::String(name.into());
        let at = items.iter().position(|item| get(item, key) == wanted);
        (at.expect(name), items[at.expect(name)].clone())
    };
    let parameters = list(&manifest, "parameters");
    let setting = |id: &str, value: Json| match value {
        Json::Bool(on) => f64::from(u8::from(on)),
        Json::Number(number) => number.parse().unwrap(),
        Json::String(option) => {
            let parameter = named(parameters.clone(), "id", id).1;
            named(list(&parameter, "options"), "value", &option).0 as f64
        }
        other => panic!("no value: {other:?}"),
    };
    list(&manifest, "presets")
        .iter()
        .map(|preset| {
            let (Json::String(id), Json::Object(values)) =
                (get(preset, "id"), get(preset, "parameters"))
            else {
                panic!("no preset");
            };
            let values = values.into_iter();
            let values = values.map(|(id, value)| (id.clone(), setting(&id, value)));
            (id, values.collect())
        })
        .collect()
}

/// A factory preset's settings.
fn preset(id: &str) -> Settings {
    let found = presets().into_iter().find(|(known, _)| known == id);
    found.expect(id).1
}

/// Writes the three renders of a comparison, turned down together so that
/// none clips, and says by how much.
fn write(
    folder: &Path,
    first: usize,
    what: &str,
    renders: [Vec<Vec<f32>>; 3],
    stereo: bool,
) -> f64 {
    let peak = renders
        .iter()
        .flatten()
        .flatten()
        .fold(0_f32, |peak, x| peak.max(x.abs()));
    let gain = (10_f32.powf(-1. / 20.) / peak).min(1.);
    for (i, (output, kind)) in renders
        .iter()
        .zip(["built-in", "0dB", "matched"])
        .enumerate()
    {
        let channels = if stereo { 2 } else { 1 };
        let spec = hound::WavSpec {
            channels,
            sample_rate: RATE,
            bits_per_sample: 24,
            sample_format: hound::SampleFormat::Int,
        };
        let name = format!("{:02}-{what}-{kind}.wav", first + i);
        let mut file = hound::WavWriter::create(folder.join(name), spec).unwrap();
        for frame in 0..output[0].len() {
            for channel in &output[..usize::from(channels)] {
                let x = f64::from(channel[frame] * gain) * 8_388_607.;
                file.write_sample(x.round() as i32).unwrap();
            }
        }
        file.finalize().unwrap();
    }
    20. * f64::from(gain).log10()
}

/// The comparisons: the reference clean and driven, then the folder's extremes.
fn compare(folder: &Path, di: &[f32], reference: &Path, found: &[Found]) {
    let di: Vec<f32> = di
        .iter()
        .cycle()
        .take(EXCERPT * RATE as usize)
        .copied()
        .collect();
    let built_in = |settings: &Settings, double| render(&di, None, 0, double, settings);

    let usable = |x: &&Found| x.like_a_response && !x.trim.clamped;
    // Each comparison takes a response that none before it has.
    let mut taken = match load(reference).expect("the reference") {
        Capture::Mono(ir) | Capture::LeftOnly(ir) | Capture::Stereo { left: ir, .. } => {
            vec![ir.id()]
        }
    };
    let mut most = |by: &dyn Fn(&Found) -> f64| {
        let next = found
            .iter()
            .filter(usable)
            .filter(|x| !x.stereo && !taken.contains(&x.id))
            .max_by(|a, b| by(a).total_cmp(&by(b)))?;
        taken.push(next.id);
        Some(next.path.as_path())
    };
    let quietest = most(&|x| f64::from(x.trim.tenths));
    let loudest = most(&|x| -f64::from(x.trim.tenths));
    let bright = most(&|x| x.brightness);
    let dark = most(&|x| -x.brightness);
    // A pair whose sides differ by more than 20 dB has one that is broken.
    let pair = found
        .iter()
        .filter(usable)
        .filter(|x| x.stereo && (1..=200).contains(&x.apart))
        .max_by_key(|x| x.apart)
        .map(|x| x.path.as_path());

    let default = preset("default");
    let cases = [
        (
            "reference-clean",
            "The owner's reference, Clean Rhythm preset",
            Some(reference),
            preset("clean"),
        ),
        (
            "reference-high-gain",
            "The owner's reference, Singing Lead preset",
            Some(reference),
            preset("lead"),
        ),
        (
            "quietest",
            "The quietest usable response besides the reference, Default preset",
            quietest,
            default.clone(),
        ),
        (
            "loudest",
            "The loudest usable response, Default preset",
            loudest,
            default.clone(),
        ),
        (
            "bright",
            "The brightest usable response, Default preset",
            bright,
            default.clone(),
        ),
        (
            "dark",
            "The darkest usable response, Default preset",
            dark,
            default.clone(),
        ),
        (
            "stereo-pair",
            "A stereo pair with unequal sides, Default preset, Double on",
            pair,
            default,
        ),
    ];

    let mut key = format!(
        "Listening comparison: the automatic trim of impulse responses\n\n\
         The same {EXCERPT} seconds of guitar through the whole amp, compressor included.\n\
         Each comparison is three files. Play them in the order of their numbers:\n\
         \x20 built-in   the built-in cabinet\n\
         \x20 0dB        the response as its file has it\n\
         \x20 matched    the response turned by the trim below\n\
         The three share one playback level, so they are fair to compare.\n\
         The question: is \"matched\" close enough in loudness to \"built-in\"?\n\n\
         The trim is measured on the Default preset and then raised by {:.1} dB:\n\
         matched there exactly, a response plays much quieter than the built-in\n\
         cabinet on Clean Rhythm. Expect \"matched\" a little louder than \"built-in\"\n\
         on Default and most presets, and quieter on Clean Rhythm.\n\n",
        LIFT / 10.
    );
    let mut number = 1;
    for (what, title, path, settings) in cases {
        let Some(path) = path else {
            writeln!(key, "-- {title}: there is none.").unwrap();
            continue;
        };
        let capture = load(path).expect("a response that was read before");
        let trim = match_trim(&capture, &BUILT_IN).expect("and matched");
        let stereo = matches!(capture, Capture::Stereo { .. });
        let renders = [
            built_in(&settings, stereo),
            render(&di, Some(&capture), 0, stereo, &settings),
            render(&di, Some(&capture), trim.tenths, stereo, &settings),
        ];
        let [wanted, raw, matched] = [0, 1, 2].map(|i| level(&renders[i]));
        let gain = write(folder, number, what, renders, stereo);
        let tenths = f64::from(trim.tenths) / 10.;
        let limit = if trim.clamped {
            " (the most a trim can be)"
        } else {
            ""
        };
        writeln!(
            key,
            "{number:02} to {:02}  {title}. Trim {tenths:+.1} dB{limit}.",
            number + 2
        )
        .unwrap();
        println!(
            "{what}: trim {tenths:+.1} dB, at 0 dB {:+.2} dB and matched {:+.2} dB from built-in, \
             playback {gain:+.1} dB",
            raw - wanted,
            matched - wanted
        );
        number += 3;
    }
    std::fs::write(folder.join("README.txt"), key).expect("a README to write");
}

fn main() {
    let args: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let [responses, reference, out, rest @ ..] = &args[..] else {
        eprintln!("usage: ir_level <responses> <reference.wav> <out> [<measured>]");
        std::process::exit(2);
    };
    let measured: usize = rest.first().map_or(500, |x| {
        x.to_str().and_then(|x| x.parse().ok()).expect("a count")
    });
    if let Err(why) = output_folder(out, responses, reference) {
        eprintln!("{why}");
        std::process::exit(2);
    }
    std::fs::create_dir_all(out).expect("a folder to write to");
    let start = std::time::Instant::now();
    let di = guitar();
    let default = Settings::new();
    let built_in = built_in_levels(&di, &default);

    let generated = generated();
    let errors = parallel(&generated, |ir| {
        let capture = Capture::Mono(ir.clone());
        let trim = match_trim(&capture, &BUILT_IN).unwrap();
        assert!(!trim.clamped);
        error(&di, &capture, trim.tenths, &default, &built_in)
    });
    println!("{}", Summary::line("generated responses", &errors));

    let files = wavs(responses);
    let read = parallel(&files, |path| find(path));
    let mut refused = std::collections::BTreeMap::<String, usize>::new();
    let found: Vec<Found> = read
        .into_iter()
        .filter_map(|x| x.map_err(|why| *refused.entry(why).or_default() += 1).ok())
        .collect();
    let count = |f: fn(&Found) -> bool| found.iter().filter(|x| f(x)).count();
    println!(
        "{} files, {} matched ({} stereo, {} that do not start like a response), refused: {refused:?}",
        files.len(),
        found.len(),
        count(|x| x.stereo),
        count(|x| !x.like_a_response),
    );
    println!(
        "clamped: {} of them, {} at +12 dB and {} at -36 dB",
        count(|x| x.trim.clamped),
        count(|x| x.trim.clamped && x.trim.tenths > 0),
        count(|x| x.trim.clamped && x.trim.tenths < 0),
    );
    assert!(!found.is_empty(), "no response could be matched");
    let mut trims: Vec<i16> = found.iter().map(|x| x.trim.tenths).collect();
    trims.sort();
    let tenths = |i: usize| f64::from(trims[i]) / 10.;
    println!(
        "trims: from {:+.1} to {:+.1} dB, median {:+.1} dB",
        tenths(0),
        tenths(trims.len() - 1),
        tenths(trims.len() / 2)
    );

    let step = found.len().div_ceil(measured.max(1)).max(1);
    let sample: Vec<&Found> = found.iter().step_by(step).collect();
    let errors = parallel(&sample, |x| {
        let capture = load(&x.path).expect("a response that was read before");
        (
            x.trim.clamped,
            x.like_a_response,
            error(&di, &capture, x.trim.tenths, &default, &built_in),
        )
    });
    let of = |keep: fn(bool, bool) -> bool| -> Vec<f64> {
        errors
            .iter()
            .filter(|(clamped, like, _)| keep(*clamped, *like))
            .map(|x| x.2)
            .collect()
    };
    for (what, errors) in [
        (
            "the folder's responses, all that were sampled",
            of(|_, _| true),
        ),
        (
            "  unclamped, starting like a response",
            of(|clamped, like| !clamped && like),
        ),
    ] {
        println!("{}", Summary::line(what, &errors));
    }

    compare(out, &di, reference, &found);
    println!("took {:.0} s", start.elapsed().as_secs_f64());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of the test's own, removed with all it holds.
    struct Folder(PathBuf);

    impl Folder {
        fn new(what: &str) -> Self {
            let name = format!("centish ir level {what} {}", std::process::id());
            let folder = std::env::temp_dir().join(name);
            std::fs::create_dir(&folder).unwrap();
            Self(folder)
        }

        fn below(&self, name: &str) -> PathBuf {
            let folder = self.0.join(name);
            std::fs::create_dir(&folder).unwrap();
            folder
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn writes_only_to_a_new_or_empty_folder() {
        let folder = Folder::new("output");
        let [responses, used, empty] = ["responses", "used", "empty"].map(|x| folder.below(x));
        let reference = responses.join("reference.wav");
        std::fs::write(&reference, b"").unwrap();
        let theirs = used.join("README.txt");
        std::fs::write(&theirs, "someone's").unwrap();
        let check = |out: &Path| output_folder(out, &responses, &reference);

        let why = check(&used).expect_err("a folder that holds a file");
        assert!(why.contains("new or empty"), "{why}");
        assert_eq!(std::fs::read_to_string(&theirs).unwrap(), "someone's");
        check(&theirs).expect_err("a file");
        assert_eq!(check(&empty), Ok(()));
        assert_eq!(check(&folder.0.join("new").join("below")), Ok(()));
        assert!(!folder.0.join("new").exists(), "the check made it");
    }

    #[test]
    fn writes_nothing_among_the_responses_however_they_are_spelled() {
        let folder = Folder::new("among");
        let [responses, beside, apart] = ["responses", "beside", "apart"].map(|x| folder.below(x));
        std::fs::create_dir(responses.join("bare")).unwrap();
        let reference = apart.join("reference.wav");
        std::fs::write(&reference, b"").unwrap();
        let around = |from: PathBuf| from.join("..").join("responses");
        let mut outs = vec![
            responses.join("new"),
            around(beside.clone()).join("bare"),
            around(beside).join("new"),
            // The reference's folder is read too.
            apart.join("new"),
        ];
        if cfg!(windows) {
            let shouted = responses.to_str().unwrap().to_uppercase();
            outs.push(PathBuf::from(shouted).join("new"));
        }
        for (i, out) in outs.iter().enumerate() {
            let why = output_folder(out, &responses, &reference).expect_err(&i.to_string());
            assert!(why.contains("among"), "{i}: {why}");
        }
        // Through a folder that is not there, which only Windows takes as it is
        // spelled.
        let through = around(folder.0.join("missing")).join("new");
        output_folder(&through, &responses, &reference).expect_err("through nothing");
    }

    #[test]
    fn a_bare_reference_name_guards_only_its_own_folder() {
        let folder = Folder::new("bare");
        let responses = folder.below("responses");
        // Tests run in the crate's folder, so this names a file there.
        let reference = Path::new("Cargo.toml");
        let check = |out: &Path| output_folder(out, &responses, reference);
        assert_eq!(check(&folder.0.join("new")), Ok(()));
        check(Path::new("a new folder")).expect_err("beside the reference");
    }

    #[test]
    fn nothing_to_measure_is_said_and_does_not_panic() {
        assert_eq!(Summary::line("sampled", &[]), "sampled: none to measure");
        let one = Summary::line("sampled", &[-0.5]);
        assert!(
            one.starts_with("sampled: 1 measured, signed median -0.50 dB"),
            "{one}"
        );
    }

    /// Against the built-in cabinet itself, on every factory preset: one trim
    /// has to do for all of them.
    #[test]
    fn matched_level_is_absolute() {
        // One phrase of the DI: enough to measure a level by, and quick.
        let second = RATE as usize;
        let di = &guitar()[second * 6 / 5..][..second * 2];
        let trimmed: Vec<(Capture, i16)> = generated()
            .into_iter()
            .map(|ir| {
                let capture = Capture::Mono(ir);
                let trim = match_trim(&capture, &BUILT_IN).unwrap();
                assert!(!trim.clamped, "{trim:?}");
                (capture, trim.tenths)
            })
            .collect();
        let medians: Vec<(String, f64)> = presets()
            .into_iter()
            .map(|(id, settings)| {
                let built_in = built_in_levels(di, &settings);
                let errors = parallel(&trimmed, |(capture, trim)| {
                    error(di, capture, *trim, &settings, &built_in)
                });
                println!("{}", Summary::line(&id, &errors));
                // A silent render has no level: its error is NaN.
                assert!(errors.iter().all(|x| x.is_finite()), "{id}: {errors:?}");
                let summary = Summary::of(&errors).expect("generated responses");
                (id, summary.median)
            })
            .collect();
        // Asked of every median, so that NaN fails.
        assert!(
            medians.iter().all(|(_, x)| x.abs() <= 2.5),
            "over 2.5 dB from the built-in cabinet: {medians:?}"
        );
    }
}
