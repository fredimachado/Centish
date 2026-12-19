//! Opens Centish in Soundor's VST3 host: `centish [--check] [audio file]`.
//!
//! It speaks the host's SVH1 control protocol (version 1) over the host's
//! stdin and stdout, as `standalone/Centish.cs` does on Windows, and checks
//! the protocol version at startup. Without a file the host listens to the
//! microphone, and no audio device opens until Play is pressed. `--check`
//! loads the plug-in (without its window), verifies the initial audio settings
//! and shuts down.
//!
//! The host and `Centish.vst3` sit beside the launcher (Linux), or in the
//! app's `Contents/Resources` (macOS).

use std::error::Error;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const MAGIC: &[u8; 4] = b"SVH1";
const MAX_HEADER: usize = 1_048_576;
const PROTOCOL: i64 = 1;

fn send(pipe: &mut ChildStdin, id: u32, method: &str, params: Value) -> Result<()> {
    let data = serde_json::to_vec(&json!({ "id": id, "method": method, "params": params }))?;
    let mut frame = Vec::with_capacity(12 + data.len());
    frame.extend_from_slice(MAGIC);
    frame.extend_from_slice(&(data.len() as i32).to_le_bytes());
    frame.extend_from_slice(&0i32.to_le_bytes()); // control messages have no binary payload
    frame.extend_from_slice(&data);
    pipe.write_all(&frame)?;
    pipe.flush()?;
    Ok(())
}

fn read(pipe: &mut ChildStdout) -> Result<Value> {
    let mut head = [0u8; 12];
    pipe.read_exact(&mut head)
        .map_err(|_| "The Soundor host stopped or returned an invalid message.")?;
    if &head[..4] != MAGIC {
        return Err("The Soundor host stopped or returned an invalid message.".into());
    }
    let length = i32::from_le_bytes(head[4..8].try_into()?);
    let payload = i32::from_le_bytes(head[8..12].try_into()?);
    if length < 0 || length as usize > MAX_HEADER || payload != 0 {
        return Err("Unexpected Soundor control frame.".into());
    }
    let mut body = vec![0u8; length as usize];
    pipe.read_exact(&mut body)?;
    let frame: Value = serde_json::from_slice(&body)?;
    if let Some(error) = frame.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("The Soundor host reported an error.");
        return Err(message.into());
    }
    Ok(frame)
}

/// The folder holding `host/` and `Centish.vst3`: beside the launcher, or in
/// a macOS app's Resources.
fn locate(exe: &Path) -> Result<PathBuf> {
    let dir = exe.parent().ok_or("Cannot find the launcher's folder.")?;
    let name = if cfg!(windows) {
        "soundor-vst3-host.exe"
    } else {
        "soundor-vst3-host"
    };
    [dir.to_path_buf(), dir.join("../Resources")]
        .into_iter()
        .find(|root| root.join("host").join(name).is_file() && root.join("Centish.vst3").exists())
        .ok_or_else(|| "Keep Centish.vst3 and the host folder beside Centish.".into())
}

fn run(file: Option<PathBuf>, check: bool) -> Result<()> {
    let root = locate(&std::env::current_exe()?.canonicalize()?)?.canonicalize()?;
    let name = if cfg!(windows) {
        "soundor-vst3-host.exe"
    } else {
        "soundor-vst3-host"
    };
    let mut command = Command::new(root.join("host").join(name));
    command
        .arg("--ui")
        .current_dir(&root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // no console window
    let mut host = command
        .spawn()
        .map_err(|e| format!("Could not start the Soundor host: {e}"))?;
    let result = converse(&mut host, &root, file, check);
    if result.is_err() {
        let _ = host.kill();
    }
    let _ = host.wait();
    result
}

fn converse(host: &mut Child, root: &Path, file: Option<PathBuf>, check: bool) -> Result<()> {
    let mut input = host.stdin.take().ok_or("No host stdin.")?;
    let mut output = host.stdout.take().ok_or("No host stdout.")?;

    let hello = read(&mut output)?;
    let protocol = hello.pointer("/params/protocol").and_then(Value::as_i64);
    if hello["event"] != "hello" || protocol != Some(PROTOCOL) {
        return Err("Incompatible Soundor host.".into());
    }
    send(
        &mut input,
        1,
        "load",
        json!({
            "path": root.join("Centish.vst3"), "sampleRate": 48000, "blockSize": 128,
            "openEditor": !check, "presentation": "host",
        }),
    )?;

    // No audio device is opened until the player presses Play.
    let source = if file.is_some() { "file" } else { "microphone" };
    loop {
        let packet = read(&mut output)?;
        if let Some(event) = packet.get("event") {
            if event == "editorClosed" {
                break;
            }
            continue;
        }
        match packet.get("id").and_then(Value::as_u64) {
            Some(1) => send(
                &mut input,
                2,
                "setAudio",
                json!({
                    "input": source, "file": file, "muted": false, "volume": 0.55,
                }),
            )?,
            Some(2) if check => {
                let state = &packet["result"];
                if state["running"] != false || state["input"] != source {
                    return Err("Unexpected initial audio settings.".into());
                }
                break;
            }
            _ => {}
        }
    }
    send(&mut input, 3, "shutdown", json!({}))?;
    drop(input);
    let deadline = Instant::now() + Duration::from_secs(6);
    loop {
        if let Some(status) = host.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err(format!("Host exit code {status}").into())
            };
        }
        if Instant::now() >= deadline {
            return Err("The host did not close in time.".into());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// A desktop launch has no terminal to show an error in.
fn report(message: &str) {
    eprintln!("Centish: {message}");
    if cfg!(target_os = "macos") {
        let script = format!(
            "display dialog {} with title \"Centish\" buttons {{\"OK\"}} with icon stop",
            json!(message)
        );
        let _ = Command::new("osascript").args(["-e", &script]).status();
    } else if cfg!(target_os = "linux") {
        let shown = Command::new("zenity")
            .args(["--error", "--title=Centish", "--text"])
            .arg(message)
            .status();
        if shown.is_err() {
            let _ = Command::new("kdialog")
                .args(["--error"])
                .arg(message)
                .status();
        }
    }
}

fn main() {
    let mut args = std::env::args_os().skip(1).peekable();
    let check = args.peek().is_some_and(|a| a == "--check");
    if check {
        args.next();
    }
    // A macOS launch from Finder passes a process serial number; ignore it.
    let file = args
        .find(|a| !a.to_string_lossy().starts_with("-psn"))
        .map(PathBuf::from);
    let file = file.map(|f| f.canonicalize().unwrap_or(f));
    if let Err(error) = run(file, check) {
        if check {
            eprintln!("{error}");
        } else {
            report(&error.to_string());
        }
        std::process::exit(1);
    }
}
