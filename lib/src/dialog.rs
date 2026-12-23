//! The system's file dialog, for the impulse response to load. Soundor 0.23
//! has none of its own. Nothing here runs on the audio thread.
use crate::ir::{MAX_FILE, TOO_LARGE};
use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, OnceLock};

/// The chosen WAV's name and bytes; `None` when the dialog was cancelled.
pub async fn choose_wav() -> Result<Option<(String, Vec<u8>)>, String> {
    choose(pin_picker_module, pick).await
}

/// Opens the dialog only once the module is pinned: the dialog, and then the
/// reading, run code of it on threads that may outlive the plugin.
async fn choose<P: Future<Output = Option<PathBuf>>>(
    pin: impl FnOnce() -> Result<(), String>,
    pick: impl FnOnce() -> P,
) -> Result<Option<(String, Vec<u8>)>, String> {
    pin()?;
    match pick().await {
        Some(path) => read(path).await.map(Some),
        None => Ok(None),
    }
}

/// Keeps this module mapped until the process ends, whatever the host does.
fn pin_picker_module() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    use macos::pin;
    #[cfg(windows)]
    use windows::pin;
    #[cfg(not(any(windows, target_os = "macos")))]
    // The linker did it: tools/linux-pin.ts.
    let pin = || Ok::<_, std::io::Error>(());

    static PINNED: OnceLock<Result<(), String>> = OnceLock::new();
    PINNED
        .get_or_init(|| {
            pin().map_err(|error| format!("The file dialog could not be opened: {error}."))
        })
        .clone()
}

async fn pick() -> Option<PathBuf> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_title("Load an impulse response")
        .add_filter("WAV", &["wav", "WAV"]);
    #[cfg(windows)]
    let dialog = match windows::Host::window() {
        Some(host) => dialog.set_parent(&host),
        None => dialog,
    };
    Some(dialog.pick_file().await?.path().to_owned())
}

/// Reads the file on a thread of its own: a disk that does not answer holds up
/// nothing else of the plugin, not even its end.
async fn read(path: PathBuf) -> Result<(String, Vec<u8>), String> {
    detached(move |cancelled| read_file(&path, cancelled)).await
}

/// Runs `work` where nothing waits for it but the caller, and tells it once
/// the caller is gone. It may outlive the plugin, so it owns all it uses.
async fn detached<R: Send + 'static>(work: impl FnOnce(&AtomicBool) -> R + Send + 'static) -> R {
    struct Caller(Arc<AtomicBool>);
    impl Drop for Caller {
        fn drop(&mut self) {
            self.0.store(true, Relaxed);
        }
    }
    let caller = Caller(Arc::default());
    let cancelled = caller.0.clone();
    soundor::unblock(move || work(&cancelled)).await
}

const CANCELLED: &str = "Loading was cancelled.";

fn unreadable(error: std::io::Error) -> String {
    format!("The file could not be read: {error}.")
}

/// The file's name and bytes, as [`read`] reads them. No error holds its path.
pub fn read_file(path: &Path, cancelled: &AtomicBool) -> Result<(String, Vec<u8>), String> {
    if cancelled.load(Relaxed) {
        return Err(CANCELLED.into());
    }
    // Asked of what was opened: the path may name something else by now.
    let file = File::open(path).map_err(unreadable)?;
    let about = file.metadata().map_err(unreadable)?;
    #[cfg(windows)]
    let regular = about.is_file() && windows::on_disk(&file);
    #[cfg(not(windows))]
    let regular = about.is_file();
    if !regular {
        return Err("This is not a file.".into());
    }
    if about.len() > MAX_FILE as u64 {
        return Err(TOO_LARGE.into());
    }
    let name = path.file_stem().unwrap_or_default().to_string_lossy();
    Ok((name.into_owned(), read_bounded(file, cancelled)?))
}

/// Everything `reader` has, which may be more than its file had when it was
/// opened. Stops one byte after [`MAX_FILE`], and between reads once cancelled.
fn read_bounded(reader: impl Read, cancelled: &AtomicBool) -> Result<Vec<u8>, String> {
    let mut reader = reader.take(MAX_FILE as u64 + 1);
    let mut chunk = vec![0; 64 * 1024];
    let mut bytes = vec![];
    while !cancelled.load(Relaxed) {
        match reader.read(&mut chunk) {
            Ok(0) if bytes.len() > MAX_FILE => return Err(TOO_LARGE.into()),
            Ok(0) => return Ok(bytes),
            Ok(count) => bytes.extend(&chunk[..count]),
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) => return Err(unreadable(error)),
        }
    }
    Err(CANCELLED.into())
}

#[cfg(target_os = "macos")]
mod macos {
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
}

#[cfg(windows)]
mod windows {
    use raw_window_handle::*;
    use std::fs::File;
    use std::num::NonZeroIsize;
    use std::os::windows::io::{AsRawHandle, RawHandle};

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetWindowThreadProcessId(window: isize, process: *mut u32) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileType(file: RawHandle) -> u32;
        fn GetModuleHandleExW(flags: u32, name: *const u16, module: *mut isize) -> i32;
    }

    pub fn pin() -> std::io::Result<()> {
        const PIN: u32 = 1;
        const FROM_ADDRESS: u32 = 4;
        static ANCHOR: u16 = 0;
        let mut module = 0;
        // SAFETY: any address in a module names it.
        match unsafe { GetModuleHandleExW(PIN | FROM_ADDRESS, &raw const ANCHOR, &mut module) } {
            0 => Err(std::io::Error::last_os_error()),
            _ => Ok(()),
        }
    }

    /// Whether this is no pipe: its metadata says that it is a file.
    pub fn on_disk(file: &File) -> bool {
        const FILE_TYPE_DISK: u32 = 1;
        // SAFETY: a query about a handle that is open.
        unsafe { GetFileType(file.as_raw_handle()) == FILE_TYPE_DISK }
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

#[cfg(test)]
pub mod tests {
    use super::*;
    use soundor::prelude::*;
    use soundor::testing::TestController;
    use soundor::types::{IrResult, IrSide};
    use soundor::wire::to_bytes;
    use std::sync::Mutex;
    use std::sync::atomic::AtomicUsize;
    use std::sync::mpsc::{Receiver, Sender, channel};

    static NEVER: AtomicBool = AtomicBool::new(false);

    /// A folder of this test's own, removed with all it holds.
    pub struct Folder(pub PathBuf);

    impl Folder {
        pub fn new(name: &str) -> Self {
            let folder = std::env::temp_dir().join(format!("{name} {}", std::process::id()));
            std::fs::create_dir(&folder).unwrap();
            Self(folder)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn picker_is_pinned_before_opening() {
        let controller = TestController::<crate::PluginController>::new();
        let folder = Folder::new("centish pinned");
        let path = folder.0.join("Cab.wav");
        std::fs::write(&path, b"some bytes").unwrap();
        let bytes = ("Cab".to_owned(), b"some bytes".to_vec());
        for (pinned, picked, done, steps) in [
            (Ok(()), Some(path), Ok(Some(bytes)), &["pin", "open"][..]),
            (Ok(()), None, Ok(None), &["pin", "open"]),
            (Err("no".to_owned()), None, Err("no".to_owned()), &["pin"]),
        ] {
            let taken = Mutex::new(vec![]);
            let chosen = choose(
                || {
                    taken.lock().unwrap().push("pin");
                    pinned
                },
                async || {
                    taken.lock().unwrap().push("open");
                    picked
                },
            );
            assert_eq!(controller.block_on(chosen), done);
            assert_eq!(taken.into_inner().unwrap(), steps);
        }
        // The real one, of the program this test is.
        #[cfg(windows)]
        assert_eq!(pin_picker_module(), Ok(()));
    }

    /// Has no end, as a file that grows faster than it is read.
    struct Endless<'a> {
        given: &'a AtomicUsize,
        largest: usize,
    }

    impl Read for Endless<'_> {
        fn read(&mut self, chunk: &mut [u8]) -> std::io::Result<usize> {
            assert!(chunk.len() <= self.largest);
            let given = self.given.fetch_add(chunk.len(), Relaxed) + chunk.len();
            assert!(given <= MAX_FILE + 1, "{given} bytes read");
            Ok(chunk.len())
        }
    }

    /// Runs `test` on a pipe that ends as soon as it has been opened.
    #[cfg(windows)]
    fn with_pipe(test: impl FnOnce(&Path)) {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn CreateNamedPipeW(
                name: *const u16,
                open: u32,
                mode: u32,
                instances: u32,
                out: u32,
                into: u32,
                timeout: u32,
                security: usize,
            ) -> isize;
            fn ConnectNamedPipe(pipe: isize, overlapped: usize) -> i32;
            fn CloseHandle(handle: isize) -> i32;
        }
        let path = format!(r"\\.\pipe\centish sentinel {}", std::process::id());
        let name: Vec<u16> = path.encode_utf16().chain([0]).collect();
        // SAFETY: the name ends in a zero.
        let pipe = unsafe { CreateNamedPipeW(name.as_ptr(), 3, 0, 1, 1, 1, 0, 0) };
        assert_ne!(pipe, -1);
        std::thread::scope(|scope| {
            // SAFETY: the handle is this thread's alone.
            scope.spawn(move || unsafe {
                ConnectNamedPipe(pipe, 0);
                CloseHandle(pipe);
            });
            test(Path::new(&path));
        });
    }

    #[test]
    fn read_is_bounded_after_open() {
        let read = |reader: &mut dyn Read| read_bounded(reader, &NEVER);
        let largest = read(&mut std::io::repeat(7).take(MAX_FILE as u64)).unwrap();
        assert!(largest.len() == MAX_FILE && largest.iter().all(|x| *x == 7));
        let given = AtomicUsize::new(0);
        let endless = Endless {
            given: &given,
            largest: 64 * 1024,
        };
        assert_eq!(read_bounded(endless, &NEVER), Err(TOO_LARGE.into()));
        assert_eq!(given.into_inner(), MAX_FILE + 1);

        /// Fails after a few bytes, first in a way that is only to be tried again.
        struct Broken(Vec<ErrorKind>);
        impl Read for Broken {
            fn read(&mut self, chunk: &mut [u8]) -> std::io::Result<usize> {
                match self.0.pop() {
                    Some(error) => Err(error.into()),
                    None => std::io::repeat(1).take(10).read(chunk),
                }
            }
        }
        let mut again = Broken(vec![ErrorKind::Interrupted]).take(10);
        assert_eq!(read(&mut again), Ok(vec![1; 10]));
        let error = read(&mut Broken(vec![ErrorKind::TimedOut])).unwrap_err();
        assert!(error.contains("could not be read"), "{error}");

        let folder = Folder::new("centish sentinel folder");
        let refused = |path: &Path, why: &str| {
            let error = read_file(path, &NEVER).unwrap_err();
            assert!(error.contains(why), "{error:?} instead of {why:?}");
            assert!(!error.contains("sentinel"), "{error}");
        };
        let path = folder.0.join("Sentinel.4x12.wav");
        refused(&path, "could not be read");
        std::fs::write(&path, b"some bytes").unwrap();
        let read = ("Sentinel.4x12".into(), b"some bytes".to_vec());
        assert_eq!(read_file(&path, &NEVER), Ok(read));
        let file = File::options().write(true).open(&path).unwrap();
        file.set_len(MAX_FILE as u64 + 1).unwrap();
        refused(&path, "too large");
        // Windows does not open a folder at all.
        let not_a_file = if cfg!(windows) {
            "could not"
        } else {
            "not a file"
        };
        refused(&folder.0, not_a_file);
        #[cfg(unix)]
        refused(Path::new("/dev/zero"), not_a_file);
        #[cfg(windows)]
        with_pipe(|pipe| refused(pipe, "not a file"));
        let cancelled = AtomicBool::new(true);
        assert_eq!(read_file(&path, &cancelled), Err(CANCELLED.into()));
    }

    /// Tells of each read, which then lasts until the test ends it. The other
    /// end of `asked` learns when nothing reads any more.
    struct Held {
        asked: Sender<()>,
        go_on: Receiver<()>,
    }

    impl Read for Held {
        fn read(&mut self, chunk: &mut [u8]) -> std::io::Result<usize> {
            let _ = self.asked.send(());
            let _ = self.go_on.recv();
            Ok(chunk.len())
        }
    }

    /// A plugin whose file is the one in `HELD`.
    struct Reading;

    static HELD: Mutex<Option<Held>> = Mutex::new(None);

    impl Controller for Reading {
        type Local = ();
        type Shared = ();
    }

    impl NativeMethods for Reading {
        async fn choose_ir(
            _: AsyncTaskContext<Self>,
            _: IrSide,
            _: bool,
        ) -> Result<IrResult, Error> {
            let held = HELD.lock().unwrap().take().unwrap();
            let _ = detached(|cancelled| read_bounded(held, cancelled)).await;
            Ok(IrResult::default())
        }

        async fn load_ir(
            _: AsyncTaskContext<Self>,
            _: IrSide,
            _: bool,
            _: String,
            _: Vec<u8>,
        ) -> Result<IrResult, Error> {
            Ok(IrResult::default())
        }

        fn sync_irs(_: &mut TaskContext<'_, Self>, _: f64) {}
        fn preview_ir_trim(_: &mut TaskContext<'_, Self>, _: u32, _: u32, _: u32, _: i16) {}
    }

    #[test]
    fn blocked_read_does_not_block_shutdown() {
        let controller = TestController::<Reading>::new();
        let (asked, reads) = channel();
        // Dropped before the controller: a failure here ends the read.
        let (end_read, go_on) = channel();
        *HELD.lock().unwrap() = Some(Held { asked, go_on });
        let both = [to_bytes(&IrSide::Left), to_bytes(&true)].concat();
        controller.start("chooseIr", &both, 1).unwrap();
        reads.recv().unwrap();

        let args = [both, to_bytes(&String::new()), to_bytes(&Vec::<u8>::new())];
        controller.call_async("loadIr", &args.concat()).unwrap();
        controller.shutdown();

        end_read.send(()).unwrap();
        assert!(reads.recv().is_err(), "it read on");
    }
}
