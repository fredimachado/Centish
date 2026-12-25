//! The plugin's controller: the Rust behind `soundor:native`'s methods,
//! on the control thread beside the UI. It loads impulse responses into the
//! session's state and prepares their kernels for the processing. Each method
//! soundor.config declares is one here, typed as declared.
use crate::ir::{self, Capture, Ir};
use crate::ir_level::{BUILT_IN, match_trim};
use crate::processor::TRIM;
use soundor::prelude::*;
use soundor::types::{IrResult, IrSide};

/// What the controller keeps on the control thread, between calls: one per
/// plugin instance, for as long as it lives. Not saved with the plugin; use
/// soundor.config's `state` for that.
#[derive(Default)]
pub struct LocalStore {
    /// What the processing was given, left and right.
    published: [Published; 2],
    /// Closes the file dialog with the plugin.
    #[cfg(target_os = "macos")]
    pub(crate) panel: crate::dialog::Kept,
    /// The number of the last trim previewed, 0 before the first.
    previews: u32,
}

/// The response whose kernels a side's resource holds, and the rates they are for.
#[derive(Clone, Default)]
struct Published {
    /// 0 for none.
    id: u32,
    made_for: Vec<f64>,
}

impl Published {
    fn covers(&self, id: u32, rates: &[f64]) -> bool {
        self.id == id && rates.iter().all(|x| ir::has_rate(&self.made_for, *x))
    }
}

/// What async tasks share with the control thread, from any thread.
#[derive(Default)]
pub struct SharedStore {}

/// The plugin's controller. Soundor never constructs it: its methods take
/// their context, and keep what lasts in the stores.
pub struct PluginController;

type Context<'a> = TaskContext<'a, PluginController>;

fn failed(error: impl Into<String>) -> IrResult {
    IrResult {
        error: error.into(),
        ..IrResult::default()
    }
}

fn publish(ctx: &mut Context<'_>, side: IrSide, kernels: Vec<f32>) {
    let resources = ctx.processor.resources();
    match side {
        IrSide::Left => resources.ir_left_kernel.publish(kernels),
        IrSide::Right => resources.ir_right_kernel.publish(kernels),
    }
}

/// Gives the processing the kernels of what the state holds, where it has not,
/// for the rates in use and the editor's (0: unknown).
fn sync(ctx: &mut Context<'_>, editor_rate: f64) {
    sync_with(ctx, &ir::PREPARED.rates(editor_rate), publish);
}

/// Publishes everything twice, in the same order. A publication that comes while
/// the audio thread has taken the one before it, but not yet given back what
/// that replaced, is not taken until another follows. If that is the first, the
/// second makes way for itself; if it is the second, the first already plays.
fn sync_with(
    ctx: &mut Context<'_>,
    rates: &[f64],
    mut publish: impl FnMut(&mut Context<'_>, IrSide, Vec<f32>),
) {
    let linked = ctx.state.ir_linked.get();
    let mut needed = vec![];
    for side in [IrSide::Left, IrSide::Right] {
        let words = match side {
            IrSide::Left => ctx.state.ir_left.get(),
            // Not heard, and prepared when it is unlinked.
            IrSide::Right if linked => continue,
            IrSide::Right => ctx.state.ir_right.get(),
        };
        let published = &mut ctx.store.local.published[side as usize];
        if words.is_empty() {
            *published = Published::default();
        } else if let Some(ir) = Ir::from_words(&words) {
            // Only now is the id what the samples say.
            if !published.covers(ir.id(), rates) {
                let made = Published {
                    id: ir.id(),
                    made_for: rates.to_vec(),
                };
                needed.push((side, made, ir.kernels(rates)));
            }
        } else {
            *published = Published::default();
            needed.push((side, Published::default(), ir::rejection(ir::id(&words))));
        }
    }
    for (side, _, kernels) in &needed {
        publish(ctx, *side, kernels.clone());
    }
    for (side, made, kernels) in needed {
        publish(ctx, side, kernels);
        ctx.store.local.published[side as usize] = made;
    }
}

/// Reads a file into what the state is to hold. It reaches the processing once
/// the editor has set it there, and a file that cannot be used changes nothing.
fn read(name: &str, wav: &[u8], linked: bool) -> IrResult {
    import(name, wav, linked).unwrap_or_else(failed)
}

fn import(name: &str, wav: &[u8], linked: bool) -> Result<IrResult, String> {
    let capture = Capture::from_wav(name, wav, linked)?;
    let trim = match_trim(&capture, &BUILT_IN)?;
    let stereo = !matches!(capture, Capture::Mono(_));
    let (first, right) = match capture {
        Capture::Mono(ir) | Capture::LeftOnly(ir) => (ir, vec![]),
        Capture::Stereo { left, right } => (left, right.to_words()),
    };
    Ok(IrResult {
        loaded: true,
        state: first.to_words(),
        right,
        stereo,
        // Both channels are as long.
        truncated: first.truncated,
        trim: trim.tenths,
        clamped: trim.clamped,
        ..IrResult::default()
    })
}

/// Ends any preview of a trim. That can fail to arrive, as [`sync_with`] says of
/// publications, so the processing ends one that is not renewed by itself.
fn withdraw_preview(ctx: &mut Context<'_>) {
    let resources = ctx.processor.resources();
    resources.ir_trim_preview.publish(vec![]);
}

impl Controller for PluginController {
    type Local = LocalStore;
    type Shared = SharedStore;

    /// Before the host's next block when it restores a session it already
    /// activated: `prepare` read the old one then.
    fn restored(ctx: &mut Context<'_>, _report: &RestoreReport) {
        withdraw_preview(ctx);
        sync(ctx, 0.);
    }
}

impl NativeMethods for PluginController {
    #[cfg(not(target_arch = "wasm32"))]
    async fn choose_ir(
        ctx: AsyncTaskContext<Self>,
        _side: IrSide,
        linked: bool,
    ) -> Result<IrResult, Error> {
        match crate::dialog::choose_wav(&ctx).await {
            Ok(Some((name, wav))) => Ok(read(&name, &wav, linked)),
            Ok(None) => Ok(IrResult::default()),
            Err(error) => Ok(failed(error)),
        }
    }

    #[cfg(target_arch = "wasm32")]
    async fn choose_ir(
        _ctx: AsyncTaskContext<Self>,
        _side: IrSide,
        _linked: bool,
    ) -> Result<IrResult, Error> {
        Ok(failed("The page chooses files in the browser."))
    }

    async fn load_ir(
        _ctx: AsyncTaskContext<Self>,
        _side: IrSide,
        linked: bool,
        name: String,
        wav: Vec<u8>,
    ) -> Result<IrResult, Error> {
        Ok(read(&name, &wav, linked))
    }

    fn sync_irs(ctx: &mut Context<'_>, rate: f64) {
        sync(ctx, rate);
    }

    fn preview_ir_trim(ctx: &mut Context<'_>, mask: u32, left: u32, right: u32, trim: i16) {
        let names_a_response = match mask {
            1 => left != 0,
            2 => right != 0,
            // One of a pair may be damaged, and play as the built-in cabinet.
            3 => left != 0 || right != 0,
            _ => false,
        };
        if !names_a_response || !TRIM.contains(&trim) {
            withdraw_preview(ctx);
            return;
        }
        let number = &mut ctx.store.local.previews;
        *number = number.checked_add(1).unwrap_or(1);
        let preview = [*number, mask, left, right].map(u32::cast_signed);
        let preview = [&preview[..], &[i32::from(trim)]].concat();
        ctx.processor.resources().ir_trim_preview.publish(preview);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::convolver::{BLOCK, Convolver, Partitioner};
    use crate::processor::PluginProcessor;
    use soundor::testing::{TestController, TestProcessor};

    /// One resource as Soundor hands it over, by the owners its value passes
    /// through, so that a test can stop the audio thread between them.
    struct Handoff<T> {
        pending: Option<Vec<T>>,
        /// Out of `pending` and not yet `current`: the audio thread is on its way.
        taken: Option<Vec<T>>,
        current: Option<Vec<T>>,
        retired: Option<Vec<T>>,
    }

    impl<T> Handoff<T> {
        fn new() -> Self {
            Self {
                pending: None,
                taken: None,
                current: None,
                retired: None,
            }
        }

        fn publish(&mut self, value: Vec<T>) {
            self.pending = Some(value);
            self.retired = None;
        }

        fn take(&mut self) {
            if self.retired.is_none() {
                self.taken = self.pending.take();
            }
        }

        fn retire(&mut self) {
            if let Some(next) = self.taken.take() {
                self.retired = self.current.replace(next);
            }
        }
    }

    /// A side's convolver, fed from its handoff as the processing does.
    struct Voice {
        handoff: Handoff<f32>,
        convolver: Convolver,
        wanted: u32,
    }

    impl Voice {
        fn new() -> Self {
            let mut convolver = Convolver::default();
            convolver.prepare(RATE as f32, 1_000, BLOCK);
            Self {
                handoff: Handoff::new(),
                convolver,
                wanted: 0,
            }
        }

        fn play(&mut self, blocks: usize) -> Vec<f32> {
            let mut out = vec![];
            for _ in 0..blocks {
                self.handoff.take();
                self.handoff.retire();
                let kernels = self.handoff.current.as_deref();
                let kernel = ir::find_kernel(kernels, self.wanted, RATE);
                self.convolver.select(self.wanted, kernel, 0, false);
                out.extend(input().map(|x| self.convolver.tick(x, 0.)));
            }
            out
        }
    }

    const RATE: f64 = 47_952.;

    /// One block, the same each time: what plays settles into a pattern.
    fn input() -> impl Iterator<Item = f32> {
        (0..BLOCK).map(|i| (i as f32 * 0.2).sin())
    }

    fn response(seed: usize) -> Ir {
        Ir {
            name: String::new(),
            rate: 48_000,
            samples: (0..900)
                .map(|i| ((i * seed) as f32).sin() * (-(i as f32) / 200.).exp())
                .collect(),
            truncated: false,
        }
    }

    /// The block `ir` settles into.
    fn settled(ir: &Ir) -> Vec<f32> {
        let mut convolver = Convolver::default();
        convolver.prepare(RATE as f32, 1_000, BLOCK);
        let kernel = Partitioner::new(BLOCK).kernel(&ir.at_rate(RATE));
        convolver.select(1, Some(&kernel), 0, true);
        let mut out = vec![];
        for _ in 0..20 {
            out = input().map(|x| convolver.tick(x, 0.)).collect();
        }
        out
    }

    /// Changes the state to `irs`, given left and then right, with `at` run at each publication.
    fn change(
        controller: &TestController<PluginController>,
        irs: &[Ir],
        mut at: impl FnMut(IrSide, Vec<f32>),
    ) -> Vec<IrSide> {
        for (field, ir) in ["irLeft", "irRight"].into_iter().zip(irs) {
            let words = format!("{:?}", ir.to_words());
            controller.host().set_state_json(field, &words);
        }
        let covered = |ctx: &Context<'_>, side: IrSide| {
            ctx.store.local.published[side as usize].covers(irs[side as usize].id(), &[RATE])
        };
        let mut order = vec![];
        controller.task(|ctx| {
            sync_with(ctx, &[RATE], |ctx, side, kernels| {
                assert!(!covered(ctx, side), "covered before both publications");
                order.push(side);
                at(side, kernels);
            });
            for side in [IrSide::Left, IrSide::Right].into_iter().take(irs.len()) {
                assert!(covered(ctx, side));
            }
            sync_with(ctx, &[RATE], |_, _, _| panic!("published again"));
        });
        order
    }

    #[test]
    fn repeated_publication_recovers_with_editor_closed() {
        for sides in [1, 2] {
            for first_stranded in [true, false] {
                let case = format!("{sides} sides, first copy stranded: {first_stranded}");
                let controller = TestController::<PluginController>::new();
                let linked = if sides == 1 { "true" } else { "false" };
                controller.host().set_state_json("irLinked", linked);
                let irs = [1, 2, 3].map(|n| [response(2 * n), response(2 * n + 1)]);
                let [a, b, c] = irs.each_ref().map(|irs| &irs[..sides]);
                let mut voices = [Voice::new(), Voice::new()];

                // A plays, and nothing waits to be freed.
                change(&controller, a, |side, kernels| {
                    voices[side as usize].handoff.publish(kernels);
                });
                for (voice, a) in voices.iter_mut().zip(a) {
                    voice.wanted = a.id();
                    let y = voice.play(20);
                    assert!(close(&y, &settled(a)), "{case}");
                    voice.handoff.retired = None;
                }
                if first_stranded {
                    change(&controller, b, |side, kernels| {
                        voices[side as usize].handoff.publish(kernels);
                    });
                }

                let mut passes = [0; 2];
                let order = change(&controller, c, |side, kernels| {
                    let voice = &mut voices[side as usize];
                    passes[side as usize] += 1;
                    match (first_stranded, passes[side as usize]) {
                        // B is taken, C comes and finds nothing to free, A is retired.
                        (true, 1) => {
                            voice.handoff.take();
                            voice.handoff.publish(kernels);
                            voice.handoff.retire();
                            voice.play(1);
                            assert!(voice.handoff.pending.is_some(), "not stranded: {case}");
                        }
                        // C is taken, C comes again and finds nothing to free, A is retired.
                        (false, 1) => {
                            voice.handoff.publish(kernels);
                            voice.handoff.take();
                        }
                        (false, _) => {
                            voice.handoff.publish(kernels);
                            voice.handoff.retire();
                            voice.play(1);
                            assert!(voice.handoff.pending.is_some(), "not stranded: {case}");
                        }
                        (true, _) => voice.handoff.publish(kernels),
                    }
                });
                for (voice, c) in voices.iter_mut().zip(c) {
                    voice.wanted = c.id();
                    let y = voice.play(20);
                    assert!(close(&y, &settled(c)), "{case}");
                }
                let both = [IrSide::Left, IrSide::Right];
                assert_eq!(order, [&both[..sides], &both[..sides]].concat(), "{case}");
            }
        }
    }

    /// A preview's end is lost between two publications: it is heard for 300 ms
    /// of audio, however that is cut into blocks, and then ramps to the saved trim.
    #[test]
    fn stranded_withdrawal_expires() {
        let ir = response(3);
        let words = ir.to_words();
        let id = ir.id();
        for rate in [44_100., 48_000., 96_000., 44_055.944_055_944_06] {
            let lease = (rate * 0.3_f64).ceil() as usize;
            for block in [37, 512, 5_000, 20_000] {
                let case = format!("{rate} Hz in blocks of {block}");
                let open = || {
                    let mut plugin = TestProcessor::<PluginProcessor>::new()
                        .named_layout("guitar")
                        .sample_rate(rate)
                        .block_size(20_000)
                        .build();
                    let state = plugin.state_mut();
                    assert!(state.ir_left.set(&words));
                    state.ir_left_trim = 20;
                    plugin.prepare(rate, 20_000);
                    plugin
                };
                let (mut plugin, mut wanted) = (open(), open());
                let controller = TestController::<PluginController>::for_processor(&plugin);
                let mut handoff = Handoff::new();
                let preview =
                    |number, trim| vec![number, 3, id.cast_signed(), id.cast_signed(), trim];
                // The first one is heard, the second one is taken as the withdrawal
                // comes and finds nothing to free, then the first is retired.
                handoff.publish(preview(1, -50));
                handoff.take();
                handoff.retire();
                handoff.retired = None;
                let give = |handoff: &Handoff<i32>| {
                    let value = handoff.current.clone().unwrap();
                    controller.task(|ctx| ctx.processor.resources().ir_trim_preview.publish(value));
                };
                give(&handoff);
                let input: Vec<f32> = (0..2 * lease)
                    .map(|i| (i as f32 * 0.02).sin() * 0.1)
                    .collect();
                let (before, after) = input.split_at(1_000);
                wanted.state_mut().ir_left_trim = -50;
                assert_eq!(
                    plugin.process(&[before]),
                    wanted.process(&[before]),
                    "{case}"
                );

                handoff.publish(preview(2, -150));
                handoff.take();
                handoff.publish(vec![]);
                handoff.retire();
                give(&handoff);
                wanted.state_mut().ir_left_trim = -150;
                let mut heard = vec![];
                for part in after.chunks(block) {
                    handoff.take();
                    handoff.retire();
                    assert_eq!(handoff.pending, Some(vec![]), "not stranded: {case}");
                    heard.extend(plugin.process(&[part]).swap_remove(0));
                }
                let (held, freed) = after.split_at(lease);
                let mut y = wanted.process(&[held]).swap_remove(0);
                // To the frame, though it be in the middle of a block.
                wanted.state_mut().ir_left_trim = 20;
                y.extend(wanted.process(&[freed]).swap_remove(0));
                let off = heard.iter().zip(&y).position(|(a, b)| a != b);
                assert_eq!(off, None, "{case}: the first frame that differs");
            }
        }
    }

    /// The numbers go on after the last: 0 is the one the processing starts with.
    #[test]
    fn previews_are_numbered_without_a_zero() {
        let controller = TestController::<PluginController>::new();
        controller.task(|ctx| {
            ctx.store.local.previews = u32::MAX - 1;
            for wanted in [u32::MAX, 1, 2] {
                PluginController::preview_ir_trim(ctx, 3, 7, 7, 0);
                assert_eq!(ctx.store.local.previews, wanted);
            }
        });
    }

    /// Whether `y` ends in `block`.
    fn close(y: &[f32], block: &[f32]) -> bool {
        let end = &y[y.len() - block.len()..];
        end.iter().zip(block).all(|(a, b)| (a - b).abs() < 1e-4)
    }
}
