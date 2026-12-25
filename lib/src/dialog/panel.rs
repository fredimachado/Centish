//! The life of macOS's file panel, without the panel itself (macos.rs), so
//! that it is tested on every system. What ends one:
//! - the player answers it: AppKit calls the block that holds its [`Reply`];
//! - the editor closes: Soundor drops the method's future on its worker, and
//!   [`Choice`] with it, which has the main thread cancel the panel;
//! - the plugin goes away: [`Kept`], in the controller's `LocalStore`, is
//!   dropped on the control thread and cancels it there and then, as the main
//!   thread may never get to anything asked of it later;
//! - it vanished without an answer: the next request, in [`open`], ends it.
use soundor::prelude::*;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};

pub const NOT_OPENED: &str = "The file dialog could not be opened. Try again.";
const OPEN_ALREADY: &str = "A file dialog is open already.";
const BROKE_OFF: &str = "The file dialog closed unexpectedly. Try again.";
const NOT_TOLD: &str = "The file dialog did not tell which file was chosen. Try again.";
const NOT_LOCAL: &str = "Only files on this computer can be loaded.";

/// A panel on the screen. Clones are the same one.
pub trait Panel: Clone + Send + 'static {
    fn is_visible(&self) -> bool;
    /// On the control thread only.
    fn cancel(&self);
    /// From any thread, without waiting for it.
    fn cancel_later(&self);
}

/// What the panel tells of the player's choice.
pub struct Url {
    pub is_file: bool,
    pub path: Option<PathBuf>,
}

enum PanelResult {
    Pending(Option<Waker>),
    Finished(Result<Option<PathBuf>, String>),
    /// Nobody waits for it any more.
    Cancelled,
}

/// One request for a file, with a panel of its own: a late answer of another
/// panel cannot reach it.
struct Request {
    result: Mutex<PanelResult>,
    /// Whether the panel itself has ended.
    closed: AtomicBool,
}

impl Request {
    fn lock(&self) -> MutexGuard<'_, PanelResult> {
        self.result.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn is_pending(&self) -> bool {
        matches!(*self.lock(), PanelResult::Pending(_))
    }

    /// The only way out of `Pending`: `None` when something else ended it before.
    fn end(&self, result: PanelResult) -> Option<Option<Waker>> {
        let mut current = self.lock();
        let PanelResult::Pending(waker) = &mut *current else {
            return None;
        };
        let waker = waker.take();
        *current = result;
        Some(waker)
    }

    fn finish(&self, result: Result<Option<PathBuf>, String>) {
        if let Some(waker) = self.end(PanelResult::Finished(result)).flatten() {
            waker.wake();
        }
    }
}

/// The panel's end of its request. Freed without an answer, it tells that too.
pub struct Reply(Arc<Request>);

impl Reply {
    /// Takes AppKit's `NSModalResponse`, and the URL if that asks for one.
    pub fn give(&self, response: isize, url: impl FnOnce() -> Option<Url>) {
        self.0.closed.store(true, Relaxed);
        self.0.finish(outcome(response, url));
    }
}

impl Drop for Reply {
    fn drop(&mut self) {
        self.0.finish(Err(BROKE_OFF.into()));
    }
}

/// Only Cancel is silent.
fn outcome(response: isize, url: impl FnOnce() -> Option<Url>) -> Result<Option<PathBuf>, String> {
    const CANCEL: isize = 0;
    const OK: isize = 1;
    let url = match response {
        OK => url().ok_or(NOT_TOLD)?,
        CANCEL => return Ok(None),
        _ => return Err(BROKE_OFF.into()),
    };
    if !url.is_file {
        return Err(NOT_LOCAL.into());
    }
    url.path.map(Some).ok_or_else(|| NOT_TOLD.into())
}

/// The panel opened last, for the controller's `LocalStore`.
pub struct Kept<P: Panel>(Option<Opened<P>>);

impl<P: Panel> Default for Kept<P> {
    fn default() -> Self {
        Self(None)
    }
}

struct Opened<P: Panel> {
    panel: P,
    request: Arc<Request>,
}

impl<P: Panel> Drop for Opened<P> {
    fn drop(&mut self) {
        if !self.request.closed.load(Relaxed) {
            self.panel.cancel();
        }
    }
}

/// The player's answer, awaited without holding up a thread.
struct Choice<P: Panel> {
    panel: P,
    request: Arc<Request>,
}

impl<P: Panel> Future for Choice<P> {
    type Output = Result<Option<PathBuf>, String>;

    fn poll(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
        match &mut *self.request.lock() {
            PanelResult::Pending(waker) => {
                *waker = Some(context.waker().clone());
                Poll::Pending
            }
            PanelResult::Finished(result) => Poll::Ready(result.clone()),
            // Only by the drop of this.
            PanelResult::Cancelled => Poll::Ready(Ok(None)),
        }
    }
}

impl<P: Panel> Drop for Choice<P> {
    fn drop(&mut self) {
        if self.request.end(PanelResult::Cancelled).is_some() {
            self.panel.cancel_later();
        }
    }
}

/// Has the control thread open a panel with `begin`, and awaits its answer:
/// `None` for Cancel. Dropped before the panel is open, it opens none.
pub async fn choose<C: Controller, P: Panel>(
    ctx: &AsyncTaskContext<C>,
    kept: impl FnOnce(&mut C::Local) -> &mut Kept<P> + Send + 'static,
    begin: impl FnOnce(Reply) -> Result<P, String> + Send + 'static,
) -> Result<Option<PathBuf>, String> {
    ctx.schedule(|ctx| open(kept(ctx.store.local), begin))
        .await
        .map_err(|_| NOT_OPENED)??
        .await
}

fn open<P: Panel>(
    kept: &mut Kept<P>,
    begin: impl FnOnce(Reply) -> Result<P, String>,
) -> Result<Choice<P>, String> {
    if let Some(last) = &kept.0
        && last.request.is_pending()
        && last.panel.is_visible()
    {
        return Err(OPEN_ALREADY.into());
    }
    // One that is still closing, or went without an answer: nobody is to wait
    // for that any longer, nor to get it late.
    if let Some(last) = kept.0.take() {
        last.request.finish(Err(BROKE_OFF.into()));
    }
    let request = Arc::new(Request {
        result: Mutex::new(PanelResult::Pending(None)),
        closed: AtomicBool::new(false),
    });
    let panel = begin(Reply(request.clone()))?;
    kept.0 = Some(Opened {
        panel: panel.clone(),
        request: request.clone(),
    });
    Ok(Choice { panel, request })
}

#[cfg(test)]
mod tests {
    use super::*;
    use soundor::testing::TestController;
    use soundor::types::{IrResult, IrSide};
    use soundor::wire::to_bytes;
    use std::sync::mpsc::{Receiver, Sender, channel};
    use std::thread::ThreadId;
    use std::time::{Duration, Instant};

    const CANCEL: isize = 0;
    const OK: isize = 1;
    const ABORT: isize = -1001;

    #[derive(Debug, PartialEq)]
    enum Event {
        Opened(ThreadId),
        CancelledLater,
        Cancelled,
    }

    /// A panel of this test's. `reply` goes with its answer, or stays for good.
    #[derive(Clone)]
    struct Fake(Arc<Shown>);

    struct Shown {
        visible: AtomicBool,
        reply: Mutex<Option<Reply>>,
        events: Mutex<Sender<Event>>,
    }

    impl Fake {
        fn tell(&self, event: Event) {
            let _ = self.0.events.lock().unwrap().send(event);
        }

        fn answer(&self, response: isize, path: Option<&str>) {
            self.0.visible.store(false, Relaxed);
            let reply = self.0.reply.lock().unwrap();
            reply.as_ref().unwrap().give(response, || {
                Some(Url {
                    is_file: true,
                    path: path.map(PathBuf::from),
                })
            });
        }
    }

    impl Panel for Fake {
        fn is_visible(&self) -> bool {
            self.0.visible.load(Relaxed)
        }
        fn cancel(&self) {
            self.tell(Event::Cancelled);
        }
        fn cancel_later(&self) {
            self.tell(Event::CancelledLater);
        }
    }

    /// What the tests see of the panels, in the order they were opened.
    struct Screen {
        panels: Mutex<Vec<Fake>>,
        tell: Mutex<Sender<Event>>,
        events: Mutex<Receiver<Event>>,
    }

    impl Default for Screen {
        fn default() -> Self {
            let (tell, events) = channel();
            Self {
                panels: Mutex::default(),
                tell: Mutex::new(tell),
                events: Mutex::new(events),
            }
        }
    }

    impl Screen {
        fn open(&self, reply: Reply) -> Fake {
            let panel = Fake(Arc::new(Shown {
                visible: AtomicBool::new(true),
                reply: Mutex::new(Some(reply)),
                events: Mutex::new(self.tell.lock().unwrap().clone()),
            }));
            panel.tell(Event::Opened(std::thread::current().id()));
            self.panels.lock().unwrap().push(panel.clone());
            panel
        }

        fn panel(&self, index: usize) -> Fake {
            self.panels.lock().unwrap()[index].clone()
        }

        fn events(&self) -> Vec<Event> {
            self.events.lock().unwrap().try_iter().collect()
        }
    }

    /// A plugin whose panels are on its [`Screen`].
    struct Choosing;

    impl Controller for Choosing {
        type Local = Kept<Fake>;
        type Shared = Arc<Screen>;
    }

    async fn ask(ctx: AsyncTaskContext<Choosing>) -> Result<Option<PathBuf>, String> {
        let screen = Arc::clone(&ctx.store.shared);
        choose(&ctx, |kept| kept, move |reply| Ok(screen.open(reply))).await
    }

    impl NativeMethods for Choosing {
        async fn choose_ir(
            ctx: AsyncTaskContext<Self>,
            _: IrSide,
            _: bool,
        ) -> Result<IrResult, Error> {
            let _ = ask(ctx).await;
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

    type Asked = Pin<Box<dyn Future<Output = Result<Option<PathBuf>, String>>>>;

    fn poll(asked: &mut Asked) -> Poll<Result<Option<PathBuf>, String>> {
        asked.as_mut().poll(&mut Context::from_waker(Waker::noop()))
    }

    /// Asks for a file, up to a panel that is open.
    fn opened(controller: &TestController<Choosing>) -> Asked {
        let mut asked: Asked = Box::pin(ask(controller.async_context()));
        assert!(poll(&mut asked).is_pending());
        assert_eq!(controller.run_until_idle(), 1);
        assert!(poll(&mut asked).is_pending());
        asked
    }

    #[test]
    fn panel_closes_with_its_owner() {
        let here = || Event::Opened(std::thread::current().id());
        let controller = TestController::<Choosing>::new();
        let screen = Arc::clone(&controller.async_context().store.shared);

        // Before it is open: none opens.
        let mut asked: Asked = Box::pin(ask(controller.async_context()));
        assert!(poll(&mut asked).is_pending());
        drop(asked);
        controller.run_until_idle();
        assert_eq!(screen.events(), []);

        // While it opens, and while it is open.
        let mut asked: Asked = Box::pin(ask(controller.async_context()));
        assert!(poll(&mut asked).is_pending());
        controller.run_until_idle();
        drop(asked);
        assert_eq!(screen.events(), [here(), Event::CancelledLater]);
        screen.panel(0).answer(CANCEL, None);
        drop(opened(&controller));
        assert_eq!(screen.events(), [here(), Event::CancelledLater]);

        // The editor is back before that one has closed, whose answer comes late.
        let mut asked = opened(&controller);
        assert_eq!(screen.events(), [Event::Cancelled, here()]);
        screen.panel(1).answer(OK, Some("late.wav"));
        assert!(poll(&mut asked).is_pending());

        // Nothing is left to cancel after an answer.
        screen.panel(2).answer(OK, Some("Cab.wav"));
        assert_eq!(poll(&mut asked), Poll::Ready(Ok(Some("Cab.wav".into()))));
        drop(asked);
        drop(controller);
        assert_eq!(screen.events(), []);
    }

    #[test]
    fn panel_holds_up_neither_worker_nor_shutdown() {
        let controller = TestController::<Choosing>::new();
        let screen = Arc::clone(&controller.async_context().store.shared);
        let both = [to_bytes(&IrSide::Left), to_bytes(&true)].concat();
        controller.start("chooseIr", &both, 1).unwrap();
        let begun = Instant::now();
        while screen.panels.lock().unwrap().is_empty() {
            assert!(begun.elapsed() < Duration::from_secs(10), "no panel");
            controller.run_until_idle();
            std::thread::yield_now();
        }
        // Asked for on the worker, opened here.
        let here = std::thread::current().id();
        assert_eq!(screen.events(), [Event::Opened(here)]);

        // The same worker does something else meanwhile.
        let args = [both, to_bytes(&String::new()), to_bytes(&Vec::<u8>::new())];
        controller.call_async("loadIr", &args.concat()).unwrap();

        // The main thread gets to nothing any more, and the panel never answers.
        controller.shutdown();
        assert_eq!(screen.events(), [Event::CancelledLater]);
        drop(controller);
        assert_eq!(screen.events(), [Event::Cancelled]);
        // Or it does, when all is gone.
        screen.panel(0).answer(OK, Some("late.wav"));
        assert_eq!(screen.events(), []);
    }

    #[test]
    fn panel_refuses_invalid_results() {
        let url = |is_file, path: Option<&str>| {
            Some(Url {
                is_file,
                path: path.map(PathBuf::from),
            })
        };
        let error = |text: &str| Err(text.to_owned());
        let controller = TestController::<Choosing>::new();
        let screen = Arc::clone(&controller.async_context().store.shared);
        for (case, response, url, expected) in [
            (
                "a file",
                OK,
                url(true, Some("Cab.wav")),
                Ok(Some("Cab.wav".into())),
            ),
            ("Cancel", CANCEL, None, Ok(None)),
            ("Cancel of a choice", CANCEL, url(true, Some("a")), Ok(None)),
            ("no URL", OK, None, error(NOT_TOLD)),
            ("no path", OK, url(true, None), error(NOT_TOLD)),
            ("a server's", OK, url(false, Some("a")), error(NOT_LOCAL)),
            ("not displayed", ABORT, None, error(BROKE_OFF)),
            ("unknown", 1000, url(true, Some("a")), error(BROKE_OFF)),
        ] {
            let mut asked = opened(&controller);
            let panel = screen.panels.lock().unwrap().pop().unwrap();
            let reply = panel.0.reply.lock().unwrap().take().unwrap();
            reply.give(response, || url);
            // Only the first answer counts.
            reply.give(OK, other);
            assert_eq!(poll(&mut asked), Poll::Ready(expected), "{case}");
        }

        // The block goes without a call.
        let mut asked = opened(&controller);
        let panel = screen.panel(0);
        drop(panel.0.reply.lock().unwrap().take());
        assert_eq!(poll(&mut asked), Poll::Ready(error(BROKE_OFF)));

        // One at a time, and the one that is open still answers.
        let mut asked = opened(&controller);
        let second = controller.block_on(ask(controller.async_context()));
        assert_eq!(second, error(OPEN_ALREADY));
        screen.panel(1).answer(OK, Some("Cab.wav"));
        assert_eq!(poll(&mut asked), Poll::Ready(Ok(Some("Cab.wav".into()))));

        // One that went without a word does not keep the next from opening, and
        // is waited for no longer, whether its answer never comes or comes late.
        for (index, late) in [(2, false), (4, true)] {
            let mut gone = opened(&controller);
            screen.panel(index).0.visible.store(false, Relaxed);
            let mut asked = opened(&controller);
            if late {
                screen.panel(index).answer(OK, Some("late.wav"));
            }
            assert_eq!(poll(&mut gone), Poll::Ready(error(BROKE_OFF)), "{late}");
            assert!(poll(&mut asked).is_pending());
            screen.panel(index + 1).answer(CANCEL, None);
            assert_eq!(poll(&mut asked), Poll::Ready(Ok(None)));
        }

        // None opens: not the main thread, or not any more.
        let ctx = controller.async_context();
        let refused = choose(&ctx, |kept| kept, |_| Err("no main thread".to_owned()));
        assert_eq!(controller.block_on(refused), error("no main thread"));
        controller.shutdown();
        assert_eq!(controller.block_on(ask(ctx)), error(NOT_OPENED));
    }

    fn other() -> Option<Url> {
        Some(Url {
            is_file: true,
            path: Some("other.wav".into()),
        })
    }
}
