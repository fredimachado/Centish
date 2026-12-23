//! The system's file dialog, for the impulse response to load. Soundor 0.23
//! has none of its own. Nothing here runs on the audio thread.
use crate::PluginController;
use crate::ir::{MAX_FILE, TOO_LARGE};
use soundor::prelude::AsyncTaskContext;
use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, OnceLock};

type Context = AsyncTaskContext<PluginController>;

/// The chosen WAV's name and bytes; `None` when the dialog was cancelled.
pub async fn choose_wav(ctx: &Context) -> Result<Option<(String, Vec<u8>)>, String> {
    choose(pin_picker_module, async || pick(ctx).await, cancelled).await
}

/// Opens the dialog only once the module is pinned: the dialog, and then the
/// reading, run code of it on threads that may outlive the plugin.
/// Nothing chosen may also mean that there was no dialog: `cancelled` tells.
async fn choose(
    pin: impl FnOnce() -> Result<(), String>,
    pick: impl AsyncFnOnce() -> Result<Option<PathBuf>, String>,
    cancelled: impl AsyncFnOnce() -> Result<(), String>,
) -> Result<Option<(String, Vec<u8>)>, String> {
    pin()?;
    match pick().await? {
        Some(path) => read(path).await.map(Some),
        None => cancelled().await.map(|()| None),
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

#[cfg(target_os = "macos")]
use macos::pick;

#[cfg(not(target_os = "macos"))]
async fn pick(_: &Context) -> Result<Option<PathBuf>, String> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_title("Load an impulse response")
        .add_filter("WAV", &["wav", "WAV"]);
    #[cfg(windows)]
    let dialog = match windows::Host::window() {
        Some(host) => dialog.set_parent(&host),
        None => dialog,
    };
    let file = dialog.pick_file().await;
    Ok(file.map(|file| file.path().to_owned()))
}

/// Fails when no dialog can have been open: on Linux, rfd answers that as it
/// does Cancel. One that broke off while it was open still counts as Cancel.
async fn cancelled() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    linux::cancelled(linux::Programs::default()).await?;
    Ok(())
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

#[cfg(any(target_os = "macos", test))]
mod panel;

/// What the programs that open Linux's dialogs answer, and what it means.
#[cfg(any(target_os = "linux", test))]
mod availability {
    pub const NO_DIALOG: &str =
        "No file dialog could be opened. Install zenity or an XDG desktop portal.";
    pub const NOT_KNOWN: &str = "The file dialog may not be available. Try again.";

    /// Whether a dialog can open.
    #[derive(PartialEq)]
    pub enum Availability {
        Available,
        Unavailable,
        Unknown,
    }

    /// What came of running a program.
    pub enum Answer {
        /// There is none, or the system cannot run it.
        Missing,
        /// It ended: well, or with this complaint.
        Ended(Result<(), String>),
        /// It did not end in time, or how it ended is not known.
        Lost,
    }

    use Availability::*;

    impl Availability {
        /// Of the portal's dialog, by what `dbus-send` answers.
        pub fn of_portal(answer: &Answer) -> Self {
            match answer {
                Answer::Ended(Ok(())) => Available,
                Answer::Ended(Err(complaint)) if no_portal(complaint) => Unavailable,
                // Without dbus-send, rfd can still have asked the portal.
                _ => Unknown,
            }
        }

        /// Of zenity's dialog, by how zenity itself runs.
        pub fn of_zenity(answer: &Answer) -> Self {
            match answer {
                Answer::Ended(Ok(())) => Available,
                Answer::Ended(Err(_)) | Answer::Missing => Unavailable,
                Answer::Lost => Unknown,
            }
        }

        /// Of two dialogs, one of which is enough.
        pub fn or(self, other: Self) -> Self {
            match (self, other) {
                (Available, _) | (_, Available) => Available,
                (Unavailable, Unavailable) => Unavailable,
                _ => Unknown,
            }
        }

        /// What the player reads when nothing was chosen: nothing after Cancel.
        pub fn explain(self) -> Result<(), String> {
            match self {
                Available => Ok(()),
                Unavailable => Err(NO_DIALOG.into()),
                Unknown => Err(NOT_KNOWN.into()),
            }
        }
    }

    /// Whether `dbus-send` complains that there is no bus, no portal, or one
    /// that opens no files, and not that asking failed. What follows these
    /// words may be translated.
    fn no_portal(complaint: &str) -> bool {
        complaint.lines().any(|line| {
            let error = line.strip_prefix("Error org.freedesktop.DBus.Error.");
            match error.and_then(|error| error.split(':').next()) {
                Some("ServiceUnknown" | "InvalidArgs") => true,
                Some("UnknownObject" | "UnknownInterface") => true,
                Some("UnknownMethod" | "UnknownProperty") => true,
                // It cannot run, or ends at once.
                Some("Spawn.ExecFailed" | "Spawn.ChildExited") => true,
                Some(_) => false,
                None => line
                    .strip_prefix("Failed to open connection to \"session\" message bus: ")
                    .is_some_and(|why| {
                        why.starts_with("Failed to connect to socket ")
                            || why.starts_with("Unable to autolaunch a dbus-daemon without ")
                    }),
            }
        })
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::availability::{Answer, Availability};
    use std::io::{Error, ErrorKind, Read};
    use std::os::fd::OwnedFd;
    use std::os::unix::net::UnixStream;
    use std::path::PathBuf;
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
    use std::time::{Duration, Instant};

    /// What tells of rfd's dialogs, in the order rfd tries them.
    pub struct Programs {
        pub dbus_send: PathBuf,
        pub zenity: PathBuf,
        /// How long each may take.
        pub limit: Duration,
    }

    impl Default for Programs {
        fn default() -> Self {
            Self {
                dbus_send: "dbus-send".into(),
                zenity: "zenity".into(),
                limit: Duration::from_secs(2),
            }
        }
    }

    pub async fn cancelled(programs: Programs) -> Result<(), String> {
        let availability = super::detached(move |gone| programs.can_open(gone));
        availability.await.explain()
    }

    impl Programs {
        /// Runs `command` unseen, and keeps only the start of its complaint.
        fn run(&self, mut command: Command, cancelled: &AtomicBool) -> Answer {
            if cancelled.load(Relaxed) {
                return Answer::Lost;
            }
            // Not a pipe, which would be read until all that hold it have ended.
            let Ok((complaints, theirs)) = UnixStream::pair() else {
                return Answer::Lost;
            };
            command.stdin(Stdio::null()).stdout(Stdio::null());
            command.stderr(OwnedFd::from(theirs));
            let child = match command.spawn() {
                Ok(child) => child,
                Err(error) if cannot_run(&error) => return Answer::Missing,
                Err(_) => return Answer::Lost,
            };
            match wait(child, self.limit, cancelled) {
                Some(status) if status.success() => Answer::Ended(Ok(())),
                Some(_) => {
                    let mut said = vec![];
                    if complaints.set_nonblocking(true).is_ok() {
                        // An error means that this was all, and keeps it.
                        let _ = complaints.take(4096).read_to_end(&mut said);
                    }
                    Answer::Ended(Err(String::from_utf8_lossy(&said).into_owned()))
                }
                None => Answer::Lost,
            }
        }

        fn can_open(&self, cancelled: &AtomicBool) -> Availability {
            let mut portal = Command::new(&self.dbus_send);
            portal.args([
                "--session",
                "--print-reply",
                "--dest=org.freedesktop.portal.Desktop",
                "/org/freedesktop/portal/desktop",
                "org.freedesktop.DBus.Properties.Get",
                "string:org.freedesktop.portal.FileChooser",
                "string:version",
            ]);
            let portal = Availability::of_portal(&self.run(portal, cancelled));
            if portal == Availability::Available {
                return portal;
            }
            // That a file has this name does not tell that it runs.
            let mut zenity = Command::new(&self.zenity);
            zenity.arg("--version");
            portal.or(Availability::of_zenity(&self.run(zenity, cancelled)))
        }
    }

    /// Whether the program itself is at fault, and not a lack of resources.
    fn cannot_run(error: &Error) -> bool {
        const ENOEXEC: i32 = 8;
        matches!(
            error.kind(),
            ErrorKind::NotFound | ErrorKind::PermissionDenied
        ) || error.raw_os_error() == Some(ENOEXEC)
    }

    /// How `child` ended, or `None` after ending it: it took longer than
    /// `limit`, or nobody waits for the answer any more.
    pub fn wait(mut child: Child, limit: Duration, cancelled: &AtomicBool) -> Option<ExitStatus> {
        let begun = Instant::now();
        loop {
            match child.try_wait() {
                Ok(None) if cancelled.load(Relaxed) || begun.elapsed() >= limit => break,
                Ok(None) => std::thread::sleep(Duration::from_millis(10)),
                Ok(ended) => return ended,
                // The host reaped it: its number may be another program's now.
                Err(_) => return None,
            }
        }
        // What could not be ended is not waited for.
        let _ = child.kill().and_then(|()| child.wait());
        None
    }
}

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::Kept;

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
    #[cfg(target_os = "linux")]
    use std::time::Duration;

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
        let failed = |why: &str| Err::<Option<PathBuf>, _>(why.to_owned());
        for (pinned, picked, done, steps) in [
            (
                Ok(()),
                Ok(Some(path)),
                Ok(Some(bytes)),
                &["pin", "open"][..],
            ),
            (Ok(()), Ok(None), Ok(None), &["pin", "open"]),
            (
                Ok(()),
                failed("not open"),
                Err("not open".to_owned()),
                &["pin", "open"],
            ),
            (
                failed("no").map(|_| ()),
                Ok(None),
                Err("no".to_owned()),
                &["pin"],
            ),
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
                async || Ok(()),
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

    /// What dbus-send 1.12 says of the portal of a desktop without a file
    /// dialog, of a bus without a portal, and without a bus.
    const NO_FILE_CHOOSER: &str = "Error org.freedesktop.DBus.Error.InvalidArgs: \
        No such interface “org.freedesktop.portal.FileChooser”";
    const NO_PORTAL: &str = "Error org.freedesktop.DBus.Error.ServiceUnknown: \
        The name org.freedesktop.portal.Desktop was not provided by any .service files";
    const NO_BUS: &str = "Failed to open connection to \"session\" message bus: \
        Failed to connect to socket /nonexistent/bus: No such file or directory";
    const NO_ADDRESS: &str = "Failed to open connection to \"session\" message bus: \
        Unable to autolaunch a dbus-daemon without a $DISPLAY for X11";
    /// And of a bus that does not answer, or whose address it cannot read.
    const SILENT_BUS: &str = "Failed to open connection to \"session\" message bus: \
        Did not receive a reply. Possible causes include: the remote application did not \
        send a reply, the message bus security policy blocked the reply, the reply timeout \
        expired, or the network connection was broken.";
    const ODD_ADDRESS: &str = "Failed to open connection to \"session\" message bus: \
        Could not parse server address: Unknown address type (examples of valid types are \
        \"tcp\" and on UNIX \"unix\")";

    #[test]
    fn linux_distinguishes_absence_from_cancel() {
        use availability::{Answer, Availability, NO_DIALOG, NOT_KNOWN};
        let controller = TestController::<crate::PluginController>::new();
        let after = |cancelled: Result<(), String>| {
            let chosen = choose(|| Ok(()), async || Ok(None), async || cancelled);
            controller.block_on(chosen)
        };
        let works = || Answer::Ended(Ok(()));
        let fails = |complaint: &str| Answer::Ended(Err(complaint.to_owned()));
        let error = |name: &str| {
            fails(&format!(
                "a warning\nError org.freedesktop.DBus.Error.{name}: why\n"
            ))
        };
        let cancel = Ok(None);
        let absent = Err(NO_DIALOG.to_owned());
        let not_known = Err(NOT_KNOWN.to_owned());
        for (case, portal, zenity, expected) in [
            ("both", works(), works(), &cancel),
            ("portal", works(), Answer::Missing, &cancel),
            ("portal, broken zenity", works(), fails(""), &cancel),
            ("portal, slow zenity", works(), Answer::Lost, &cancel),
            ("zenity", fails(NO_PORTAL), works(), &cancel),
            ("zenity, no dbus-send", Answer::Missing, works(), &cancel),
            ("zenity, slow portal", Answer::Lost, works(), &cancel),
            ("zenity, failed query", error("NoReply"), works(), &cancel),
            ("neither", fails(NO_PORTAL), Answer::Missing, &absent),
            ("no bus", fails(NO_BUS), Answer::Missing, &absent),
            ("no address", fails(NO_ADDRESS), Answer::Missing, &absent),
            (
                "no portal of files",
                fails(NO_FILE_CHOOSER),
                Answer::Missing,
                &absent,
            ),
            (
                "empty portal",
                error("UnknownMethod"),
                Answer::Missing,
                &absent,
            ),
            (
                "broken portal",
                error("Spawn.ChildExited"),
                Answer::Missing,
                &absent,
            ),
            (
                "portal without its program",
                error("Spawn.ExecFailed"),
                Answer::Missing,
                &absent,
            ),
            (
                "broken zenity",
                fails(NO_PORTAL),
                fails("no library"),
                &absent,
            ),
            ("slow zenity", fails(NO_PORTAL), Answer::Lost, &not_known),
            ("no dbus-send", Answer::Missing, Answer::Missing, &not_known),
            ("slow portal", Answer::Lost, Answer::Missing, &not_known),
            ("no reply", error("NoReply"), Answer::Missing, &not_known),
            ("denied", error("AccessDenied"), fails(""), &not_known),
            ("silent bus", fails(SILENT_BUS), Answer::Missing, &not_known),
            (
                "odd address",
                fails(ODD_ADDRESS),
                Answer::Missing,
                &not_known,
            ),
            (
                "no process to spare",
                error("Spawn.ForkFailed"),
                Answer::Missing,
                &not_known,
            ),
            (
                "killed portal",
                error("Spawn.ChildSignaled"),
                Answer::Missing,
                &not_known,
            ),
            (
                "odd query",
                fails("something else"),
                Answer::Missing,
                &not_known,
            ),
            ("both slow", Answer::Lost, Answer::Lost, &not_known),
        ] {
            let portal = Availability::of_portal(&portal);
            let either = portal.or(Availability::of_zenity(&zenity));
            assert_eq!(&after(either.explain()), expected, "{case}");
        }

        #[cfg(target_os = "linux")]
        {
            const PORTAL: &str = r#"[ "$*" = "--session --print-reply \
--dest=org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop \
org.freedesktop.DBus.Properties.Get string:org.freedesktop.portal.FileChooser \
string:version" ] && echo '   variant       uint32 4'"#;
            const ZENITY: &str = r#"[ "$*" = --version ] && echo 4.0.1"#;
            const HANGS: &str = "exec sleep 60";
            // Its own child holds on to what it was given to complain to.
            const LEAVES_ONE: &str = "sleep 5 & exit 1";
            let says = |complaint: &str| format!("echo '{complaint}' >&2; exit 1");
            let (no_portal, chatty) = (&*says(NO_PORTAL), "exec yes >&2");
            let (soon, late) = (Duration::from_millis(50), Duration::from_secs(60));
            for (portal, zenity, limit, expected) in [
                (Some(PORTAL), Some(ZENITY), late, &cancel),
                (Some(PORTAL), None, late, &cancel),
                (Some(no_portal), Some(ZENITY), late, &cancel),
                (None, Some(ZENITY), late, &cancel),
                (Some(no_portal), None, late, &absent),
                (Some(no_portal), Some("exit 127"), late, &absent),
                (Some(no_portal), Some(LEAVES_ONE), late, &absent),
                (None, None, late, &not_known),
                (Some(LEAVES_ONE), None, late, &not_known),
                (Some(HANGS), None, soon, &not_known),
                (Some(chatty), None, soon, &not_known),
                (None, Some(HANGS), soon, &not_known),
            ] {
                let folder = Folder::new("centish programs");
                let programs = linux::Programs {
                    dbus_send: folder.0.join("dbus-send"),
                    zenity: folder.0.join("zenity"),
                    limit,
                };
                if let Some(script) = portal {
                    program(&programs.dbus_send, script);
                }
                if let Some(script) = zenity {
                    program(&programs.zenity, script);
                }
                let told = after(controller.block_on(linux::cancelled(programs)));
                assert_eq!(&told, expected, "{portal:?}, {zenity:?}");
            }
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_ends_only_the_program_that_hangs() {
        let sleep = || {
            let mut sleep = std::process::Command::new("sleep");
            sleep.arg("60").spawn().unwrap()
        };
        let (hangs, mut other) = (sleep(), sleep());
        let process = PathBuf::from(format!("/proc/{}", hangs.id()));
        let (tell, ended) = channel();
        std::thread::spawn(move || tell.send(linux::wait(hangs, Duration::ZERO, &NEVER)));
        let ended = ended.recv_timeout(Duration::from_secs(10));
        let spared = other.try_wait().unwrap().is_none();
        other.kill().unwrap();
        other.wait().unwrap();
        assert_eq!(ended, Ok(None), "it was waited for");
        assert!(!process.exists(), "it was left behind");
        assert!(spared, "another program was ended");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_program_that_hangs_holds_up_nothing() {
        const LIMIT: Duration = Duration::from_secs(60);
        const SOON: Duration = Duration::from_secs(10);
        let controller = TestController::<crate::PluginController>::new();
        let folder = Folder::new("centish hangs");
        let programs = |name: &str| linux::Programs {
            dbus_send: folder.0.join(name),
            zenity: folder.0.join("zenity"),
            limit: LIMIT,
        };
        // The program has it open for as long as it runs.
        let pipe = folder.0.join("pipe");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        let hangs = programs("hangs");
        let script = format!("exec 3> '{}'; echo >&3; exec sleep 100", pipe.display());
        program(&hangs.dbus_send, &script);
        let (tell, told) = channel();
        std::thread::spawn(move || {
            let mut pipe = File::open(pipe).unwrap();
            while tell.send(pipe.read(&mut [0]).unwrap()).is_ok() {}
        });
        let mut asked = Box::pin(linux::cancelled(hangs));
        let mut context = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(asked.as_mut().poll(&mut context).is_pending());
        assert_eq!(told.recv_timeout(SOON), Ok(1), "it never ran");

        let next = programs("next");
        program(&next.dbus_send, "exit 0");
        assert_eq!(controller.block_on(linux::cancelled(next)), Ok(()));

        // As when the plugin ends.
        drop(asked);
        assert_eq!(told.recv_timeout(SOON), Ok(0), "it ran on");
    }

    /// Writes a program that `sh` runs. Another process does: one that a test
    /// starts meanwhile could inherit the open file, which then cannot run.
    #[cfg(target_os = "linux")]
    fn program(path: &Path, script: &str) {
        let write = r#"printf '#!/bin/sh\n%s\n' "$1" > "$0" && chmod +x "$0""#;
        let mut sh = std::process::Command::new("sh");
        let written = sh.args(["-c", write]).arg(path).arg(script).status();
        assert!(written.unwrap().success());
    }

    /// Through the real rfd and the real method, up to the words that the
    /// editor saves. Each case is a process with programs of its own.
    #[cfg(target_os = "linux")]
    #[test]
    fn linux_selection_reaches_the_editor() {
        const TEST: &str = "dialog::tests::linux_selection_reaches_the_editor";
        const CHOSEN: &str = "CENTISH_TEST_CHOSEN";
        const SAID: &str = "CENTISH_TEST_SAID";
        if let Ok(said) = std::env::var(SAID) {
            let controller = TestController::<crate::PluginController>::new();
            let context = controller.async_context();
            let chosen = crate::PluginController::choose_ir(context, IrSide::Left, true);
            let result = controller.block_on(chosen).unwrap();
            assert_eq!(result.error, said);
            let ir = crate::Ir::from_words(&result.state).map(|ir| (ir.name, ir.samples));
            let name = std::env::var(CHOSEN).ok();
            assert_eq!(ir, name.map(|name| (name, vec![0.5, -0.25])));
            return;
        }
        let folder = Folder::new("centish chosen");
        let programs = folder.0.join("programs");
        std::fs::create_dir(&programs).unwrap();
        let run = |chosen: Option<&str>, said: &str| {
            let mut test = std::process::Command::new(std::env::current_exe().unwrap());
            test.args([TEST, "--exact", "--nocapture"])
                .env("PATH", &programs)
                .env("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent")
                .env(SAID, said);
            if let Some(name) = chosen {
                test.env(CHOSEN, name);
            }
            let ran = test.output().unwrap();
            let out = String::from_utf8_lossy(&ran.stdout);
            let error = String::from_utf8_lossy(&ran.stderr);
            // A name that matches no test would succeed too.
            let passed = ran.status.success() && out.contains("1 passed");
            assert!(passed, "{chosen:?}, {said:?}: {out}{error}");
        };

        // No bus, and first no zenity either.
        let no_bus = format!("echo '{NO_BUS}' >&2; exit 1");
        program(&programs.join("dbus-send"), &no_bus);
        run(None, availability::NO_DIALOG);
        for name in ["Cab", "My 4x12  Cab", "Schöne Box \u{7bb1} \u{1f3b8}"] {
            let path = folder.0.join(format!("{name}.wav"));
            let spec = hound::WavSpec {
                channels: 1,
                sample_rate: 48_000,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Float,
            };
            let mut wav = hound::WavWriter::create(&path, spec).unwrap();
            for x in [0.5_f32, -0.25] {
                wav.write_sample(x).unwrap();
            }
            wav.finalize().unwrap();
            let zenity = format!("printf '%s\\n' '{}'", path.display());
            program(&programs.join("zenity"), &zenity);
            run(Some(name), "");
        }
        // Cancel, of a zenity that works.
        program(&programs.join("zenity"), r#"[ "$*" = --version ]"#);
        run(None, "");
    }
}
