//! The plugin's controller: the Rust behind `soundor:native`'s methods,
//! on the control thread beside the UI. It loads impulse responses into the
//! session's state and prepares their kernels for the processing. Each method
//! soundor.config declares is one here, typed as declared.
use crate::ir::{self, Ir};
use soundor::prelude::*;
use soundor::types::{IrResult, IrSide};

/// What the controller keeps on the control thread, between calls: one per
/// plugin instance, for as long as it lives. Not saved with the plugin; use
/// soundor.config's `state` for that.
#[derive(Default)]
pub struct LocalStore {
    /// The responses whose kernels the processing was given, left and right.
    published: [u32; 2],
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

fn publish(ctx: &mut Context<'_>, side: IrSide, id: u32, kernels: Vec<f32>) {
    let resources = ctx.processor.resources();
    match side {
        IrSide::Left => resources.ir_left_kernel.publish(kernels),
        IrSide::Right => resources.ir_right_kernel.publish(kernels),
    }
    ctx.store.local.published[side as usize] = id;
}

/// Gives the processing the kernels of what the state holds, where it has not.
fn sync(ctx: &mut Context<'_>) {
    let linked = ctx.state.ir_linked.get();
    for side in [IrSide::Left, IrSide::Right] {
        let words = match side {
            IrSide::Left => ctx.state.ir_left.get(),
            // Not heard, and prepared when it is unlinked.
            IrSide::Right if linked => continue,
            IrSide::Right => ctx.state.ir_right.get(),
        };
        if ir::id(&words) == ctx.store.local.published[side as usize] {
            continue;
        }
        if let Some(ir) = Ir::from_words(&words) {
            publish(ctx, side, ir.id(), ir.kernels());
        }
    }
}

/// Decodes and prepares on the worker, then gives the processing the kernels,
/// which it plays once the state names them. A file that cannot be used
/// changes nothing.
async fn load(
    ctx: AsyncTaskContext<PluginController>,
    side: IrSide,
    name: String,
    wav: Vec<u8>,
) -> Result<IrResult, Error> {
    let ir = match Ir::from_wav(&name, &wav) {
        Ok(ir) => ir,
        Err(error) => return Ok(failed(error)),
    };
    let (id, kernels) = (ir.id(), ir.kernels());
    ctx.schedule(move |ctx| publish(ctx, side, id, kernels))
        .await?;
    Ok(IrResult {
        loaded: true,
        state: ir.to_words(),
        truncated: ir.truncated,
        error: String::new(),
    })
}

impl Controller for PluginController {
    type Local = LocalStore;
    type Shared = SharedStore;

    /// Before the host's next block when it restores a session it already
    /// activated: `prepare` read the old one then.
    fn restored(ctx: &mut Context<'_>, _report: &RestoreReport) {
        sync(ctx);
    }
}

impl NativeMethods for PluginController {
    #[cfg(not(target_arch = "wasm32"))]
    async fn choose_ir(ctx: AsyncTaskContext<Self>, side: IrSide) -> Result<IrResult, Error> {
        match crate::dialog::choose_wav().await {
            Ok(Some((name, wav))) => load(ctx, side, name, wav).await,
            Ok(None) => Ok(IrResult::default()),
            Err(error) => Ok(failed(error)),
        }
    }

    #[cfg(target_arch = "wasm32")]
    async fn choose_ir(_ctx: AsyncTaskContext<Self>, _side: IrSide) -> Result<IrResult, Error> {
        Ok(failed("The page chooses files in the browser."))
    }

    async fn load_ir(
        ctx: AsyncTaskContext<Self>,
        side: IrSide,
        name: String,
        wav: Vec<u8>,
    ) -> Result<IrResult, Error> {
        load(ctx, side, name, wav).await
    }

    fn sync_irs(ctx: &mut Context<'_>) {
        sync(ctx);
    }
}
