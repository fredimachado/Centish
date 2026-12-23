//! macOS's file dialog without rfd, which panics in hosts that do not run the
//! app the usual way, and uses AppKit off the main thread. How long a panel
//! lives, and what its answer means, is in panel.rs.
use super::Context;
use super::panel::{self, Panel, Reply, Url};
use block2::RcBlock;
use objc2::rc::{Retained, Weak};
use objc2::runtime::Sel;
use objc2::{MainThreadMarker, sel};
use objc2_app_kit::{NSApplication, NSModalResponse, NSOpenPanel};
use objc2_foundation::{NSArray, NSObjectNSThreadPerformAdditions, NSString};
use std::mem::ManuallyDrop;
use std::path::PathBuf;

pub type Kept = panel::Kept<FilePanel>;

pub fn pin() -> std::io::Result<()> {
    use libc::{RTLD_NODELETE, RTLD_NOLOAD, RTLD_NOW};
    static ANCHOR: u8 = 0;
    // SAFETY: any address in a module names it, and `dladdr` fills in its
    // path. The reference taken is never given back.
    let pinned = unsafe {
        let mut module: libc::Dl_info = std::mem::zeroed();
        libc::dladdr((&raw const ANCHOR).cast(), &mut module) != 0
            && !libc::dlopen(module.dli_fname, RTLD_NOW | RTLD_NOLOAD | RTLD_NODELETE).is_null()
    };
    // `dlerror` would name the path.
    pinned
        .then_some(())
        .ok_or_else(|| std::io::Error::other("macOS does not keep the plugin loaded"))
}

pub async fn pick(ctx: &Context) -> Result<Option<PathBuf>, String> {
    panel::choose(ctx, |local| &mut local.panel, begin).await
}

fn begin(reply: Reply) -> Result<FilePanel, String> {
    let main = MainThreadMarker::new()
        .ok_or("The file dialog could not be opened: this is not the main thread.")?;
    let panel = NSOpenPanel::openPanel(main);
    panel.setMessage(Some(&NSString::from_str("Load an impulse response")));
    let types = NSArray::from_retained_slice(&[NSString::from_str("wav")]);
    #[allow(deprecated)] // Its successor needs one more crate.
    panel.setAllowedFileTypes(Some(&types));

    // Weak: the panel holds the block.
    let answered = Weak::from_retained(&panel);
    let done = RcBlock::new(move |response: NSModalResponse| {
        reply.give(response, || {
            let url = answered.load()?.URL()?;
            Some(Url {
                is_file: url.isFileURL(),
                path: url.path().map(|path| path.to_string().into()),
            })
        });
    });
    // The window the button was just pressed in: Soundor does not hand out
    // the editor's.
    match NSApplication::sharedApplication(main).keyWindow() {
        Some(window) => panel.beginSheetModalForWindow_completionHandler(&window, &done),
        None => panel.beginWithCompletionHandler(&done),
    }
    Ok(FilePanel(ManuallyDrop::new(panel)))
}

/// A panel that any thread may hold, and only the main thread uses and frees.
#[derive(Clone)]
pub struct FilePanel(ManuallyDrop<Retained<NSOpenPanel>>);

// SAFETY: off the main thread it is only sent messages that run there.
unsafe impl Send for FilePanel {}

impl FilePanel {
    /// The run loop holds the panel until it has done it.
    fn on_main_thread(&self, message: Sel) {
        // SAFETY: called with `cancel:`, which takes any sender, and `release`.
        unsafe {
            self.0
                .performSelectorOnMainThread_withObject_waitUntilDone(message, None, false);
        }
    }
}

impl Panel for FilePanel {
    fn is_visible(&self) -> bool {
        self.0.isVisible()
    }

    fn cancel(&self) {
        // SAFETY: `cancel:` takes any sender.
        unsafe { self.0.cancel(None) };
    }

    fn cancel_later(&self) {
        self.on_main_thread(sel!(cancel:));
    }
}

impl Drop for FilePanel {
    fn drop(&mut self) {
        // This reference may be the last.
        if MainThreadMarker::new().is_some() {
            // SAFETY: dropped once, here.
            unsafe { ManuallyDrop::drop(&mut self.0) };
        } else {
            // It is given up here and released there, once.
            self.on_main_thread(sel!(release));
        }
    }
}
