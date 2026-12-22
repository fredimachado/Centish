//! Impulse responses through the whole plugin: its state, controller and processing.

use plugin::{Ir, PluginController, PluginProcessor};
use soundor::NativeMethods;
use soundor::RestoreReport;
use soundor::testing::{CountingAllocator, Status, TestController, TestProcessor};
use soundor::types::IrSide;

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

type Plugin = TestProcessor<PluginProcessor>;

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
    linked: bool,
    double: bool,
    cab: bool,
    rate: f64,
    block: usize,
}

const EMPTY: Session = Session {
    left: None,
    right: None,
    linked: true,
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
        set(&mut plugin, self.left, self.right, self.linked);
        assert_eq!(plugin.prepare(self.rate, self.block), Status::Ok);
        plugin
    }

    fn render(&self) -> Vec<Vec<f32>> {
        self.open().process(&[guitar(self.rate, 12_000)])
    }
}

fn set(plugin: &mut Plugin, left: Option<&Ir>, right: Option<&Ir>, linked: bool) {
    let words = |ir: Option<&Ir>| ir.map(Ir::to_words).unwrap_or_default();
    let state = plugin.state_mut();
    assert!(state.ir_left.set(&words(left)));
    assert!(state.ir_right.set(&words(right)));
    state.ir_linked = linked;
}

/// Gives the controller's state to the processing, as the runtime does.
fn publish(controller: &TestController<PluginController>, plugin: &mut Plugin) {
    let words = |name| -> Vec<u32> {
        let json = controller.host().state_json(name);
        let inner = json.trim().trim_start_matches('[').trim_end_matches(']');
        inner
            .split(',')
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(|x| x.parse().unwrap())
            .collect()
    };
    let (left, right) = (words("irLeft"), words("irRight"));
    let state = plugin.state_mut();
    assert!(state.ir_left.set(&left) && state.ir_right.set(&right));
    state.ir_linked = controller.host().state_json("irLinked").trim() == "true";
}

fn wav(ir: &Ir) -> Vec<u8> {
    let mut file = std::io::Cursor::new(vec![]);
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: ir.rate,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::new(&mut file, spec).unwrap();
    for x in &ir.samples {
        writer.write_sample(*x).unwrap();
    }
    writer.finalize().unwrap();
    file.into_inner()
}

fn load(controller: &TestController<PluginController>, side: IrSide, ir: &Ir) {
    let context = controller.async_context();
    let done = controller
        .block_on(PluginController::load_ir(
            context,
            side,
            "Test".into(),
            wav(ir),
        ))
        .unwrap();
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
    controller.task(PluginController::sync_irs);
}

fn link(controller: &TestController<PluginController>, linked: bool) {
    let host = controller.host();
    host.set_state_json("irLinked", if linked { "true" } else { "false" });
    controller.task(PluginController::sync_irs);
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
        .process(&[input]);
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

#[test]
fn a_unit_impulse_is_the_amp_without_a_cabinet() {
    let unit = ir(48_000, vec![1.]);
    for rate in [48_000.] {
        for double in [false, true] {
            let loaded = Session {
                left: Some(&unit),
                double,
                rate,
                ..EMPTY
            };
            let off = Session {
                double,
                cab: false,
                rate,
                ..EMPTY
            };
            assert_eq!(loaded.render(), off.render(), "double {double}");
        }
    }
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
fn a_session_restored_while_active_plays_from_the_next_block() {
    let (a, b) = (cabinet(48_000, 0.2, 1), cabinet(44_100, 0.15, 2));
    for rate in [44_100., 48_000., 96_000., 192_000.] {
        // Activated empty, and silent so far.
        let session = Session {
            double: true,
            rate,
            ..EMPTY
        };
        let mut plugin = session.open();
        let controller = TestController::<PluginController>::for_processor(&plugin);
        let json = |ir: &Ir| format!("{:?}", ir.to_words());
        controller.host().set_state_json("irLeft", &json(&a));
        controller.host().set_state_json("irRight", &json(&b));
        controller.host().set_state_json("irLinked", "false");
        controller.restored(&RestoreReport::default());
        publish(&controller, &mut plugin);
        let wanted = Session {
            left: Some(&a),
            right: Some(&b),
            linked: false,
            ..session
        };
        assert_eq!(
            plugin.process(&[guitar(rate, 12_000)]),
            wanted.render(),
            "{rate}"
        );
    }
}

#[test]
fn a_refused_file_changes_nothing() {
    let plugin = EMPTY.open();
    let controller = TestController::<PluginController>::for_processor(&plugin);
    load(&controller, IrSide::Left, &cabinet(48_000, 0.05, 1));
    let before = controller.host().state_json("irLeft");
    let context = controller.async_context();
    let refused = controller
        .block_on(PluginController::load_ir(
            context,
            IrSide::Left,
            "no".into(),
            vec![1, 2, 3],
        ))
        .unwrap();
    assert!(!refused.loaded && !refused.error.is_empty());
    assert_eq!(controller.host().state_json("irLeft"), before);
}

#[test]
fn undo_and_clear_need_only_the_state_and_a_sync() {
    let (a, b) = (cabinet(48_000, 0.1, 1), cabinet(48_000, 0.1, 2));
    let mut plugin = EMPTY.open();
    let controller = TestController::<PluginController>::for_processor(&plugin);
    load(&controller, IrSide::Left, &a);
    let first = controller.host().state_json("irLeft");
    load(&controller, IrSide::Left, &b);
    // The runtime's undo puts the old value back without the controller.
    controller.host().set_state_json("irLeft", &first);
    controller.task(PluginController::sync_irs);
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
    for block in [1, 64, 511] {
        let mut plugin = Session {
            double: true,
            block,
            ..EMPTY
        }
        .open();
        let controller = TestController::<PluginController>::for_processor(&plugin);
        let input = guitar(48_000., 9 * 4_800);
        let mut parts = input.chunks(4_800);
        plugin.process(&[Vec::<f32>::new()]);
        let mut last = [0.; 2];
        let mut allocations = 0;
        type Act<'a> = Box<dyn Fn() + 'a>;
        let acts: [Act; 9] = [
            Box::new(|| ()),
            Box::new(|| ()),
            Box::new(|| load(&controller, IrSide::Left, &sides[0])),
            Box::new(|| load(&controller, IrSide::Left, &sides[1])),
            Box::new(|| link(&controller, false)),
            Box::new(|| load(&controller, IrSide::Right, &sides[0])),
            Box::new(|| set_field(&controller, IrSide::Right, &[])),
            Box::new(|| link(&controller, true)),
            Box::new(|| set_field(&controller, IrSide::Left, &[])),
        ];
        for (step, act) in acts.iter().enumerate() {
            act();
            publish(&controller, &mut plugin);
            let before = plugin.allocations();
            let y = plugin.process(&[parts.next().unwrap()]);
            allocations += plugin.allocations() - before;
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
    }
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
