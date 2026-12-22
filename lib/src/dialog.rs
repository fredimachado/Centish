//! The system's file dialog, for the impulse response to load. Soundor 0.23
//! has none of its own. Runs on the controller's worker, never the audio thread.
use crate::ir::MAX_FILE;

/// The chosen WAV's name and bytes; `None` when the dialog was cancelled.
pub async fn choose_wav() -> Result<Option<(String, Vec<u8>)>, String> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_title("Load an impulse response")
        .add_filter("WAV", &["wav", "WAV"]);
    #[cfg(windows)]
    let dialog = match windows::Host::window() {
        Some(host) => dialog.set_parent(&host),
        None => dialog,
    };
    let Some(file) = dialog.pick_file().await else {
        return Ok(None);
    };
    read(file.path()).map(Some)
}

pub fn read(path: &std::path::Path) -> Result<(String, Vec<u8>), String> {
    let unreadable = |error: std::io::Error| format!("The file could not be read: {error}.");
    let size = std::fs::metadata(path).map_err(unreadable)?.len();
    if size > MAX_FILE as u64 {
        return Err("This file is too large for an impulse response.".into());
    }
    let name = path.file_stem().unwrap_or_default().to_string_lossy();
    Ok((name.into_owned(), std::fs::read(path).map_err(unreadable)?))
}

#[cfg(windows)]
mod windows {
    use raw_window_handle::*;
    use std::num::NonZeroIsize;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetWindowThreadProcessId(window: isize, process: *mut u32) -> u32;
    }

    /// The window the button was just pressed in: Soundor does not hand out
    /// the editor's. The dialog stays in front of it.
    pub struct Host(NonZeroIsize);

    impl Host {
        pub fn window() -> Option<Self> {
            let mut process = 0;
            // SAFETY: plain queries. Another program's window is never used.
            let window = unsafe {
                let window = GetForegroundWindow();
                GetWindowThreadProcessId(window, &mut process);
                window
            };
            (process == std::process::id())
                .then(|| NonZeroIsize::new(window).map(Self))
                .flatten()
        }
    }

    impl HasWindowHandle for Host {
        fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
            let raw = RawWindowHandle::Win32(Win32WindowHandle::new(self.0));
            // SAFETY: the host's top window outlives a dialog that disables it.
            Ok(unsafe { WindowHandle::borrow_raw(raw) })
        }
    }
    impl HasDisplayHandle for Host {
        fn display_handle(&self) -> Result<DisplayHandle<'_>, HandleError> {
            Ok(DisplayHandle::windows())
        }
    }
}
