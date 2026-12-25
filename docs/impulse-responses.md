# Cabinet impulse responses

Centish has a cabinet and microphone sound built in. You can put your own in its place by loading an impulse response (IR), a short WAV file that holds the sound of a speaker cabinet and a microphone. The VST3, Centish Live and the browser version all do it.

![The cabinet strip with a loaded response: L+R, the file's name, Built-in, Load IR, the level and LINK L/R](impulse-responses.png)

## Before you go back to an older version

**Centish 0.11.0 can erase your loaded responses for good, without telling you.** It does not know about them. It opens a session that has them without a word and plays the built-in cabinet.

A change is enough. Turn a knob, load a preset or click A or B, then save, and every loaded response is gone from that session. Playing a project that automates any Centish control counts as a change, even if you touch nothing. There is no message and no way to get them back. A copy of the project is what protects you.

- Keep your WAV files.
- Keep a copy of a project before you open it in 0.11.0.
- Centish Live saves by itself when you close it. Before you run 0.11.0, copy `Live.xml` somewhere else. It is in `%APPDATA%\Centish` on Windows, `~/Library/Application Support/Centish` on macOS and `~/.config/Centish` on Linux.

Treat any version older than 0.11.0 the same way.

## Load a response

1. Find the strip under the rack, to the left of the **CAB** button. It says **L+R** and **Built-in cabinet**.
2. Click **Load IR** and pick a WAV.
3. The file's name takes the place of **Built-in cabinet**, and a level and a **Built-in** button appear.

**CAB** has to be on for you to hear it. Cancel leaves everything as it was. You can load while you play, and the cabinets crossfade. There is no drag and drop.

**Built-in** takes you back to Centish's own cabinet.

## Which files work

- WAV, mono or stereo.
- PCM of 8, 16, 24 or 32 bits, or float of 32 or 64 bits.
- Sample rates from 8 kHz to 192 kHz.
- Up to 16 MiB.

AIFF, FLAC, MP3, compressed WAV and files with more than two channels do not load.

Centish keeps the first 200 ms of a file. A longer one gets a 5 ms fade at the end of that, and the strip says **Cut to its first 200 ms.**

When the session runs at the file's sample rate, Centish plays it sample for sample. At any other rate it resamples it, and the response then starts 4 of the file's samples later, under 0.1 ms for files at 44.1 kHz and up. Either way your DAW gets no extra latency to make up for.

Your response takes the place of the whole built-in cabinet, which also evens out the upper harmonics and adds a little low resonance as a chord starts. The mild compression after the cabinet and **Output** work on your response as before.

## Level

When you load a file, Centish sets its level so that it sounds about as loud as the built-in cabinet. That is a starting point, matched on the default sound. On other settings, Clean Rhythm for one, it can come out louder or quieter, so set it by ear.

- Drag the thumb under **Built-in**. The arrow keys and the mouse wheel move it in steps of 0.5 dB.
- The range is -36.0 to +12.0 dB.
- **0.0 dB** is the file as it was recorded. To go there, double click the thumb, or press Delete or Backspace while the level has the focus.

The level is not a host parameter, so a DAW cannot automate it.

## Left, right and stereo files

The two sides are the two voices of **Double**. **LINK L/R** is on to start with, so both play the same response.

- Click **LINK L/R** to give each side its own. Both start with what you had. The **L** and **R** switch that appears in the strip picks the side that **Load IR**, **Built-in** and the level work on. It is not the **L | R** above the input graph, which picks input settings.
- Click **LINK L/R** again to link them. Both sides keep what the left one had. **Undo** brings the right one back.

A stereo file depends on the link:

- **Linked.** The left channel goes to the left side and the right channel to the right. Centish unlinks the sides and they share one level, and the strip says **Stereo, one level.** Load something else into one side and each has its own level again.
- **Unlinked.** Only the left channel goes to the side shown, and the strip says **Left channel only: sides not linked.** To load both channels, link the sides first.

With **Double** on and the sides linked, both voices play the very same response. The built-in cabinet makes the second voice a little leaner in the low mids and brighter. For two voices that differ, unlink and load two files.

## Double, CAB and Bypass

With **Double** off you hear the left side only. **CAB** off bypasses the cabinet on both sides, your own or the built-in one. **Bypass** plays your dry guitar. None of them unloads anything.

## Processor time

Loaded responses cost processor time mostly at high sample rates. We measured on one Windows PC whose processor has fast and slow cores, with buffers of 128 samples and **Double** on. At 192 kHz a buffer has to be ready in 667 µs. These are median times:

| Core | 8x, built-in cabinet | 8x, two 200 ms responses | 4x, two 200 ms responses |
| --- | --- | --- | --- |
| Fast | 364 µs | 393 µs | 230 µs |
| Slow | 707 µs | 790 µs | 453 µs |

At 8x, a slow core is too slow even without a response. A fast core has time to spare, and so do both at 4x, though now and then a buffer still came late on that PC. Your DAW and system choose the core. If you get clicks at 192 kHz with **Double** on, set **Oversampling** to 4x.

At 48 kHz a buffer has 2,667 µs, and two responses added 12 to 23 µs.

## Undo, Reset, presets and A/B

Loading, a level change, **Built-in**, linking and unlinking are one **Undo** step each.

Presets and A/B leave the responses alone, and A and B play the same ones.

**Reset** puts both sides back on the built-in cabinet, for A and B alike. It is part of Reset's one undo step, so **Undo** brings the responses back.

## What is saved

Centish saves the response itself, not where the file was. Once it is loaded you can move or delete the WAV. It plays with the editor closed.

| Where you play | Where the response is kept |
| --- | --- |
| DAW | In the project, with the rest of the plug-in's settings. |
| Centish Live | In `Live.xml`, written when you close Live normally. |
| Browser | In that browser's storage. It is still there after a reload. |

Your presets do not hold responses.

A session recalled while Centish is playing keeps the old cabinet for about 15 ms and then crossfades to the saved one.

## Messages

The strip writes these in small print under the name. With the sides unlinked, a message about one side starts with **L:** or **R:**.

### While a response is loaded

| Message | What it means |
| --- | --- |
| Waiting for audio. | No sound has run through Centish with this response yet. Start your DAW's audio or press Play. In Centish Live, choose an audio interface. |
| Waiting for the file… | Centish is reading the file. In the VST3 and Centish Live it also shows while the file window is open. |
| The built-in still plays. | The new response is not ready yet. |
| The last one still plays. | The same, with your earlier response still playing. |
| Fading in. | The crossfade to the new cabinet is running. |
| Cut to its first 200 ms. | The file was longer than Centish keeps. |
| Left channel only: sides not linked. | You loaded a stereo file into one side. |
| Stereo, one level. | The two sides are one stereo file, and the level moves both. |
| Level at its limit, may sound quiet. | Matching the built-in cabinet would have taken more than +12 dB. |
| Level at its limit, may sound loud. | Matching it would have taken less than -36 dB. |
| Not heard: CAB is off. | Turn **CAB** on. |
| R not heard: Double is off. | Turn **Double** on to hear the right side. |
| Damaged, the built-in plays. | The response saved in this session is damaged. Load the file again. |
| Damaged. | The same, on a side you cannot hear right now. |

### A file did not load

Your cabinet stays as it was.

| Message | What to do |
| --- | --- |
| This is not a readable WAV file. | Pick a WAV. The file may also be broken or cut short. |
| This WAV format is not supported. | Save the file again as PCM or float WAV. |
| Only mono and stereo impulse responses are supported. | The file has more than two channels. Export one or two. |
| This file's sample rate is not supported. | Use 8 kHz to 192 kHz. |
| This file is too large for an impulse response. | It is over 16 MiB. |
| This impulse response is silent. | There is no sound in its first 200 ms. |
| This file holds invalid samples. | It holds values that are not audio. Export it again. |
| This impulse response has no level that can be matched. | Centish could not work out a level for it. Try another file. |
| This is not a file. | Pick an ordinary file. |
| The file could not be read: … | Your system's reason follows. |
| The file could not be loaded. | Something else went wrong. Try again. |
| The file was not loaded: the cabinets changed meanwhile. | You changed a cabinet, for example with **Undo**, before the file was ready. Load it again. |
| The earlier file was not loaded: you asked for another one. | Only your last request counts. |
| The browser did not open its file window. | Browser version. Click **Load IR** again. |
| The file took too long to load. | Browser version. Reading it took more than 30 seconds. |

### The file window

| Message | Where |
| --- | --- |
| The file dialog could not be opened: … | VST3 and Centish Live. The reason follows. |
| The file dialog could not be opened. Try again. | macOS |
| A file dialog is open already. | macOS |
| The file dialog closed unexpectedly. Try again. | macOS |
| The file dialog did not tell which file was chosen. Try again. | macOS |
| Only files on this computer can be loaded. | macOS |
| No file dialog could be opened. Install zenity or an XDG desktop portal. | Linux |
| The file dialog may not be available. Try again. | Linux |

## Linux

The VST3 and Centish Live need zenity or an XDG desktop portal to show the file window. A file window that fails after it has opened can look like Cancel. Your cabinet stays as it was and there is no message.

- If you close the editor, or Centish Live, while the file window is open, the window can stay behind. A file you pick in it is thrown away. Close it with its own Cancel, open Centish again and use **Load IR**.
- If you pick a file and nothing loads, with no message, look at its name and the names of the folders above it. With zenity, this happens when one is in an old text encoding, so that accented letters often look wrong in your file manager. Rename it with plain letters and load the file again.

## In the browser

**Load IR** opens the browser's own file window. The file stays on your computer. The limit is 16 MiB, and reading has 30 seconds. The page stands still while it takes in a big file, about a second for each MiB.

## What we have tried

- Windows: the VST3 in our own test host, and Centish Live.
- Ubuntu 24.04 and macOS, on both Apple silicon and Intel, on GitHub's build machines: the file window, loading and quitting.
- Browser: Chromium, Firefox and Playwright's WebKit on Windows, the last one without sound.

Nobody has tried it in a DAW, on GNOME or KDE, or in Safari.

## When you need more

Centish plays one file per side, up to 200 ms, and the level is all you can change about it. To blend microphones, filter the response or keep a longer one, turn **CAB** off and [use an external IR loader](../README.md#use-an-external-cabinet-impulse-response) after Centish in a DAW.
