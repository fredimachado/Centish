//! Impulse responses through the whole plugin: its state, controller and processing.

use plugin::{BUILT_IN, Capture, Ir, PluginController, PluginProcessor, match_trim};
use soundor::NativeMethods;
use soundor::RestoreReport;
use soundor::json::from_json;
use soundor::testing::{
    CountingAllocator, Status, TestController, TestProcessor, count_allocations,
};
use soundor::types::{IrResult, IrSide};

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

type Plugin = TestProcessor<PluginProcessor>;

/// What `irPlayback` says of a voice's response, as soundor.config.ts has it.
const FADING: u32 = 1;
const WAITING: u32 = 2;
const DAMAGED: u32 = 4;

/// The rates hosts use, then a pulled-down one and one that is no `f32`.
const RATES: [f64; 8] = [
    44_100.,
    48_000.,
    88_200.,
    96_000.,
    176_400.,
    192_000.,
    47_952.,
    44_055.944_055_944_06,
];

/// Runs `test`'s scenario in a process of its own for each case: the rates the
/// controller prepares for are what the whole process was prepared at, which
/// the other tests here add to.
fn alone<T>(test: &str, cases: &[T], scenario: impl Fn(&T)) {
    const CASE: &str = "CENTISH_TEST_CASE";
    if let Ok(case) = std::env::var(CASE) {
        return scenario(&cases[case.parse::<usize>().unwrap()]);
    }
    for case in 0..cases.len() {
        let run = std::process::Command::new(std::env::current_exe().unwrap())
            .args([test, "--exact", "--nocapture"])
            .env(CASE, case.to_string())
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&run.stdout);
        assert!(
            // A name that matches no test would succeed too.
            run.status.success() && said.contains("1 passed"),
            "case {case}: {said}{}",
            String::from_utf8_lossy(&run.stderr)
        );
    }
}

fn noise(length: usize, mut seed: u32) -> impl Iterator<Item = f32> {
    (0..length).map(move |_| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        seed as f32 / u32::MAX as f32 * 2. - 1.
    })
}

/// A response like a cabinet's: a quick onset, then a decaying tail.
fn cabinet(rate: u32, seconds: f32, seed: u32) -> Ir {
    let length = (rate as f32 * seconds) as usize;
    let samples = noise(length, seed)
        .enumerate()
        // About the built-in cabinet's level.
        .map(|(i, x)| 0.08 * x * (-7. * i as f32 / length as f32).exp())
        .collect();
    ir(rate, samples)
}

fn ir(rate: u32, samples: Vec<f32>) -> Ir {
    Ir {
        name: "Test".into(),
        rate,
        samples,
        truncated: false,
    }
}

fn guitar(rate: f64, frames: usize) -> Vec<f32> {
    (0..frames)
        .map(|i| {
            let t = i as f32 * std::f32::consts::TAU / rate as f32;
            0.09 * (110. * t).sin() + 0.07 * (165. * t).sin() + 0.05 * (330. * t).sin()
        })
        .collect()
}

/// A plugin whose host set this state before it activated it, as a DAW does.
struct Session<'a> {
    left: Option<&'a Ir>,
    right: Option<&'a Ir>,
    /// Left and right, in tenths of a dB.
    trims: [i16; 2],
    linked: bool,
    stereo: bool,
    double: bool,
    cab: bool,
    rate: f64,
    block: usize,
}

const EMPTY: Session = Session {
    left: None,
    right: None,
    trims: [0; 2],
    linked: true,
    stereo: false,
    double: false,
    cab: true,
    rate: 48_000.,
    block: 512,
};

impl Session<'_> {
    fn open(&self) -> Plugin {
        let mut plugin = TestProcessor::<PluginProcessor>::new()
            .named_layout("guitar")
            .sample_rate(self.rate)
            .block_size(self.block)
            .parameter("double", f64::from(u8::from(self.double)))
            .parameter("cab", f64::from(u8::from(self.cab)))
            .build();
        self.set(&mut plugin);
        assert_eq!(plugin.prepare(self.rate, self.block), Status::Ok);
        plugin
    }

    fn render(&self) -> Vec<Vec<f32>> {
        self.open().process(&[guitar(self.rate, 12_000)])
    }

    fn set(&self, plugin: &mut Plugin) {
        let words = |ir: Option<&Ir>| ir.map(Ir::to_words).unwrap_or_default();
        let state = plugin.state_mut();
        assert!(state.ir_left.set(&words(self.left)));
        assert!(state.ir_right.set(&words(self.right)));
        [state.ir_left_trim, state.ir_right_trim] = self.trims;
        state.ir_linked = self.linked;
        state.ir_stereo = self.stereo;
    }
}

/// Gives the controller's state to the processing, as the runtime does.
fn publish(controller: &TestController<PluginController>, plugin: &mut Plugin) {
    let words = |name| from_json::<Vec<u32>>(&controller.host().state_json(name)).unwrap();
    let state = plugin.state_mut();
    assert!(state.ir_left.set(&words("irLeft")) && state.ir_right.set(&words("irRight")));
    let trim = |name| from_json(&controller.host().state_json(name)).unwrap();
    [state.ir_left_trim, state.ir_right_trim] = ["irLeftTrim", "irRightTrim"].map(trim);
    let flag = |name| from_json(&controller.host().state_json(name)).unwrap();
    [state.ir_linked, state.ir_stereo] = ["irLinked", "irStereo"].map(flag);
}

/// Trims in the session the host gives the controller, left and right.
fn hold_trims(controller: &TestController<PluginController>, trims: [i16; 2]) {
    for (field, trim) in ["irLeftTrim", "irRightTrim"].into_iter().zip(trims) {
        controller.host().set_state_json(field, &trim.to_string());
    }
}

/// Whether the two responses in that session are one file's channels.
fn hold_stereo(controller: &TestController<PluginController>, stereo: bool) {
    let stereo = if stereo { "true" } else { "false" };
    controller.host().set_state_json("irStereo", stereo);
}

/// The session the host gives the controller, before it is told so.
fn hold(controller: &TestController<PluginController>, left: &[u32], right: &[u32], linked: bool) {
    let host = controller.host();
    host.set_state_json("irLeft", &format!("{left:?}"));
    host.set_state_json("irRight", &format!("{right:?}"));
    host.set_state_json("irLinked", if linked { "true" } else { "false" });
}

/// A whole restore, the controller's part before the processing's.
fn restore(
    controller: &TestController<PluginController>,
    plugin: &mut Plugin,
    left: &[u32],
    right: &[u32],
    linked: bool,
) {
    hold(controller, left, right, linked);
    controller.restored(&RestoreReport::default());
    publish(controller, plugin);
}

/// This response's words with one sample changed, and its id kept.
fn damaged(ir: &Ir) -> Vec<u32> {
    let mut words = ir.to_words();
    words[500] ^= 1;
    words
}

/// Seconds until a change of cabinet is over: the fade, then how long the
/// output's compressor remembers the old one.
const SETTLED: f64 = 0.4;

/// A plugin mid-note, and the same note through any session from its start.
struct Note {
    plugin: Plugin,
    rate: f64,
    input: Vec<f32>,
    played: usize,
}

impl Note {
    fn new(session: &Session) -> Self {
        Self {
            plugin: session.open(),
            rate: session.rate,
            input: guitar(session.rate, (5. * session.rate) as usize),
            played: 0,
        }
    }

    /// Plays on for so many seconds.
    fn play(&mut self, seconds: f64) -> Vec<Vec<f32>> {
        let start = self.played;
        self.played += (seconds * self.rate) as usize;
        self.plugin.process(&[&self.input[start..self.played]])
    }

    /// How far, on each side, the last 10 ms of `played` are from `session`.
    fn off(&self, played: &[Vec<f32>], session: &Session) -> [f32; 2] {
        let wanted = session.open().process(&[&self.input[..self.played]]);
        let last = self.rate as usize / 100;
        [0, 1].map(|side| {
            let (y, wanted) = (&played[side], &wanted[side]);
            worst(&y[y.len() - last..], &wanted[wanted.len() - last..])
        })
    }

    fn plays(&self, played: &[Vec<f32>], session: &Session) -> bool {
        let off = self.off(played, session);
        println!("off {off:?}");
        off.into_iter().all(|off| off < 1e-4)
    }

    /// What the plugin says it plays.
    fn playback(&self) -> Vec<u32> {
        self.plugin.stream_buffer("irPlayback").unwrap()
    }
}

/// Gives the processing one side's kernels alone.
fn deliver(controller: &TestController<PluginController>, side: usize, ir: &Ir) {
    let kernels = ir.kernels(&[48_000.]);
    controller.task(|ctx| {
        let resources = ctx.processor.resources();
        let sides = [resources.ir_left_kernel, resources.ir_right_kernel];
        sides[side].publish(kernels);
    });
}

/// A pair playing in blocks of 64, and the same one left as it is beside it.
struct Pair {
    note: Note,
    controller: TestController<PluginController>,
    steady: Plugin,
    /// The left's and the right's response in every session so far.
    sessions: Vec<[u32; 2]>,
    /// The sound is no longer the steady one's.
    changed: bool,
}

impl Pair {
    const BLOCK: usize = 64;

    fn new([left, right]: &[Ir; 2], double: bool) -> Self {
        let session = Session {
            left: Some(left),
            right: Some(right),
            linked: false,
            stereo: true,
            double,
            block: Self::BLOCK,
            ..EMPTY
        };
        let note = Note::new(&session);
        Self {
            controller: TestController::for_processor(&note.plugin),
            note,
            steady: session.open(),
            sessions: vec![[left.id(), right.id()]],
            changed: false,
        }
    }

    /// Changes the session, whose responses' kernels are still to come.
    fn ask(&mut self, words: [&[u32]; 2], trim: i16, linked: bool, stereo: bool) {
        let [left, right] = words;
        hold(&self.controller, left, right, linked);
        hold_trims(&self.controller, [trim; 2]);
        hold_stereo(&self.controller, stereo);
        publish(&self.controller, &mut self.note.plugin);
        let id = |words: &[u32]| Ir::from_words(words).map_or(0, |ir| ir.id());
        let right = if linked { left } else { right };
        self.sessions.push([left, right].map(id));
    }

    fn ask_pair(&mut self, irs: &[Ir; 2], trim: i16) {
        let [left, right] = irs.each_ref().map(Ir::to_words);
        self.ask([&left, &right], trim, false, true);
    }

    fn deliver(&self, side: usize, ir: &Ir) {
        deliver(&self.controller, side, ir);
    }

    fn double(&mut self, on: bool) {
        for plugin in [&mut self.note.plugin, &mut self.steady] {
            plugin.set_parameter("double", f64::from(u8::from(on)));
        }
    }

    /// Plays one block, and says how it sounds.
    fn block(&mut self) -> Vec<Vec<f32>> {
        let input = &self.note.input[self.note.played..][..Self::BLOCK];
        self.note.played += Self::BLOCK;
        self.steady.process(&[input]);
        self.note.plugin.process(&[input])
    }

    /// Plays so many blocks, none of them with two sessions' responses side by
    /// side, and says what plays in the last.
    fn play(&mut self, blocks: usize) -> Vec<u32> {
        for _ in 0..blocks {
            let input = &self.note.input[self.note.played..][..Self::BLOCK];
            self.note.played += Self::BLOCK;
            let y = self.note.plugin.process(&[input]);
            let steady = self.steady.process(&[input]);
            let playing = self.note.playback();
            assert!(
                self.sessions.contains(&[playing[0], playing[1]]),
                "{playing:?} of {:?}",
                self.sessions
            );
            if !self.changed {
                assert_eq!(y[0] != steady[0], y[1] != steady[1], "one side alone");
                self.changed = y != steady;
            }
        }
        self.note.playback()
    }

    /// Whether it settles into `irs`, each at `trim`.
    fn becomes(&mut self, irs: [Option<&Ir>; 2], trim: i16) -> bool {
        let y = self.note.play(2. * SETTLED);
        let [left, right] = irs;
        let wanted = Session {
            left,
            right,
            trims: [trim; 2],
            linked: false,
            double: true,
            block: Self::BLOCK,
            ..EMPTY
        };
        self.note.plays(&y, &wanted)
    }
}

/// A file of these channels, at the first one's rate.
fn wav(channels: &[&Ir]) -> Vec<u8> {
    let mut file = std::io::Cursor::new(vec![]);
    let spec = hound::WavSpec {
        channels: channels.len() as u16,
        sample_rate: channels[0].rate,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::new(&mut file, spec).unwrap();
    for frame in 0..channels[0].samples.len() {
        for ir in channels {
            writer.write_sample(ir.samples[frame]).unwrap();
        }
    }
    writer.finalize().unwrap();
    file.into_inner()
}

/// What the editor gets for this file.
fn import(controller: &TestController<PluginController>, linked: bool, wav: Vec<u8>) -> IrResult {
    let context = controller.async_context();
    let load = PluginController::load_ir(context, IrSide::Left, linked, "Test".into(), wav);
    controller.block_on(load).unwrap()
}

fn load(controller: &TestController<PluginController>, side: IrSide, ir: &Ir) {
    let done = import(controller, true, wav(&[ir]));
    assert!(done.loaded, "{}", done.error);
    // As the editor does.
    set_field(controller, side, &done.state);
}

fn set_field(controller: &TestController<PluginController>, side: IrSide, words: &[u32]) {
    let field = match side {
        IrSide::Left => "irLeft",
        IrSide::Right => "irRight",
    };
    let host = controller.host();
    host.set_state_json(field, &format!("{words:?}"));
    controller.task(|ctx| PluginController::sync_irs(ctx, 0.));
}

fn link(controller: &TestController<PluginController>, linked: bool) {
    let host = controller.host();
    host.set_state_json("irLinked", if linked { "true" } else { "false" });
    controller.task(|ctx| PluginController::sync_irs(ctx, 0.));
}

fn worst(a: &[f32], b: &[f32]) -> f32 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .zip(b)
        .fold(0., |worst, (a, b)| worst.max((a - b).abs()))
}

fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0., |peak, x| peak.max(x.abs()))
}

/// What 0.11.0 rendered before responses existed: `built-in-cabinet.json`
/// holds every 48th frame, left and right.
#[test]
fn the_built_in_cabinet_still_sounds_as_released() {
    // In double precision, as the released render's input was made.
    let input: Vec<f32> = (0..14_400)
        .map(|i| {
            let t = f64::from(i) * std::f64::consts::TAU / 48_000.;
            (0.09 * (110. * t).sin() + 0.07 * (165. * t).sin() + 0.05 * (330. * t).sin()) as f32
        })
        .collect();
    let y = TestProcessor::<PluginProcessor>::new()
        .named_layout("guitar")
        .parameter("double", 1.)
        .build()
        .process(&[&input]);
    // Bit for bit the same with trims, a link or a pair, and nothing for them to act on.
    for (linked, stereo) in [(true, false), (false, false), (true, true), (false, true)] {
        let mut plugin = Session {
            trims: [-360, 120],
            linked,
            stereo,
            double: true,
            ..EMPTY
        }
        .open();
        let case = format!("linked {linked}, stereo {stereo}");
        assert_eq!(plugin.process(&[&input]), y, "{case}");
        [
            plugin.state_mut().ir_left_trim,
            plugin.state_mut().ir_right_trim,
        ] = [120, i16::MIN];
        plugin.reset();
        assert_eq!(plugin.process(&[&input]), y, "{case}");
    }
    let text = include_str!("built-in-cabinet.json").replace(['[', ']'], "");
    let released: Vec<f32> = text.split(',').map(|x| x.trim().parse().unwrap()).collect();
    assert_eq!(released.len(), 600);
    for (i, pair) in released.as_chunks::<2>().0.iter().enumerate() {
        for side in 0..2 {
            let off = (y[side][48 * i] - pair[side]).abs();
            // Room for another platform's sine and rounding.
            assert!(off < 1e-5, "frame {}, side {side}: {off}", 48 * i);
        }
    }
}

/// A unit impulse is the amp without a cabinet, from the first sample.
#[test]
fn zero_db_is_unity() {
    let unit = ir(48_000, vec![1.]);
    for double in [false, true] {
        for linked in [false, true] {
            let loaded = |trims| {
                Session {
                    left: Some(&unit),
                    right: Some(&unit),
                    trims,
                    linked,
                    double,
                    ..EMPTY
                }
                .render()
            };
            let off = Session {
                double,
                cab: false,
                ..EMPTY
            }
            .render();
            let case = format!("double {double}, linked {linked}");
            assert_eq!(loaded([0, 0]), off, "{case}");
            // The left alone, or both of one trim. Turned down it is not the same.
            let y = loaded([-60, 0]);
            assert!(worst(&y[0], &off[0]) > 0.01, "{case}");
            assert_eq!(y[1] == off[1], double && !linked, "{case}");
        }
    }
}

/// `ir` as a file recorded at this many times its level.
fn scaled(ir: &Ir, gain: f64) -> Ir {
    let samples = ir.samples.iter().map(|x| (f64::from(*x) * gain) as f32);
    Ir {
        samples: samples.collect(),
        ..ir.clone()
    }
}

#[test]
fn a_saved_trim_is_heard_from_the_first_sample() {
    let (a, b) = (cabinet(48_000, 0.05, 1), cabinet(44_100, 0.08, 2));
    // -6 dB and +12 dB.
    let (quieter, louder) = (scaled(&a, 0.501_187_23), scaled(&b, 3.981_071_7));
    for rate in [48_000., 96_000.] {
        for linked in [false, true] {
            let session = Session {
                left: Some(&a),
                right: Some(&b),
                trims: [-60, 120],
                linked,
                double: true,
                rate,
                ..EMPTY
            };
            let wanted = Session {
                left: Some(&quieter),
                right: Some(&louder),
                trims: [0; 2],
                ..session
            };
            let (y, wanted) = (session.render(), wanted.render());
            for side in [0, 1] {
                let off = worst(&y[side], &wanted[side]);
                assert!(off < 1e-5, "{rate} Hz, linked {linked}, side {side}: {off}");
            }
        }
    }
}

#[test]
fn a_trim_out_of_range_plays_as_recorded() {
    let cab = cabinet(48_000, 0.05, 1);
    let render = |trim| {
        Session {
            left: Some(&cab),
            right: Some(&cab),
            trims: [trim; 2],
            linked: false,
            double: true,
            ..EMPTY
        }
        .render()
    };
    let recorded = render(0);
    for trim in [-361, 121, 3_000, i16::MIN, i16::MAX] {
        assert_eq!(render(trim), recorded, "{trim}");
    }
    for trim in [-360, 120] {
        assert_ne!(render(trim), recorded, "{trim}");
    }
}

#[test]
fn trims_follow_the_session_while_playing() {
    alone("trims_follow_the_session_while_playing", &[()], |()| {
        let (a, b) = (cabinet(48_000, 0.1, 1), cabinet(44_100, 0.1, 2));
        let empty = Session {
            double: true,
            ..EMPTY
        };
        let mut note = Note::new(&empty);
        let controller = TestController::<PluginController>::for_processor(&note.plugin);
        // Restored with their trims, only the trims changed, then the link.
        for (trims, linked) in [
            ([-60, 40], false),
            ([-60, -200], false),
            ([30, -200], false),
            ([30, -200], true),
            ([-90, -200], true),
            ([-90, 0], false),
        ] {
            hold_trims(&controller, trims);
            restore(
                &controller,
                &mut note.plugin,
                &a.to_words(),
                &b.to_words(),
                linked,
            );
            // The compressor takes longer to forget a change as large as these.
            let y = note.play(2. * SETTLED);
            let wanted = Session {
                left: Some(&a),
                right: Some(&b),
                trims,
                linked,
                ..empty
            };
            assert!(note.plays(&y, &wanted), "{trims:?}, linked {linked}");
        }
    });
}

#[test]
fn double_wakes_at_the_trim_changed_meanwhile() {
    let (a, b) = (cabinet(48_000, 0.1, 1), cabinet(48_000, 0.1, 2));
    let asleep = |trims| {
        let mut plugin = Session {
            left: Some(&a),
            right: Some(&b),
            trims,
            linked: false,
            ..EMPTY
        }
        .open();
        plugin.process(&[guitar(48_000., 4_800)]);
        plugin
    };
    let (mut always, mut late) = (asleep([0, -120]), asleep([0, 60]));
    late.state_mut().ir_right_trim = -120;
    for plugin in [&mut always, &mut late] {
        plugin.set_parameter("double", 1.);
    }
    let input = [guitar(48_000., 9_600)];
    assert_eq!(late.process(&input), always.process(&input));
}

#[test]
fn responses_play_at_every_rate_and_block_size_without_latency() {
    let cab = cabinet(48_000, 0.1, 1);
    for rate in [
        44_100., 48_000., 88_200., 96_000., 176_400., 192_000., 47_952.,
    ] {
        let open = |block| {
            Session {
                left: Some(&cab),
                double: true,
                rate,
                block,
                ..EMPTY
            }
            .render()
        };
        let whole = open(4_096);
        assert!(peak(&whole[0]) > 0.01, "{rate}");
        assert!(
            whole
                .iter()
                .flatten()
                .all(|x| x.is_finite() && x.abs() < 1.)
        );
        for block in [1, 37, 128, 1_024] {
            assert!(open(block) == whole, "{rate} Hz in blocks of {block}");
        }
    }
}

#[test]
fn the_longest_response_plays_at_every_rate() {
    for from in [8_000, 44_100, 192_000] {
        let cab = cabinet(from, 0.2, 1);
        for rate in [44_100., 48_000., 88_200., 96_000., 176_400., 192_000.] {
            let session = Session { rate, ..EMPTY };
            let loaded = Session {
                left: Some(&cab),
                ..session
            };
            // Refused, it would leave the built-in cabinet playing.
            let off = worst(&loaded.render()[0], &session.render()[0]);
            assert!(off > 0.01, "{from} to {rate}");
        }
    }
}

#[test]
fn each_side_plays_its_own_response_and_linked_sides_share_the_left() {
    let (a, b) = (cabinet(48_000, 0.05, 1), cabinet(44_100, 0.08, 2));
    let render = |left, right, linked| {
        Session {
            left,
            right,
            linked,
            double: true,
            ..EMPTY
        }
        .render()
    };
    let both_built_in = render(None, None, false);
    let left_only = render(Some(&a), None, false);
    let right_only = render(None, Some(&b), false);
    let apart = render(Some(&a), Some(&b), false);
    // Bit for bit: neither side hears what the other has loaded.
    assert_eq!(left_only[1], both_built_in[1]);
    assert_eq!(right_only[0], both_built_in[0]);
    assert_eq!(apart[0], left_only[0]);
    assert_eq!(apart[1], right_only[1]);
    assert!(worst(&apart[0], &both_built_in[0]) > 0.01);
    assert!(worst(&apart[1], &both_built_in[1]) > 0.01);
    // Linked, the stored right response is not heard.
    assert_eq!(
        render(Some(&a), Some(&b), true),
        render(Some(&a), None, true)
    );
    assert_eq!(
        render(Some(&a), Some(&b), true),
        render(Some(&a), Some(&a), false)
    );
}

/// Four pairs, and what `irPlayback` says of one with these flags.
fn pairs() -> [[Ir; 2]; 4] {
    [1, 3, 5, 7].map(|seed| [seed, seed + 1].map(|seed| cabinet(48_000, 0.1, seed)))
}

fn ids(pair: &[Ir; 2], left: u32, right: u32) -> Vec<u32> {
    vec![pair[0].id(), pair[1].id(), left, right]
}

#[test]
fn stereo_waits_for_both_destinations() {
    let scenarios = [
        for_both_kernels,
        for_a_fade_on_one_side,
        while_double_is_off,
        before_another_session,
        before_a_link,
    ];
    alone(
        "stereo_waits_for_both_destinations",
        &scenarios,
        |scenario| scenario(),
    );
}

fn for_both_kernels() {
    let [a, b, c, d] = pairs();
    for (early, late) in [(0, 1), (1, 0)] {
        let waiting = |side| u32::from(side == late) * WAITING;
        // One side's kernel is there and the other's is not.
        let mut pair = Pair::new(&a, true);
        pair.play(10);
        pair.ask_pair(&b, -60);
        pair.deliver(early, &b[early]);
        assert_eq!(pair.play(40), ids(&a, waiting(0), waiting(1)));
        assert!(!pair.changed);
        pair.deliver(late, &b[late]);
        assert_eq!(pair.play(1), ids(&b, FADING, FADING));
        assert!(pair.changed);

        // Replaced twice within the fade, which takes 15 blocks: only the last is heard.
        pair.ask_pair(&c, 0);
        pair.deliver(early, &c[early]);
        pair.deliver(late, &c[late]);
        assert_eq!(pair.play(3), ids(&b, FADING, FADING));
        pair.ask_pair(&d, 40);
        pair.deliver(early, &d[early]);
        assert_eq!(pair.play(20)[..2], ids(&b, 0, 0)[..2]);
        pair.deliver(late, &d[late]);
        assert_eq!(pair.play(1), ids(&d, FADING, FADING));
        assert!(pair.becomes(d.each_ref().map(Some), 40));

        // One member is damaged: both wait until that is known, then go on.
        let words = b.each_ref().map(Ir::to_words);
        let mut broken = words.clone();
        broken[late] = damaged(&b[late]);
        pair.ask([&broken[0], &broken[1]], -30, false, true);
        pair.deliver(early, &b[early]);
        assert_eq!(pair.play(20)[..2], ids(&d, 0, 0)[..2]);
        pair.controller.restored(&RestoreReport::default());
        pair.play(1);
        let mut whole = b.each_ref().map(Some);
        whole[late] = None;
        assert!(pair.becomes(whole, -30));
        let mut playing = ids(&b, 0, 0);
        (playing[late], playing[late + 2]) = (0, DAMAGED);
        assert_eq!(pair.note.playback(), playing);
    }
}

/// One side stays and the other fades: the trim moves at once, but another
/// response for the side that stays comes after the fade.
fn for_a_fade_on_one_side() {
    let [a, b, c, _] = pairs();
    for (stays, fades) in [(0, 1), (1, 0)] {
        let mut next = a.clone();
        next[fades] = b[fades].clone();
        let start = || {
            let mut pair = Pair::new(&a, true);
            pair.play(1);
            // Only one side's response is another.
            pair.changed = true;
            pair.ask_pair(&next, 0);
            pair.deliver(fades, &b[fades]);
            pair.play(3);
            pair
        };
        let (mut pair, mut untrimmed) = (start(), start());
        pair.ask_pair(&next, -200);
        let (y, untrimmed) = (pair.block(), untrimmed.block());
        for side in [0, 1] {
            assert_ne!(y[side], untrimmed[side], "side {side}'s trim waits");
        }
        let fading = |side| u32::from(side == fades) * FADING;
        let during = ids(&next, fading(0), fading(1));
        assert_eq!(pair.play(1), during);

        let mut last = next.clone();
        last[stays] = c[stays].clone();
        pair.ask_pair(&last, 20);
        pair.deliver(stays, &c[stays]);
        assert_eq!(pair.play(3), during, "side {stays} left the pair alone");
        let fading = |side| u32::from(side == stays) * FADING;
        assert_eq!(pair.play(10), ids(&last, fading(0), fading(1)));
        assert!(pair.becomes(last.each_ref().map(Some), 20));
    }
}

fn while_double_is_off() {
    let [a, b, c, _] = pairs();
    for (early, late) in [(0, 1), (1, 0)] {
        let waiting = |side| u32::from(side == late) * WAITING;
        // While Double is off nobody hears the right, and it could change at once.
        let mut pair = Pair::new(&a, true);
        pair.double(false);
        pair.play(200);
        pair.ask_pair(&b, -60);
        pair.deliver(early, &b[early]);
        assert_eq!(pair.play(5), ids(&a, waiting(0), waiting(1)));
        pair.deliver(late, &b[late]);
        assert_eq!(pair.play(1), ids(&b, FADING, 0));
        // The left is still changing as another comes and Double wakes.
        pair.ask_pair(&c, 20);
        pair.deliver(early, &c[early]);
        pair.deliver(late, &c[late]);
        assert_eq!(pair.play(1), ids(&b, FADING, 0));
        pair.double(true);
        assert_eq!(pair.play(3), ids(&b, FADING, 0));
        assert_eq!(pair.play(15), ids(&c, FADING, FADING));
        assert!(pair.becomes(c.each_ref().map(Some), 20));
    }

    // The right falls asleep in a fade, which stops there while the next pair
    // waits for the left's. That comes all the same, whether or not it leaves
    // the right as it is.
    for next in [[&c[0], &b[1]], [&c[0], &c[1]]] {
        let mut pair = Pair::new(&a, true);
        pair.play(1);
        // Double takes 52 blocks to go, and a fade 15.
        pair.double(false);
        pair.play(45);
        pair.ask_pair(&b, 0);
        pair.deliver(0, &b[0]);
        pair.deliver(1, &b[1]);
        assert_eq!(pair.play(1), ids(&b, FADING, FADING));
        let next = next.map(Ir::clone);
        pair.ask_pair(&next, 0);
        pair.deliver(0, &next[0]);
        pair.deliver(1, &next[1]);
        assert_eq!(pair.play(10), ids(&b, FADING, FADING));
        assert_eq!(pair.play(10), ids(&next, FADING, 0));
    }
}

fn before_another_session() {
    let [a, b, c, d] = pairs();
    for (early, late) in [(0, 1), (1, 0)] {
        let waiting = |side| u32::from(side == late) * WAITING;
        // Another session's separate responses replace a pair together, and
        // then each other one by one.
        let mut pair = Pair::new(&a, true);
        let words = |left: &Ir, right: &Ir| [left.to_words(), right.to_words()];
        let ask = |pair: &mut Pair, left, right| {
            let [left, right] = words(left, right);
            pair.ask([&left, &right], 0, false, false);
        };
        ask(&mut pair, &b[0], &c[1]);
        pair.deliver(early, [&b[0], &c[1]][early]);
        assert_eq!(pair.play(20), ids(&a, waiting(0), waiting(1)));
        pair.deliver(late, [&b[0], &c[1]][late]);
        assert_eq!(pair.play(1)[..2], [b[0].id(), c[1].id()]);
        pair.play(20);
        ask(&mut pair, &d[0], &d[1]);
        pair.deliver(early, &d[early]);
        let mut half = [b[0].id(), c[1].id()];
        half[early] = d[early].id();
        pair.sessions.push(half);
        assert_eq!(pair.play(1)[..2], half);
    }
}

fn before_a_link() {
    let [a, b, c, d] = pairs();
    // Linked, both sides leave a pair for the left's response, the right
    // one asleep and the left one still fading.
    let mut pair = Pair::new(&a, true);
    pair.double(false);
    pair.play(200);
    pair.ask_pair(&b, 0);
    pair.deliver(0, &b[0]);
    pair.deliver(1, &b[1]);
    pair.play(1);
    pair.ask([&c[0].to_words(), &c[1].to_words()], 0, true, true);
    pair.deliver(0, &c[0]);
    pair.double(true);
    assert_eq!(pair.play(3), ids(&b, FADING, 0));
    pair.play(15);
    assert!(pair.becomes([Some(&c[0]), Some(&c[0])], 0));
    // Linked sides are no pair, though the session calls them one as well.
    pair.ask([&d[0].to_words(), &d[1].to_words()], 0, false, false);
    pair.deliver(0, &d[0]);
    pair.sessions.push([d[0].id(), c[0].id()]);
    assert_eq!(pair.play(1), [d[0].id(), c[0].id(), FADING, WAITING]);
}

/// What a session cannot mean plays as the nearest that it can, from the first
/// sample and when it is restored while playing.
#[test]
fn routing_repairs_invalid_saved_combinations() {
    alone("routing_repairs_invalid_saved_combinations", &[()], |()| {
        let (a, b) = (cabinet(48_000, 0.1, 1), cabinet(44_100, 0.1, 2));
        let [left, right] = [&a, &b].map(Ir::to_words);
        let broken = [&a, &b].map(damaged);
        let none: &[u32] = &[];
        let both = [Some(&a), Some(&b)];
        const LINKED: [bool; 2] = [true, false];
        const APART: [bool; 2] = [false, false];
        const PAIR: [bool; 2] = [false, true];
        const LINKED_PAIR: [bool; 2] = [true, true];
        // The words, trims, link and pair saved, then what plays at which trims.
        type Row<'a> = (
            [&'a [u32]; 2],
            [i16; 2],
            [bool; 2],
            [Option<&'a Ir>; 2],
            [i16; 2],
        );
        let rows: [Row; 15] = [
            ([&left, &right], [-60, 90], LINKED, [Some(&a); 2], [-60; 2]),
            (
                [&left, &right],
                [-60, 90],
                LINKED_PAIR,
                [Some(&a); 2],
                [-60; 2],
            ),
            (
                [&broken[0], &right],
                [-60, 90],
                LINKED_PAIR,
                [None; 2],
                [0; 2],
            ),
            ([none, &right], [-60, 90], LINKED_PAIR, [None; 2], [0; 2]),
            ([&left, &right], [-60, 90], PAIR, both, [-60; 2]),
            ([&left, &left], [-60, 90], PAIR, [Some(&a); 2], [-60; 2]),
            ([&left, &right], [3_000, 90], PAIR, both, [0; 2]),
            ([&left, &right], [-60, i16::MIN], PAIR, both, [-60; 2]),
            (
                [&left, &broken[1]],
                [-60, 90],
                PAIR,
                [Some(&a), None],
                [-60; 2],
            ),
            (
                [&broken[0], &right],
                [-60, 90],
                PAIR,
                [None, Some(&b)],
                [-60; 2],
            ),
            ([&left, none], [-60, 90], PAIR, [Some(&a), None], [-60; 2]),
            ([none, &right], [-60, 90], PAIR, [None, Some(&b)], [-60; 2]),
            ([&broken[0], &broken[1]], [-60, 90], PAIR, [None; 2], [0; 2]),
            (
                [&broken[0], &right],
                [-60, 90],
                APART,
                [None, Some(&b)],
                [0, 90],
            ),
            ([&left, &right], [-361, 90], APART, both, [0, 90]),
        ];
        for (row, (words, trims, [linked, stereo], [left, right], heard)) in
            rows.into_iter().enumerate()
        {
            let empty = Session {
                double: true,
                ..EMPTY
            };
            let wanted = Session {
                left,
                right,
                trims: heard,
                linked: false,
                ..empty
            };
            let mut note = Note::new(&empty);
            let controller = TestController::<PluginController>::for_processor(&note.plugin);
            note.play(0.1);
            hold_trims(&controller, trims);
            hold_stereo(&controller, stereo);
            restore(&controller, &mut note.plugin, words[0], words[1], linked);
            let y = note.play(2. * SETTLED);
            assert!(note.plays(&y, &wanted), "row {row}, while playing");
            let id = |ir: Option<&Ir>| ir.map_or(0, Ir::id);
            let damaged = |side: usize| {
                let words = words[if linked { 0 } else { side }];
                u32::from(!words.is_empty() && Ir::from_words(words).is_none()) * DAMAGED
            };
            let said = [id(left), id(right), damaged(0), damaged(1)];
            assert_eq!(note.playback(), said, "row {row}");

            assert_eq!(note.plugin.prepare(48_000., 512), Status::Ok);
            let y = note.plugin.process(&[guitar(48_000., 12_000)]);
            assert!(y == wanted.render(), "row {row}, from the first sample");
        }
    });
}

#[test]
fn cab_off_bypasses_loaded_responses_on_both_sides() {
    let (a, b) = (cabinet(48_000, 0.05, 1), cabinet(48_000, 0.08, 2));
    let off = Session {
        double: true,
        cab: false,
        ..EMPTY
    };
    let loaded = Session {
        left: Some(&a),
        right: Some(&b),
        trims: [-60, 120],
        linked: false,
        ..off
    };
    assert_eq!(loaded.render(), off.render());
}

#[test]
fn a_damaged_saved_response_plays_the_built_in_cabinet() {
    let mut plugin = EMPTY.open();
    let mut words = cabinet(48_000, 0.05, 1).to_words();
    words[500] ^= 1;
    assert!(plugin.state_mut().ir_left.set(&words));
    plugin.prepare(48_000., 512);
    assert_eq!(plugin.process(&[guitar(48_000., 12_000)]), EMPTY.render());
}

#[test]
fn a_loaded_response_is_embedded_and_recalled_from_the_first_sample() {
    let (a, b) = (cabinet(48_000, 0.2, 1), cabinet(44_100, 0.15, 2));
    let mut saved = EMPTY.open();
    let controller = TestController::<PluginController>::for_processor(&saved);
    load(&controller, IrSide::Left, &a);
    link(&controller, false);
    load(&controller, IrSide::Right, &b);
    publish(&controller, &mut saved);
    saved.process(&[guitar(48_000., 4_800)]);

    // A new instance gets nothing but the state, and no controller at all.
    let recalled = |rate| {
        let mut plugin = TestProcessor::<PluginProcessor>::new()
            .named_layout("guitar")
            .sample_rate(rate)
            .parameter("double", 1.)
            .build();
        publish(&controller, &mut plugin);
        plugin.prepare(rate, 512);
        plugin.process(&[guitar(rate, 12_000)])
    };
    for rate in [44_100., 48_000., 96_000.] {
        let wanted = Session {
            left: Some(&a),
            right: Some(&b),
            linked: false,
            double: true,
            rate,
            ..EMPTY
        };
        assert_eq!(recalled(rate), wanted.render(), "{rate}");
    }
}

#[test]
fn active_restore_uses_the_prepared_rate() {
    let cases: Vec<_> = RATES
        .into_iter()
        .flat_map(|rate| [(rate, false), (rate, true)])
        .collect();
    alone(
        "active_restore_uses_the_prepared_rate",
        &cases,
        |&(rate, processing_first)| {
            let (a, b) = (cabinet(48_000, 0.2, 1), cabinet(44_100, 0.15, 2));
            let session = Session {
                double: true,
                rate,
                ..EMPTY
            };
            let wanted = Session {
                left: Some(&a),
                right: Some(&b),
                linked: false,
                ..session
            };
            // Activated empty, and silent so far: from the first sample.
            let mut plugin = session.open();
            let controller = TestController::<PluginController>::for_processor(&plugin);
            restore(
                &controller,
                &mut plugin,
                &a.to_words(),
                &b.to_words(),
                false,
            );
            assert!(
                plugin.process(&[guitar(rate, 12_000)]) == wanted.render(),
                "{rate}"
            );

            // Playing, with audio between the two halves of the restore.
            let mut note = Note::new(&session);
            let controller = TestController::<PluginController>::for_processor(&note.plugin);
            note.play(0.1);
            hold(&controller, &a.to_words(), &b.to_words(), false);
            if processing_first {
                publish(&controller, &mut note.plugin);
            } else {
                controller.restored(&RestoreReport::default());
            }
            let y = note.play(0.02);
            assert!(note.plays(&y, &session), "{rate}");
            if processing_first {
                controller.restored(&RestoreReport::default());
            } else {
                publish(&controller, &mut note.plugin);
            }
            let y = note.play(SETTLED);
            assert!(note.plays(&y, &wanted), "{rate}");
        },
    );
}

#[test]
fn same_id_needs_new_rate_coverage() {
    alone("same_id_needs_new_rate_coverage", &[()], |()| {
        let a = cabinet(48_000, 0.1, 1);
        let mut plugin = EMPTY.open();
        let controller = TestController::<PluginController>::for_processor(&plugin);
        restore(&controller, &mut plugin, &a.to_words(), &[], true);
        plugin.process(&[guitar(48_000., 4_800)]);
        // The controller hears of the clearing, or only of what it became.
        for (rate, told) in [(96_000., false), (47_952., true)] {
            hold(&controller, &[], &[], true);
            if told {
                controller.restored(&RestoreReport::default());
            }
            publish(&controller, &mut plugin);
            plugin.prepare(rate, 512);
            restore(&controller, &mut plugin, &a.to_words(), &[], true);
            let wanted = Session {
                left: Some(&a),
                rate,
                ..EMPTY
            };
            assert!(
                plugin.process(&[guitar(rate, 12_000)]) == wanted.render(),
                "{rate}"
            );
        }
    });
}

#[test]
fn instances_share_rates_only() {
    alone("instances_share_rates_only", &[()], |()| {
        let (a, b) = (cabinet(48_000, 0.1, 1), cabinet(44_100, 0.1, 2));
        let at = |rate| Session { rate, ..EMPTY };
        let mut notes = [47_952., 96_000.].map(|rate| Note::new(&at(rate)));
        let controllers =
            [0, 1].map(|i| TestController::<PluginController>::for_processor(&notes[i].plugin));
        // Each its own, then each what the other had.
        for irs in [[&a, &b], [&b, &a]] {
            for i in [0, 1] {
                restore(
                    &controllers[i],
                    &mut notes[i].plugin,
                    &irs[i].to_words(),
                    &[],
                    true,
                );
            }
            for i in [0, 1] {
                let y = notes[i].play(SETTLED);
                let session = |ir| Session {
                    left: Some(ir),
                    ..at(notes[i].rate)
                };
                assert!(notes[i].plays(&y, &session(irs[i])), "instance {i}");
                assert!(!notes[i].plays(&y, &session(irs[1 - i])), "instance {i}");
            }
        }
    });
}

#[test]
fn damaged_same_id_cannot_reuse_audio() {
    alone("damaged_same_id_cannot_reuse_audio", &[()], |()| {
        let a = cabinet(48_000, 0.1, 1);
        let playing = Session {
            left: Some(&a),
            ..EMPTY
        };
        assert_eq!(damaged(&a)[2], a.id());
        assert_eq!(Ir::from_words(&damaged(&a)), None);
        let mut note = Note::new(&EMPTY);
        let controller = TestController::<PluginController>::for_processor(&note.plugin);
        let give = |note: &mut Note, words: &[u32]| {
            restore(&controller, &mut note.plugin, words, &[], true);
            note.play(SETTLED)
        };
        for _ in 0..2 {
            let y = give(&mut note, &a.to_words());
            assert!(note.plays(&y, &playing));
            let y = give(&mut note, &damaged(&a));
            assert!(note.plays(&y, &EMPTY));
        }
        // Its audio was published before, and is not what plays now.
        give(&mut note, &a.to_words());
        give(&mut note, &[]);
        let y = give(&mut note, &damaged(&a));
        assert!(note.plays(&y, &EMPTY));
        let y = give(&mut note, &a.to_words());
        assert!(note.plays(&y, &playing));
    });
}

#[test]
fn playback_reports_the_destination() {
    alone("playback_reports_the_destination", &[()], |()| {
        let [a, b, c] = [1, 2, 3].map(|seed| cabinet(48_000, 0.1, seed));
        let empty = Session {
            double: true,
            block: 64,
            ..EMPTY
        };
        let left = |ir| Session {
            left: Some(ir),
            ..empty
        };
        let mut note = Note::new(&empty);
        let controller = TestController::<PluginController>::for_processor(&note.plugin);
        assert_eq!(note.plugin.stream_buffer::<u32>("irPlayback"), None);
        let y = note.play(0.1);
        assert_eq!(note.playback(), [0, 0, 0, 0]);
        assert!(note.plays(&y, &empty));

        // The state names a response whose kernel is not there yet.
        hold(&controller, &a.to_words(), &[], true);
        publish(&controller, &mut note.plugin);
        let y = note.play(SETTLED);
        assert_eq!(note.playback(), [0, 0, WAITING, WAITING]);
        assert!(note.plays(&y, &empty));
        controller.restored(&RestoreReport::default());
        note.play(0.01);
        assert_eq!(note.playback(), [a.id(), a.id(), FADING, FADING]);
        let y = note.play(SETTLED);
        assert_eq!(note.playback(), [a.id(), a.id(), 0, 0]);
        assert!(note.plays(&y, &left(&a)));

        // Another asked for during a fade comes after it.
        restore(&controller, &mut note.plugin, &b.to_words(), &[], true);
        note.play(0.01);
        restore(&controller, &mut note.plugin, &c.to_words(), &[], true);
        note.play(0.005);
        assert_eq!(note.playback(), [b.id(), b.id(), FADING, FADING]);
        note.play(0.01);
        assert_eq!(note.playback(), [c.id(), c.id(), FADING, FADING]);
        let y = note.play(SETTLED);
        assert_eq!(note.playback(), [c.id(), c.id(), 0, 0]);
        assert!(note.plays(&y, &left(&c)));

        // Rejected on one side, sound on the other.
        restore(
            &controller,
            &mut note.plugin,
            &damaged(&a),
            &b.to_words(),
            false,
        );
        note.play(0.01);
        assert_eq!(note.playback(), [0, b.id(), FADING | DAMAGED, FADING]);
        let y = note.play(SETTLED);
        assert_eq!(note.playback(), [0, b.id(), DAMAGED, 0]);
        let wanted = Session {
            right: Some(&b),
            linked: false,
            ..empty
        };
        assert!(note.plays(&y, &wanted));

        // Too short to hold even an id.
        restore(&controller, &mut note.plugin, &[1], &[], false);
        let y = note.play(SETTLED);
        assert_eq!(note.playback(), [0, 0, DAMAGED, 0]);
        assert!(note.plays(&y, &empty));
        restore(&controller, &mut note.plugin, &[], &[], true);
        note.play(0.01);
        assert_eq!(note.playback(), [0, 0, 0, 0]);
    });
}

#[test]
fn late_worker_cannot_publish() {
    alone("late_worker_cannot_publish", &[()], |()| {
        let [a, b] = [1, 2].map(|seed| cabinet(48_000, 0.1, seed));
        let mut plugin = EMPTY.open();
        let controller = TestController::<PluginController>::for_processor(&plugin);
        hold(&controller, &a.to_words(), &[], true);
        controller.restored(&RestoreReport::default());
        // Decoded after the session changed, and never taken into it.
        let late = import(&controller, true, wav(&[&b]));
        assert_eq!(late.state, {
            let name = "Test".into();
            Ir { name, ..b }.to_words()
        });
        publish(&controller, &mut plugin);
        let wanted = Session {
            left: Some(&a),
            ..EMPTY
        };
        assert!(plugin.process(&[guitar(48_000., 12_000)]) == wanted.render());
    });
}

#[test]
fn a_refused_file_changes_nothing() {
    let plugin = EMPTY.open();
    let controller = TestController::<PluginController>::for_processor(&plugin);
    load(&controller, IrSide::Left, &cabinet(48_000, 0.05, 1));
    let before = controller.host().state_json("irLeft");
    let sample = |x: f32| ir(8_000, vec![x]);
    let (loud, silent) = (sample(1.), sample(0.));
    // So little that nothing is left of it at the rate it is measured at.
    let faint = sample(f32::from_bits(1));
    for (file, why) in [
        (vec![1, 2, 3], "not a readable WAV"),
        (wav(&[&loud, &silent]), "silent"),
        (wav(&[&loud, &loud, &loud]), "Only mono and stereo"),
        (wav(&[&faint]), "no level"),
        (wav(&[&faint, &faint]), "no level"),
    ] {
        let refused = import(&controller, true, file);
        assert!(refused.error.contains(why), "{refused:?}");
        let error = refused.error.clone();
        assert_eq!(
            refused,
            IrResult {
                error,
                ..IrResult::default()
            }
        );
        assert_eq!(controller.host().state_json("irLeft"), before);
    }
}

#[test]
fn an_import_holds_its_channels_and_one_trim() {
    let controller = TestController::<PluginController>::new();
    let (left, right) = (cabinet(48_000, 0.15, 1), cabinet(48_000, 0.15, 2));
    let right = scaled(&right, 0.3);
    let trim = |capture: Capture| match_trim(&capture, &BUILT_IN).unwrap().tenths;
    let one = IrResult {
        loaded: true,
        state: left.to_words(),
        trim: trim(Capture::Mono(left.clone())),
        ..IrResult::default()
    };
    let left_only = IrResult {
        stereo: true,
        ..one.clone()
    };
    let both = IrResult {
        right: right.to_words(),
        trim: trim(Capture::Stereo {
            left: left.clone(),
            right: right.clone(),
        }),
        ..left_only.clone()
    };
    assert_ne!(both.trim, one.trim);
    for (channels, linked, wanted) in [
        (&[&left][..], true, &one),
        (&[&left], false, &one),
        (&[&left, &right], true, &both),
        (&[&left, &right], false, &left_only),
    ] {
        let got = import(&controller, linked, wav(channels));
        assert!(&got == wanted, "{} channels, {linked}", channels.len());
    }

    let long = cabinet(48_000, 0.3, 3);
    assert!(import(&controller, true, wav(&[&long])).truncated);
    for (gain, trim) in [(1e-4, 120), (300., -360)] {
        let far = import(&controller, true, wav(&[&scaled(&left, gain)]));
        assert_eq!((far.trim, far.clamped), (trim, true), "{gain}");
    }
}

#[test]
fn undo_and_clear_need_only_the_state_and_a_sync() {
    alone(
        "undo_and_clear_need_only_the_state_and_a_sync",
        &[()],
        |()| {
            let (a, b) = (cabinet(48_000, 0.1, 1), cabinet(48_000, 0.1, 2));
            let mut plugin = EMPTY.open();
            let controller = TestController::<PluginController>::for_processor(&plugin);
            load(&controller, IrSide::Left, &a);
            let first = controller.host().state_json("irLeft");
            load(&controller, IrSide::Left, &b);
            // The runtime's undo puts the old value back without the controller.
            controller.host().set_state_json("irLeft", &first);
            controller.task(|ctx| PluginController::sync_irs(ctx, 0.));
            publish(&controller, &mut plugin);
            let wanted = Session {
                left: Some(&a),
                ..EMPTY
            };
            assert_eq!(plugin.process(&[guitar(48_000., 12_000)]), wanted.render());

            set_field(&controller, IrSide::Left, &[]);
            publish(&controller, &mut plugin);
            plugin.reset();
            assert_eq!(plugin.process(&[guitar(48_000., 12_000)]), EMPTY.render());
        },
    );
}

#[test]
fn switching_while_playing_is_smooth_and_allocates_nothing() {
    let sides = [cabinet(48_000, 0.2, 1), cabinet(44_100, 0.1, 2)];
    let steepest = |x: &[f32]| x.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0., f32::max);
    // What the steady cabinets do by themselves, after the attack.
    let steady = [None, Some(&sides[0]), Some(&sides[1])]
        .map(|left| {
            let y = Session {
                left,
                double: true,
                ..EMPTY
            }
            .open()
            .process(&[guitar(48_000., 24_000)]);
            steepest(&y[0][12_000..]).max(steepest(&y[1][12_000..]))
        })
        .into_iter()
        .fold(0., f32::max);
    alone(
        "switching_while_playing_is_smooth_and_allocates_nothing",
        &[1, 64, 511],
        |&block| {
            let mut plugin = Session {
                double: true,
                block,
                ..EMPTY
            }
            .open();
            let controller = TestController::<PluginController>::for_processor(&plugin);
            let input = guitar(48_000., 17 * 4_800);
            let mut parts = input.chunks(4_800);
            plugin.process(&[Vec::<f32>::new()]);
            let mut last = [0.; 2];
            let mut allocations = 0;
            type Act<'a> = Box<dyn Fn() + 'a>;
            let named = sides.each_ref().map(Ir::id);
            let acts: [Act; 17] = [
                Box::new(|| ()),
                Box::new(|| ()),
                Box::new(|| load(&controller, IrSide::Left, &sides[0])),
                // Previewed as far as it goes, back, and once more, when the next
                // response comes in its place.
                Box::new(|| preview(&controller, [3, named[0], named[0]], -360)),
                Box::new(|| preview(&controller, [0; 3], 0)),
                Box::new(|| preview(&controller, [3, named[0], named[0]], -200)),
                Box::new(|| hold_trims(&controller, [-360, -60])),
                // Another response, with a trim of its own.
                Box::new(|| {
                    hold_trims(&controller, [-20, -60]);
                    load(&controller, IrSide::Left, &sides[1]);
                }),
                Box::new(|| link(&controller, false)),
                Box::new(|| hold_trims(&controller, [0, 0])),
                Box::new(|| load(&controller, IrSide::Right, &sides[0])),
                Box::new(|| set_field(&controller, IrSide::Right, &[])),
                Box::new(|| link(&controller, true)),
                Box::new(|| set_field(&controller, IrSide::Left, &[])),
                // Named by the state, with no kernel yet, then with one; then damaged.
                Box::new(|| hold(&controller, &sides[0].to_words(), &[], true)),
                Box::new(|| link(&controller, true)),
                Box::new(|| set_field(&controller, IrSide::Left, &damaged(&sides[0]))),
            ];
            let mut playback = vec![];
            for (step, act) in acts.iter().enumerate() {
                act();
                publish(&controller, &mut plugin);
                let before = plugin.allocations();
                let y = plugin.process(&[parts.next().unwrap()]);
                allocations += plugin.allocations() - before;
                playback.push(plugin.stream_buffer::<u32>("irPlayback").unwrap());
                for (side, y) in y.iter().enumerate() {
                    if step > 1 {
                        let joined: Vec<f32> = [&last[side..=side], y].concat();
                        let found = steepest(&joined);
                        assert!(
                            found < 1.5 * steady,
                            "block {block}, step {step}, side {side}: {found} over {steady}"
                        );
                    }
                    last[side] = y[y.len() - 1];
                }
            }
            assert_eq!(allocations, 0, "block {block}");
            // Waiting, playing and damaged, at the end of each of the last steps.
            let (id, last) = (named[0], &playback[14..]);
            assert_eq!(last, [[0, 0, 2, 2], [id, id, 0, 0], [0, 0, 4, 4]]);
        },
    );
}

#[test]
fn all_transitions_are_realtime_safe() {
    let [a, b, c] = [1, 2, 3].map(|seed| cabinet(48_000, 0.2, seed));
    let block = guitar(48_000., 64);
    alone("all_transitions_are_realtime_safe", &[()], |()| {
        let mut plugin = Session {
            left: Some(&a),
            right: Some(&b),
            trims: [-60, 40],
            linked: false,
            double: true,
            block: 64,
            ..EMPTY
        }
        .open();
        let controller = TestController::<PluginController>::for_processor(&plugin);
        // The controller holds what the plugin was opened with.
        hold(&controller, &a.to_words(), &b.to_words(), false);
        hold_trims(&controller, [-60, 40]);
        controller.restored(&RestoreReport::default());
        // Plays so many blocks, and says what the cabinets play then.
        let play = |plugin: &mut Plugin, what: &str, blocks: usize| {
            let before = plugin.allocations();
            for _ in 0..blocks {
                plugin.process(&[&block]);
            }
            assert_eq!(plugin.allocations() - before, 0, "{what}");
            plugin.stream_buffer::<u32>("irPlayback").unwrap()
        };
        let both = |x: u32, y: u32| [a.id(), b.id(), x, y];
        assert_eq!(play(&mut plugin, "first block", 1), both(0, 0));
        play(&mut plugin, "steady", 20);
        let (status, calls) = count_allocations(|| plugin.reset());
        assert_eq!((status, calls), (Status::Ok, 0), "reset");
        assert_eq!(play(&mut plugin, "first after reset", 1), both(0, 0));

        for trims in [[120, -360], [-360, 120], [0, 0]] {
            hold_trims(&controller, trims);
            publish(&controller, &mut plugin);
            play(&mut plugin, "gains, one ramp into another", 2);
        }
        for whose in [[1, a.id(), 0], [2, 0, b.id()], [1, c.id(), 0], [0; 3]] {
            preview(&controller, whose, -90);
            play(&mut plugin, "a preview", 2);
        }
        preview(&controller, [1, a.id(), 0], 90);
        play(&mut plugin, "a preview that ends by itself", 300);
        preview(&controller, [1, a.id(), 0], 60);
        play(&mut plugin, "a preview another response takes over", 2);
        // Another, its trim moved as it fades in, a third before it is there.
        let change = |plugin: &mut Plugin, ir: &Ir, trim| {
            hold_trims(&controller, [trim, 0]);
            set_field(&controller, IrSide::Left, &ir.to_words());
            publish(&controller, plugin);
        };
        change(&mut plugin, &c, -60);
        assert_eq!(play(&mut plugin, "swap", 2), [c.id(), b.id(), 1, 0]);
        change(&mut plugin, &c, 60);
        assert_eq!(play(&mut plugin, "gain in a fade", 2)[2], 1);
        change(&mut plugin, &b, -30);
        assert_eq!(play(&mut plugin, "replacement in a fade", 2)[0], c.id());
        assert_eq!(play(&mut plugin, "the replacement", 20)[0], b.id());
        set_field(&controller, IrSide::Left, &[]);
        publish(&controller, &mut plugin);
        assert_eq!(play(&mut plugin, "clear", 30), [0, b.id(), 0, 0]);

        plugin.set_parameter("double", 0.);
        play(&mut plugin, "falling asleep", 200);
        hold_trims(&controller, [0, -120]);
        set_field(&controller, IrSide::Right, &a.to_words());
        publish(&controller, &mut plugin);
        // At once: nobody hears it.
        assert_eq!(play(&mut plugin, "asleep", 1), [0, a.id(), 0, 0]);
        plugin.set_parameter("double", 1.);
        play(&mut plugin, "wake", 20);

        hold_stereo(&controller, true);
        let pair = |plugin: &mut Plugin, left: &[u32], right: &[u32], trim| {
            hold_trims(&controller, [trim, 0]);
            hold(&controller, left, right, false);
            publish(&controller, plugin);
        };
        pair(&mut plugin, &a.to_words(), &b.to_words(), -60);
        deliver(&controller, 0, &a);
        assert_eq!(play(&mut plugin, "half a pair", 2), [0, a.id(), 0, WAITING]);
        deliver(&controller, 1, &b);
        assert_eq!(play(&mut plugin, "a pair", 2), both(FADING, FADING));
        pair(&mut plugin, &a.to_words(), &b.to_words(), 60);
        play(&mut plugin, "a pair's gain in its fade", 2);
        pair(&mut plugin, &c.to_words(), &damaged(&a), 30);
        controller.restored(&RestoreReport::default());
        let said = [a.id(), b.id(), FADING, FADING | DAMAGED];
        assert_eq!(play(&mut plugin, "a pair in another's fade", 2), said);
        let said = play(&mut plugin, "a damaged pair", 40);
        assert_eq!(said, [c.id(), 0, 0, DAMAGED]);
        plugin.set_parameter("double", 0.);
        play(&mut plugin, "a pair falling asleep", 200);
        pair(&mut plugin, &a.to_words(), &b.to_words(), 0);
        controller.restored(&RestoreReport::default());
        assert_eq!(play(&mut plugin, "a pair asleep", 1), both(FADING, 0));
        plugin.set_parameter("double", 1.);
        play(&mut plugin, "a pair wakes", 20);
        hold(&controller, &c.to_words(), &[], true);
        controller.restored(&RestoreReport::default());
        publish(&controller, &mut plugin);
        let said = [c.id(), c.id(), FADING, FADING];
        assert_eq!(play(&mut plugin, "a pair linked", 2), said);
    });
}

#[test]
fn double_wakes_with_its_response_and_no_old_tail() {
    let (a, b) = (cabinet(48_000, 0.2, 1), cabinet(48_000, 0.2, 2));
    let mut plugin = Session {
        left: Some(&a),
        right: Some(&b),
        linked: false,
        double: true,
        ..EMPTY
    }
    .open();
    plugin.process(&[guitar(48_000., 12_000)]);
    plugin.set_parameter("double", 0.);
    plugin.process(&[vec![0.; 48_000]]);
    plugin.set_parameter("double", 1.);
    let y = plugin.process(&[vec![0.; 12_000]]);
    assert!(peak(&y[1]) < 1e-3, "{}", peak(&y[1]));
}

#[test]
fn a_changed_sample_rate_prepares_the_same_session_again() {
    let cab = cabinet(48_000, 0.2, 1);
    let session = Session {
        left: Some(&cab),
        ..EMPTY
    };
    let mut plugin = session.open();
    plugin.process(&[guitar(48_000., 5_000)]);
    for rate in [96_000., 44_100., 48_000.] {
        plugin.prepare(rate, 512);
        let wanted = Session { rate, ..session };
        assert_eq!(
            plugin.process(&[guitar(rate, 12_000)]),
            wanted.render(),
            "{rate}"
        );
    }
}

/// Says `previewIrTrim` as the editor does.
fn preview(controller: &TestController<PluginController>, [mask, l, r]: [u32; 3], trim: i16) {
    controller.task(|ctx| PluginController::preview_ir_trim(ctx, mask, l, r, trim));
}

/// A plugin whose trim is previewed, beside one whose session says what should
/// be heard of that: they have to sound the same to the last bit.
struct Twins {
    plugin: Plugin,
    controller: TestController<PluginController>,
    wanted: Plugin,
    input: Vec<f32>,
    played: usize,
}

impl Twins {
    fn new(session: &Session) -> Self {
        let [plugin, mut wanted] = [session.open(), session.open()];
        let controller = TestController::<PluginController>::for_processor(&plugin);
        // The controller of the other is told what is damaged as well.
        let other = TestController::<PluginController>::for_processor(&wanted);
        let words = |ir: Option<&Ir>| ir.map(Ir::to_words).unwrap_or_default();
        let [left, right] = [session.left, session.right].map(words);
        for controller in [&controller, &other] {
            hold(controller, &left, &right, session.linked);
            controller.restored(&RestoreReport::default());
        }
        wanted.process(&[Vec::<f32>::new()]);
        Self {
            plugin,
            controller,
            wanted,
            input: guitar(session.rate, 96_000),
            played: 0,
        }
    }

    fn preview(&self, whose: [u32; 3], trim: i16) {
        preview(&self.controller, whose, trim);
    }

    /// Whether the two sound the same for so many frames.
    fn agree(&mut self, frames: usize) -> bool {
        let input = &self.input[self.played..][..frames];
        self.played += frames;
        self.plugin.process(&[input]) == self.wanted.process(&[input])
    }
}

#[test]
fn preview_only_targets_its_response() {
    let [a, b, c] = [1, 2, 3].map(|seed| cabinet(48_000, 0.05, seed));
    let [x, y, z] = [&a, &b, &c].map(Ir::id);
    let session = |left, right, linked, stereo| Session {
        left,
        right,
        trims: [-20, 35],
        linked,
        stereo,
        double: true,
        block: 64,
        ..EMPTY
    };
    let linked = || session(Some(&a), Some(&b), true, false);
    let alike = || session(Some(&a), Some(&a), false, false);
    let apart = || session(Some(&a), Some(&b), false, false);
    let pair = || session(Some(&a), Some(&b), false, true);
    let built_in = || session(None, None, true, false);
    let half = || session(None, Some(&b), false, false);
    let half_pair = || session(Some(&a), None, false, true);
    let other_half = || session(None, Some(&b), false, true);
    // The session, whose trim is previewed, then the trims that are heard
    // with -150 previewed. A pair's is the left one.
    const BOTH: [i16; 2] = [-150, -150];
    const LEFT: [i16; 2] = [-150, 35];
    const RIGHT: [i16; 2] = [-20, -150];
    const SAVED: [i16; 2] = [-20, 35];
    let rows: [(Session, [u32; 3], [i16; 2]); 32] = [
        (linked(), [3, x, x], BOTH),
        // One of two sides that sound as one, or another response.
        (linked(), [1, x, x], SAVED),
        (linked(), [2, x, x], SAVED),
        (linked(), [3, y, y], SAVED),
        (linked(), [3, x, y], SAVED),
        (linked(), [3, y, x], SAVED),
        // The same response on both, and yet two voices.
        (alike(), [1, x, 0], LEFT),
        (alike(), [2, 0, x], RIGHT),
        (alike(), [3, x, x], SAVED),
        (apart(), [1, x, 0], LEFT),
        (apart(), [2, 0, y], RIGHT),
        (apart(), [1, y, 0], SAVED),
        (apart(), [2, 0, x], SAVED),
        (apart(), [3, x, y], SAVED),
        (pair(), [3, x, y], BOTH),
        (pair(), [1, x, 0], SAVED),
        (pair(), [2, 0, y], SAVED),
        (pair(), [3, y, x], SAVED),
        (pair(), [3, x, z], SAVED),
        // The built-in cabinet has no level, and does not lend its place.
        (built_in(), [3, x, x], SAVED),
        (half(), [1, x, 0], SAVED),
        (half(), [3, x, y], SAVED),
        (half(), [2, 0, y], RIGHT),
        // The one left of a pair, however the editor sees it.
        (half_pair(), [3, x, y], BOTH),
        (half_pair(), [1, x, 0], BOTH),
        (half_pair(), [3, x, 0], BOTH),
        (other_half(), [3, 0, y], BOTH),
        (half_pair(), [2, 0, y], SAVED),
        // What no editor says.
        (linked(), [0, x, x], SAVED),
        (linked(), [4, x, x], SAVED),
        (linked(), [7, x, x], SAVED),
        (built_in(), [3, 0, 0], SAVED),
    ];
    for (row, (session, whose, heard)) in rows.into_iter().enumerate() {
        let mut twins = Twins::new(&session);
        assert!(twins.agree(1_000), "row {row}");
        twins.preview(whose, -150);
        assert!(twins.plugin.process(&[Vec::<f32>::new()])[0].is_empty());
        if heard != SAVED {
            // It can be heard at all: the twin has not been told.
            let mut untold = Twins::new(&session);
            untold.preview(whose, -150);
            assert!(!untold.agree(1_000), "row {row} is not heard");
        }
        Session {
            trims: heard,
            ..session
        }
        .set(&mut twins.wanted);
        assert!(twins.agree(2_000), "row {row}");
        // Withdrawn, it goes back as smoothly.
        twins.preview([0; 3], 0);
        session.set(&mut twins.wanted);
        assert!(twins.agree(2_000), "row {row}, withdrawn");
    }

    // A trim no response can have ends the one before it.
    for trim in [-361, 121, i16::MIN, i16::MAX] {
        let mut twins = Twins::new(&linked());
        twins.preview([3, x, x], -150);
        twins.preview([3, x, x], trim);
        assert!(twins.agree(1_000), "{trim}");
    }
}

/// A response that gives way keeps the gain it is heard at, and the next one has
/// its own: neither is previewed. One that waits for its kernel leaves the old
/// one to play on, at the level the session gave it.
#[test]
fn a_preview_ends_with_its_response() {
    let [a, b] = [1, 2].map(|seed| cabinet(48_000, 0.05, seed));
    let session = |ir, trim, linked, stereo| Session {
        left: Some(ir),
        right: Some(ir),
        trims: [trim; 2],
        linked,
        stereo,
        double: true,
        block: 64,
        ..EMPTY
    };
    for (linked, stereo, whose) in [
        (true, false, [3, a.id(), a.id()]),
        (false, true, [3, a.id(), a.id()]),
        (false, false, [1, a.id(), 0]),
    ] {
        let [mask, _, right] = whose;
        let old = session(&a, -20, linked, stereo);
        let previewed = Session {
            trims: if linked || stereo {
                [-150; 2]
            } else {
                [-150, -20]
            },
            ..old
        };
        let new = session(&b, 40, linked, stereo);
        let case = format!("linked {linked}, stereo {stereo}");
        let kernels = |twins: &Twins| {
            let other = TestController::<PluginController>::for_processor(&twins.wanted);
            for side in [0, 1] {
                deliver(&twins.controller, side, &b);
                deliver(&other, side, &b);
            }
        };
        let start = || {
            let mut twins = Twins::new(&old);
            twins.preview(whose, -150);
            previewed.set(&mut twins.wanted);
            assert!(twins.agree(1_000), "{case}");
            twins
        };

        // Its kernel is there, as after an undo.
        let mut twins = start();
        kernels(&twins);
        new.set(&mut twins.plugin);
        new.set(&mut twins.wanted);
        assert!(twins.agree(200), "{case}, fading");
        // The old preview comes again, late: it is of nothing that plays now,
        // not even once the old response is back.
        twins.preview(whose, -150);
        assert!(twins.agree(2_000), "{case}, faded");

        // The new one is previewed while it fades in.
        let mut twins = start();
        kernels(&twins);
        new.set(&mut twins.plugin);
        new.set(&mut twins.wanted);
        assert!(twins.agree(200), "{case}");
        twins.preview([mask, b.id(), right.min(1) * b.id()], -90);
        Session {
            trims: if linked || stereo {
                [-90; 2]
            } else {
                [-90, 40]
            },
            ..new
        }
        .set(&mut twins.wanted);
        assert!(twins.agree(2_000), "{case}, previewed in its fade");

        // Its kernel is still to come: the old one goes back to its own level, and
        // the new one is not previewed before it plays.
        let mut twins = start();
        new.set(&mut twins.plugin);
        old.set(&mut twins.wanted);
        assert!(twins.agree(1_000), "{case}, waiting");
        twins.preview([mask, b.id(), right.min(1) * b.id()], -90);
        assert!(twins.agree(1_000), "{case}, waiting and previewed");
        new.set(&mut twins.wanted);
        kernels(&twins);
        assert!(twins.agree(2_000), "{case}, there");

        // Gone and back within the preview's time: it is over all the same.
        let mut twins = start();
        new.set(&mut twins.plugin);
        old.set(&mut twins.wanted);
        assert!(twins.agree(200), "{case}");
        old.set(&mut twins.plugin);
        assert!(twins.agree(2_000), "{case}, back");
    }
}

/// What the audio thread is told of a trim. The session and the previews come on
/// ways of their own, so either may be there first.
#[derive(Clone, Copy)]
enum Told {
    Session(i16),
    Preview(i16),
    Withdrawn,
}

/// A level that is recorded is not withdrawn: the preview and the session say the
/// same until the preview's time is over. Whatever comes first of the two, and of
/// an undo's session and withdrawal, no level is heard but the last ones chosen.
#[test]
fn a_recorded_level_is_heard_in_any_order() {
    use Told::{Preview, Session as Saved, Withdrawn};
    const OLD: i16 = -20;
    const NEW: i16 = -150;
    // What arrives before a stretch of so many frames, and the trim heard in it.
    // A preview lasts 14,400.
    type Stretch = (&'static [Told], usize, i16);
    let orders: [(&str, &[Stretch]); 7] = [
        (
            "release",
            &[
                (&[Preview(NEW)], 1_024, NEW),
                // Said once more before it is written.
                (&[Preview(NEW)], 1_024, NEW),
                (&[Saved(NEW)], 20_000, NEW),
            ],
        ),
        (
            "undo, the session first",
            &[
                (&[Preview(NEW)], 1_024, NEW),
                (&[Saved(NEW)], 1_024, NEW),
                (&[Saved(OLD)], 1_024, NEW),
                (&[Withdrawn], 2_048, OLD),
            ],
        ),
        (
            "undo, the withdrawal first",
            &[
                (&[Preview(NEW)], 1_024, NEW),
                (&[Saved(NEW)], 1_024, NEW),
                (&[Withdrawn], 1_024, NEW),
                (&[Saved(OLD)], 2_048, OLD),
            ],
        ),
        (
            "undo of a level that never came",
            &[
                (&[Preview(NEW)], 1_024, NEW),
                (&[Saved(OLD), Withdrawn], 2_048, OLD),
            ],
        ),
        (
            "back to the first level before the other one is there",
            &[
                (&[Preview(NEW)], 1_024, NEW),
                (&[Preview(OLD)], 1_024, OLD),
                (&[Saved(NEW)], 4_800, OLD),
                (&[Preview(OLD)], 4_800, OLD),
                (&[Saved(OLD)], 20_000, OLD),
            ],
        ),
        (
            "the last preview comes with the undo",
            &[
                (&[Preview(NEW)], 1_024, NEW),
                (&[Saved(NEW)], 1_024, NEW),
                // The undo waits for its withdrawal, and that is all.
                (&[Preview(NEW), Saved(OLD)], 1_024, NEW),
                (&[Withdrawn], 2_048, OLD),
            ],
        ),
        (
            "a third level before the other one is there",
            &[
                (&[Preview(NEW)], 1_024, NEW),
                (&[Preview(-90)], 1_024, -90),
                (&[Saved(NEW)], 1_024, -90),
                (&[Saved(-90)], 20_000, -90),
            ],
        ),
    ];

    let [a, b] = [1, 2].map(|seed| cabinet(48_000, 0.05, seed));
    let [x, y] = [&a, &b].map(Ir::id);
    let session = |linked, stereo| Session {
        left: Some(&a),
        right: Some(&b),
        trims: [OLD, 35],
        linked,
        stereo,
        double: true,
        block: 64,
        ..EMPTY
    };
    // The session, whose trim is previewed, and the trims it has with one recorded.
    type Recorded = fn(i16) -> [i16; 2];
    let sessions: [(Session, [u32; 3], Recorded); 5] = [
        (session(true, false), [3, x, x], |trim| [trim, 35]),
        (session(false, false), [1, x, y], |trim| [trim, 35]),
        (
            Session {
                trims: [35, OLD],
                ..session(false, false)
            },
            [2, x, y],
            |trim| [35, trim],
        ),
        // The level beside a pair's is not in use.
        (session(false, true), [3, x, y], |trim| [trim, 35]),
        // The one left of a pair.
        (
            Session {
                left: None,
                ..session(false, true)
            },
            [2, 0, y],
            |trim| [trim, 35],
        ),
    ];
    for (row, (before, whose, trims)) in sessions.into_iter().enumerate() {
        let with = |trim| Session {
            trims: trims(trim),
            ..before
        };
        for (order, stretches) in orders {
            let mut twins = Twins::new(&before);
            for (n, (told, frames, heard)) in stretches.iter().enumerate() {
                for told in *told {
                    match *told {
                        Saved(trim) => with(trim).set(&mut twins.plugin),
                        Preview(trim) => twins.preview(whose, trim),
                        Withdrawn => twins.preview([0; 3], 0),
                    }
                }
                with(*heard).set(&mut twins.wanted);
                assert!(twins.agree(*frames), "session {row}, {order}, stretch {n}");
            }
        }
    }
}

/// Prepared or reset, the plugin plays what is saved from the first sample, whether
/// or not a preview was heard before, or was only on its way.
#[test]
fn prepare_discards_preview() {
    let a = cabinet(48_000, 0.05, 1);
    let whose = [3, a.id(), a.id()];
    let session = Session {
        left: Some(&a),
        trims: [-20, 0],
        double: true,
        ..EMPTY
    };
    for heard in [false, true] {
        for reset in [false, true] {
            // A reset leaves alone what the audio thread has yet to be told.
            if reset && !heard {
                continue;
            }
            let case = format!("heard {heard}, reset {reset}");
            let mut twins = Twins::new(&session);
            twins.preview(whose, -150);
            if heard {
                assert!(!twins.agree(1_000), "{case}");
            }
            for plugin in [&mut twins.plugin, &mut twins.wanted] {
                let status = if reset {
                    plugin.reset()
                } else {
                    plugin.prepare(48_000., 512)
                };
                assert_eq!(status, Status::Ok);
            }
            assert!(twins.agree(12_000), "{case}");
            // A gesture still held says it again.
            twins.preview(whose, -90);
            Session {
                trims: [-90, 0],
                ..session
            }
            .set(&mut twins.wanted);
            assert!(twins.agree(2_000), "{case}, renewed");
        }
    }
}
