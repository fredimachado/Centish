//! The plugin's controller: the Rust behind `soundor:native`'s methods,
//! on the control thread beside the UI. It loads impulse responses into the
//! session's state and prepares their kernels for the processing. Each method
//! soundor.config declares is one here, typed as declared.
use crate::ir::{self, Capture, Ir};
use crate::ir_level::{BUILT_IN, match_trim};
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

impl Controller for PluginController {
    type Local = LocalStore;
    type Shared = SharedStore;

    /// Before the host's next block when it restores a session it already
    /// activated: `prepare` read the old one then.
    fn restored(ctx: &mut Context<'_>, _report: &RestoreReport) {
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::convolver::{BLOCK, Convolver, Partitioner};
    use soundor::testing::TestController;

    /// One resource as Soundor hands it over, by the owners its value passes
    /// through, so that a test can stop the audio thread between them.
    #[derive(Default)]
    struct Handoff {
        pending: Option<Vec<f32>>,
        /// Out of `pending` and not yet `current`: the audio thread is on its way.
        taken: Option<Vec<f32>>,
        current: Option<Vec<f32>>,
        retired: Option<Vec<f32>>,
    }

    impl Handoff {
        fn publish(&mut self, kernels: Vec<f32>) {
            self.pending = Some(kernels);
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
        handoff: Handoff,
        convolver: Convolver,
        wanted: u32,
    }

    impl Voice {
        fn new() -> Self {
            let mut convolver = Convolver::default();
            convolver.prepare(RATE as f32, 1_000, BLOCK);
            Self {
                handoff: Handoff::default(),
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

    /// Whether `y` ends in `block`.
    fn close(y: &[f32], block: &[f32]) -> bool {
        let end = &y[y.len() - block.len()..];
        end.iter().zip(block).all(|(a, b)| (a - b).abs() < 1e-4)
    }
}
