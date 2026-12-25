import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { damage, feed, hear, heardFrames, holdUp, leaveOut, levels, listen, loudest, measurePlayback, opening, wav } from './ir-audio';

// Impulse responses in the web build: a file picked in the page, played by the
// AudioWorklet, and recalled from the browser's own storage after a reload.

/** So quiet that the output meter tells it from any other cabinet, for all the trim can do. */
const whisper = Float32Array.from({ length: 96_000 }, (_, i) => 2.5e-5 * Math.exp(-i / 4000));

/** What the strip says of it: too quiet for the trim to make up for it. */
const whispered = 'Cut to its first 200 ms. Level at its limit, may sound quiet.';

/** A note that never changes, in place of the demo's guitar: the same is loud or quiet at any time. */
const steady = Float32Array.from({ length: 48_000 }, (_, i) => 0.1 * Math.sin(2 * Math.PI * 200 * i / 48_000));

/** Playwright's WebKit for Windows has no Web Audio at all; the one for Linux has. */
const needsWebAudio = (browserName: string) =>
  test.skip(browserName === 'webkit' && process.platform === 'win32', 'No Web Audio in this WebKit');

// Playwright's Firefox tells the page that the window was closed as soon as it has
// opened, and then of the file. A player's Firefox tells one or the other.
test.beforeEach(async ({ page, browserName }) => {
  if (browserName !== 'firefox') return;
  await page.addInitScript(() => {
    window.addEventListener('cancel', event => { if (event.isTrusted) event.stopImmediatePropagation(); }, true);
  });
});

/** Serves the page's scripts with these changes. Before it is opened. */
const rewrite = (page: Page, changes: readonly (readonly [RegExp, string])[]) => page.route('**/*.js', async route => {
  const response = await route.fetch();
  const body = changes.reduce((text, [from, to]) => text.replace(from, to), await response.text());
  await route.fulfill({ response, body });
});
/** For the system's own font, one as wide as many a Linux has: this one of Windows and macOS, or that one itself. */
const wideFont = [/system-ui(?=,)/g, 'Verdana, DejaVu Sans'] as const;
const systemFonts = [['', []], [' with a wide system font', [wideFont]]] as const;
const title = (page: Page) => page.getByText('STUDIO PREAMP', { exact: true });
/** That the title, at its full size and with its spacing, is really wider there than the 253 points it has. */
async function setInWideFont(page: Page) {
  const width = await title(page).evaluate(node => {
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = `italic 900 31px ${getComputedStyle(node).fontFamily}`;
    return context.measureText('STUDIO PREAMP').width - 0.8 * 'STUDIO PREAMP'.length;
  });
  expect(width, 'This machine has no wide font').toBeGreaterThan(253);
}

const load = (page: Page) => page.getByRole('button', { name: 'Load IR', exact: true });
/** The strip's file inputs in the document: the page has others of its own. */
const inputs = (page: Page) => page.locator('input[type=file][accept=".wav,audio/wav"]');

async function openWindow(page: Page) {
  const chooser = page.waitForEvent('filechooser');
  await load(page).click();
  return chooser;
}
async function choose(page: Page, name: string, buffer: Buffer) {
  await (await openWindow(page)).setFiles({ name, mimeType: 'audio/wav', buffer });
}

const slider = (page: Page) => page.getByRole('slider', { name: 'IR level', exact: true });
/** A response gets the level it needs to be as loud as the built-in cabinet: back to the file's own. */
async function untrimmed(page: Page) {
  await slider(page).press('Delete');
  await expect(slider(page)).toHaveAttribute('aria-valuetext', '0.0 dB');
}

/** All that the small line says. Whether this browser has audio yet, which it says too, is up to the machine. */
const status = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).or(page.getByText(`${text} Waiting for audio.`, { exact: true }));
const cabinetLink = (page: Page) => page.getByRole('button', { name: 'Link cabinets', exact: true });

type Cabinets = Partial<{
  irLeft: number[]; irRight: number[]; irLeftTrim: number; irRightTrim: number; irLinked: boolean; irStereo: boolean;
}>;
/** The cabinets of the project the browser has stored, once they are these: a moment after an edit. */
async function stored(page: Page, wanted: (saved: Cabinets) => unknown): Promise<Cabinets> {
  let saved: Cabinets = {};
  await expect.poll(async () => {
    saved = await page.evaluate(() => new Promise<Cabinets>((resolve, reject) => {
      const request = indexedDB.open('soundor/local.fredi.centish', 2);
      // Only the page makes it.
      request.onupgradeneeded = () => request.transaction!.abort();
      request.onerror = () => reject(request.error!);
      request.onsuccess = () => {
        const { result } = request;
        const read = result.transaction('storage').objectStore('storage').get('soundor:snapshot:v1');
        read.onerror = () => reject(read.error!);
        read.onsuccess = () => {
          result.close();
          resolve(read.result ? (JSON.parse(read.result as string) as { state: Cabinets }).state : {});
        };
      };
    }));
    return wanted(saved);
  }, { timeout: 20_000 }).toBeTruthy();
  return saved;
}

const click = Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.exp(-i / 40));

test('picker_opens_in_the_user_action', async ({ page }) => {
  await page.addInitScript(() => {
    const click = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      // Only while the browser tells of the player's own click is there such an event.
      const { event } = window;
      Object.assign(window, { opened: {
        by: event?.isTrusted ? event.type : 'nothing of the player',
        allowed: navigator.userActivation.isActive,
        attached: this.isConnected,
        seen: this.checkVisibility(),
      } });
      click.call(this);
    };
  });
  await page.goto('./');
  await choose(page, 'Click.wav', wav(48_000, click));
  await expect(page.getByText('Click', { exact: true })).toBeVisible();
  const opened = await page.evaluate(() => (window as unknown as { opened: { by: string } }).opened);
  expect(opened).toEqual({ by: expect.stringMatching(/^(click|pointerup|mouseup)$/) as unknown, allowed: true, attached: true, seen: false });
  await expect(inputs(page)).toHaveCount(0);

  // By the keyboard as well.
  await load(page).focus();
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (await chooser).setFiles({ name: 'Key.wav', mimeType: 'audio/wav', buffer: wav(48_000, click) });
  await expect(page.getByText('Key', { exact: true })).toBeVisible();
});

test('picker_releases_superseded_inputs', async ({ page }) => {
  await page.goto('./');
  const line = (text: string) => expect(page.getByText(text, { exact: true })).toBeVisible();
  // However a window ends, nothing of it stays and the next one loads.
  const nextLoads = async (name: string) => {
    await expect(load(page)).toBeEnabled();
    const chooser = await openWindow(page);
    await expect(inputs(page)).toHaveCount(1);
    await chooser.setFiles({ name: `${name}.wav`, mimeType: 'audio/wav', buffer: wav(48_000, click) });
    await line(name);
    await expect(inputs(page)).toHaveCount(0);
  };
  for (const type of ['cancel', 'change']) {
    await openWindow(page);
    await inputs(page).dispatchEvent(type);
    await expect(inputs(page)).toHaveCount(0);
    await nextLoads(`After ${type}`);
  }

  // The browser tells nothing of the first window. What it may still say is nobody's.
  const first = await openWindow(page);
  const forgotten = await first.element().evaluateHandle(input => input as HTMLInputElement);
  await nextLoads('After silence');
  await forgotten.evaluate(input => {
    const files = new DataTransfer();
    files.items.add(new File(['late'], 'Late.wav'));
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
  });
  await line('After silence');

  // The browser opens none, without a word or with one.
  await page.evaluate(() => {
    const click = HTMLInputElement.prototype.click;
    const answers = [() => {}, () => { throw new DOMException('no', 'NotAllowedError'); }];
    HTMLInputElement.prototype.click = function () { (answers.shift() ?? click).call(this); };
  });
  await load(page).click();
  await expect(inputs(page)).toHaveCount(1);
  await load(page).click();
  await expect(status(page, 'The browser did not open its file window.')).toBeVisible();
  await nextLoads('After a refusal');

  // The same file again is another load.
  await page.getByRole('button', { name: 'Use built-in cabinet', exact: true }).click();
  await line('Built-in cabinet');
  await nextLoads('After a refusal');
});

test('browser_rejects_without_reading_oversize', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const read = File.prototype.arrayBuffer;
    const names: string[] = [];
    Object.assign(window, { read: names });
    File.prototype.arrayBuffer = function () { names.push(this.name); return read.call(this); };
  });
  await page.goto('./');
  // A response, and then a chunk that no reader knows, up to the size wanted.
  const sized = (size: number) => {
    const response = wav(48_000, click);
    const padding = Buffer.alloc(size - response.length);
    padding.write('JUNK', 0);
    padding.writeUInt32LE(padding.length - 8, 4);
    const file = Buffer.concat([response, padding]);
    file.writeUInt32LE(size - 8, 4);
    return file;
  };
  const limit = 16 * 1024 * 1024;
  await choose(page, 'Over.wav', sized(limit + 1));
  await expect(page.getByText('This file is too large for an impulse response.', { exact: true })).toBeVisible();
  await choose(page, 'Limit.wav', sized(limit));
  // Soundor hands the plugin a file byte by byte: 9 to 16 s for this one, and on a
  // busy machine more than the 30 s a file is given. Its size is not refused.
  await expect(page.getByText(/^(Limit|The file took too long to load\.)$/)).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => (window as unknown as { read: string[] }).read)).toEqual(['Limit.wav']);
});

/** A rate that no kernels are made for unless the editor says it. */
const oddRate = 47_952;

test('a response is picked, played, undone and recalled after a reload', async ({ page, browserName }) => {
  test.setTimeout(90_000);
  needsWebAudio(browserName);
  await listen(page, oddRate);
  await feed(page, steady);
  await page.goto('./');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const meter = (name: string) => expect.poll(async () =>
    Number(await page.getByRole('progressbar', { name, exact: true }).getAttribute('aria-valuenow')), { timeout: 20_000 });
  const loud = async () => { await hear(page, { above: -30 }); await meter('Output peak').toBeGreaterThan(-30); };
  const quiet = async () => { await hear(page, { below: -45 }); await meter('Output peak').toBeLessThan(-45); };

  await choose(page, 'broken.wav', Buffer.from('not a wav file at all'));
  await expect(page.getByText('This is not a readable WAV file.', { exact: true })).toBeVisible();
  await button('Play').click();
  await loud();

  await choose(page, 'Whisper 48k.wav', wav(48_000, whisper));
  await expect(page.getByText(whispered, { exact: true })).toBeVisible();
  await untrimmed(page);
  await quiet();
  await button('Undo').click();
  await button('Undo').click();
  await loud();
  await button('Redo').click();
  await button('Redo').click();
  await quiet();

  await stored(page, saved => saved.irLeft?.length && saved.irLeftTrim === 0);
  await page.reload();
  await expect(page.getByText('Whisper 48k', { exact: true })).toBeVisible();
  await button('Play').click();
  await meter('Input peak').toBeGreaterThan(-30);
  // Playing, and never through the built-in cabinet.
  const level = await loudest(page, 2, 0);
  expect(level).toBeLessThan(-45);
  expect(level).toBeGreaterThan(-110);
  await meter('Output peak').toBeLessThan(-45);
});

test('web_first_audio_uses_the_saved_response', async ({ page, browserName }) => {
  test.setTimeout(90_000);
  needsWebAudio(browserName);
  await listen(page, oddRate);
  await feed(page, steady);
  await page.goto('./');
  // At the rate of the sound itself, so that nothing of it is resampled.
  const response = (echo: number) => {
    const samples = new Float32Array(4800);
    [samples[0], samples[4000]] = [0.05, echo];
    return wav(oddRate, samples);
  };
  const play = async () => {
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    return opening(page, 12_000);
  };
  const load = async (name: string, echo: number) => {
    await choose(page, name, response(echo));
    await expect(status(page, 'Level at its limit, may sound quiet.')).toBeVisible();
    await untrimmed(page);
  };
  await load('One.wav', 0);
  const plain = await play();
  await load('Echo.wav', 0.025);
  await stored(page, saved => saved.irLeftTrim === 0 && saved.irLeft?.[4 + 1 + 4000]);

  await page.reload();
  await expect(page.getByText('Echo', { exact: true })).toBeVisible();
  const heard = await play();
  const wanted = plain.map((sample, i) => sample + 0.5 * (plain[i - 4000] ?? 0));
  const peakOf = (samples: number[]) => Math.max(...samples.map(Math.abs));
  expect(peakOf(plain)).toBeGreaterThan(1e-3);
  expect(peakOf(heard.map((sample, i) => sample - wanted[i]!))).toBeLessThan(1e-3 * peakOf(wanted));
});

test('web_playback_probe_detects_a_gap', async ({ page, browserName }) => {
  test.setTimeout(60_000);
  needsWebAudio(browserName);
  await listen(page);
  await feed(page, steady);
  await page.goto('./');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Play').click();
  await hear(page, { above: -30 });
  const next = async () => {
    await loudest(page, 1);
    return measurePlayback(page);
  };
  await measurePlayback(page);
  const whole = await next();
  expect(whole).toMatchObject({ sampleRate: 48_000, gaps: 0, longestGapFrames: 0 });
  expect(whole.frames).toBeGreaterThanOrEqual(48_000);

  // Ten milliseconds, which no meter shows.
  await leaveOut(page, 480);
  const holed = await next();
  expect(holed.gaps).toBe(1);
  expect(holed.longestGapFrames).toBeGreaterThanOrEqual(480);
  expect(holed.longestGapFrames).toBeLessThan(484);

  await loudest(page, 1);
  await damage(page);
  expect(await measurePlayback(page)).toMatchObject({ gaps: 2, longestGapFrames: 256 });

  // All there, but too late for a device.
  await holdUp(page, 200);
  const late = await next();
  expect(late.gaps).toBe(0);
  expect(late.missedDeadlines).toBeGreaterThan(0);

  await button('Stop').click();
  await hear(page, { below: -125 });
  await measurePlayback(page);
  const stopped = await next();
  expect(stopped).toMatchObject({ gaps: 1, longestGapFrames: stopped.frames });
});

test('web_reload_uses_the_committed_project', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('./');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  // As much as a project can hold: 120 bytes of name and 200 ms at 192 kHz a side.
  const name = `Größte ${'é'.repeat(54)} XY`;
  expect(Buffer.byteLength(name)).toBe(120);
  // The strip shows both its ends.
  const shown = async (whose: 'Left' | 'Both') => {
    const label = page.getByLabel(`${whose} cabinet${whose === 'Both' ? 's' : ''}: ${name}`, { exact: true });
    await expect(label).toBeVisible();
    await expect(label).toHaveText(/^Größte é+…é+ XY$/);
  };
  const channel = (every: number) =>
    Float32Array.from({ length: 38_400 }, (_, i) => 0.1 * Math.sin(i / every) * Math.exp(-i / 4000));
  const level = (text: string) => expect(slider(page)).toHaveAttribute('aria-valuetext', text);
  const recalled = async (whose: 'Left' | 'Both') => {
    await page.reload();
    await shown(whose);
    await expect(button('Undo')).toBeDisabled();
  };

  await choose(page, `${name}.wav`, wav(192_000, channel(20), channel(30)));
  await shown('Left');
  await untrimmed(page);
  await slider(page).press('Home');
  await level('-36.0 dB');
  await button('Undo').click();
  await level('0.0 dB');
  await button('Redo').click();
  await level('-36.0 dB');
  // Another level than any before it, so that what is stored is the last of it.
  await slider(page).press('ArrowRight');
  await level('-35.5 dB');
  const pair = await stored(page, saved => saved.irLeftTrim === -355);
  expect(pair).toMatchObject({ irLinked: false, irStereo: true });
  for (const words of [pair.irLeft!, pair.irRight!]) {
    expect(words).toHaveLength(38_434);
    expect(Buffer.from(Uint32Array.from(words.slice(4, 34)).buffer).toString()).toBe(name);
  }

  await recalled('Left');
  await level('-35.5 dB');
  await expect(cabinetLink(page)).toHaveAttribute('aria-pressed', 'false');
  // What the page writes next is from what it recalled, to the last word.
  await slider(page).press('End');
  await level('12.0 dB');
  expect(await stored(page, saved => saved.irLeftTrim === 120)).toEqual({ ...pair, irLeftTrim: 120 });

  await cabinetLink(page).click();
  await button('Undo').click();
  await button('Redo').click();
  await slider(page).press('ArrowLeft');
  await level('11.5 dB');
  await stored(page, saved => saved.irLinked && saved.irLeftTrim === 115);
  await recalled('Both');
  await expect(cabinetLink(page)).toHaveAttribute('aria-pressed', 'true');
  await level('11.5 dB');
  await untrimmed(page);
  const linked = await stored(page, saved => saved.irLeftTrim === 0);
  expect(linked).toMatchObject({ irLeft: pair.irLeft, irRight: [], irLinked: true, irStereo: false });
});

test('a stereo file is a pair or a left channel, and a refused or overtaken file changes nothing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('./');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const line = (text: string) => expect(page.getByText(text, { exact: true })).toBeVisible();
  const link = cabinetLink(page);
  const thud = Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.sin(i / 20) * Math.exp(-i / 400));

  await choose(page, 'Pair.wav', wav(48_000, click, thud));
  await line('Pair');
  await page.getByRole('radiogroup', { name: 'Cabinet side' }).getByRole('radio', { name: 'R', exact: true }).click();
  await line('Pair');
  // The one step of the load.
  await button('Undo').click();
  await expect(link).toHaveAttribute('aria-pressed', 'true');
  await line('Built-in cabinet');
  await expect(button('Undo')).toBeDisabled();
  await button('Redo').click();
  await expect(link).toHaveAttribute('aria-pressed', 'false');

  // The right side stays shown, and takes the left channel alone.
  await choose(page, 'Second.wav', wav(48_000, thud, click));
  await line('R: Left channel only: sides not linked. R not heard: Double is off.');
  await button('Undo').click();
  await line('Pair');
  await choose(page, 'Three.wav', Buffer.from(wav(48_000, click)).fill(3, 22, 23));
  await line('R: Only mono and stereo impulse responses are supported. Stereo, one level. R not heard: Double is off.');
  await button('Undo').click();
  await line('Built-in cabinet');

  // The first file is still being read when the second one lands.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    const held = window as unknown as { letGo(): void };
    const free = new Promise<void>(resolve => { held.letGo = resolve; });
    File.prototype.arrayBuffer = async function (this: File) {
      if (this.name === 'Slow.wav') await free;
      return read.call(this);
    };
  });
  await choose(page, 'Slow.wav', wav(48_000, click));
  await choose(page, 'Quick.wav', wav(48_000, thud));
  await line('Quick');
  await page.evaluate(() => (window as unknown as { letGo(): void }).letGo());
  await expect(status(page, 'The earlier file was not loaded: you asked for another one.')).toBeVisible();
  await button('Undo').click();
  await line('Built-in cabinet');
  await expect(button('Undo')).toBeDisabled();
});

test('a level is heard while it moves, and not after', async ({ page, browserName }) => {
  test.setTimeout(90_000);
  needsWebAudio(browserName);
  await listen(page);
  await feed(page, steady);
  await page.goto('./');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const level = page.getByRole('slider', { name: 'IR level', exact: true });
  await expect(level).toHaveCount(0);
  await choose(page, 'Thud.wav', wav(48_000, Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.sin(i / 20) * Math.exp(-i / 400))));
  await expect(level).toBeVisible();
  await button('Play').click();
  await hear(page, { above: -30 });
  // Past the amp's own settling.
  await loudest(page, 1);
  const loud = await loudest(page, 0.5);
  const text = await level.getAttribute('aria-valuetext');

  const drag = async () => {
    const box = (await level.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x - 50, y, { steps: 10 });
    await expect(level).toHaveAttribute('aria-valuetext', '-36.0 dB');
    await hear(page, { below: loud - 10 });
    // Held for longer than a preview lasts by itself: 0.3 s of sound.
    expect(await loudest(page, 1)).toBeLessThan(loud - 10);
  };
  // From before it to a second after: some of it may be heard before it returns.
  const around = async (act: () => Promise<void>) => {
    const from = await heardFrames(page);
    await act();
    return levels(page, (await heardFrames(page) - from) / 48_000 + 1, from);
  };
  // From the held level up to the one before, and there it stays.
  const goesBack = async (act: () => Promise<void>) => {
    const heard = await around(act);
    await expect(level).toHaveAttribute('aria-valuetext', text!);
    const there = heard.findIndex(value => value > loud - 1);
    expect(there).toBeGreaterThanOrEqual(0);
    expect(Math.min(...heard.slice(there))).toBeGreaterThan(loud - 3);
  };
  await drag();
  await goesBack(() => page.keyboard.press('Escape'));
  await page.mouse.up();

  await drag();
  expect(Math.max(...await around(() => page.mouse.up()))).toBeLessThan(loud - 10);
  await goesBack(() => button('Undo').click());
});

// What a file dialog answers with, no browser does: the strip takes these for its own words of a file it cannot read.
for (const [system, changes] of systemFonts) test(`strip_fits_supported_sizes${system}`, async ({ page, browserName }) => {
  test.setTimeout(90_000);
  needsWebAudio(browserName);
  await listen(page);
  await rewrite(page, [[/(["'`])The file could not be loaded\.\1/g, 'globalThis.answer'], ...changes]);
  await page.goto('./');
  if (changes.length) await setInWideFont(page);
  const name = 'Größter Lautsprecher 4x12 30 cm off axis '.repeat(3).slice(0, 110);
  const click = Float32Array.of(0.5, 0.2);
  await choose(page, `${name}.wav`, wav(48_000, click, click));
  await page.evaluate(() => { File.prototype.arrayBuffer = () => Promise.reject(new Error('refused')); });
  const apart = 'Cut to its first 200 ms. Left channel only: sides not linked. Level at its limit, may sound quiet. The last one still plays.';
  // Each with the longest there is to say after it, which the page has no moment for.
  for (const answer of [
    'No file dialog could be opened. Install zenity or an XDG desktop portal. Damaged, the built-in plays.',
    'The file dialog may not be available. Try again. Damaged, the built-in plays.',
    'The file dialog did not tell which file was chosen. Try again. Damaged, the built-in plays.',
    'The earlier file was not loaded: you asked for another one. Damaged, the built-in plays.',
    'Only mono and stereo impulse responses are supported. Damaged, the built-in plays.',
    'Cut to its first 200 ms. Level at its limit, may sound quiet. The last one still plays.',
    apart,
  ]) {
    if (answer === apart) {
      const link = cabinetLink(page);
      await link.click();
      await link.click();
    }
    await page.evaluate(text => { (globalThis as unknown as { answer: string }).answer = text; }, answer);
    await choose(page, 'refused.wav', Buffer.from('nothing'));
    const said = page.getByText(`L: ${answer} ${answer === apart ? '' : 'Stereo, one level. '}R not heard: Double is off.`, { exact: true });
    await expect(said).toBeVisible();
    for (const [width, height] of [[900, 576], [1280, 768], [2100, 1344], [3600, 2304]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.getByLabel(`Left cabinet: ${name}`, { exact: true })).toHaveText(/^Größter.*….*$/);
      // The lines themselves, and what is around them.
      await expect.poll(() => said.evaluate(node => {
        const [lines, strip] = [document.createRange(), node.closest('.sd-node')!];
        lines.selectNodeContents(node);
        // Down, by the height of its lines: a letter's own box is higher than any letter.
        const [text, right] = [node.getBoundingClientRect(), lines.getBoundingClientRect().right];
        const middle = strip.parentElement!.parentElement!;
        const [whole, load] = [middle.getBoundingClientRect(), middle.lastElementChild!.getBoundingClientRect()];
        const named = strip.previousElementSibling!.getBoundingClientRect();
        return { above: text.top >= named.bottom - 1, below: text.bottom <= whole.bottom + 1, beside: right <= load.left,
          first: named.top >= whole.top };
      }), `${width}: ${answer}`).toEqual({ above: true, below: true, beside: true, first: true });
    }
  }
});

/** The name in the strip as it is drawn: its letters, and whether they are all in the room there is for them. */
const drawn = (page: Page, name: string) => page.getByLabel(`cabinet: ${name}`).or(page.getByLabel(`cabinets: ${name}`))
  .evaluate(node => {
    const letters = document.createRange();
    letters.selectNodeContents(node);
    const room = node.closest('.sd-node')!.parentElement!.getBoundingClientRect();
    return { text: node.textContent, fits: letters.getBoundingClientRect().right <= room.right + 1 };
  });

for (const [system, changes] of systemFonts) test(`an ordinary name is there whole, and a long one to its end${system}`, async ({ page }) => {
  await rewrite(page, changes);
  // At this size of the page, the editor has its own of 1200.
  await page.goto('./');
  if (changes.length) await setInWideFont(page);
  const names = [
    ['4x12 V30 SM57 edge', /^4x12 V30 SM57 edge$/],
    // Letters the bundled font does not have.
    ['キャビネット'.repeat(6), /^キャビネ.*….*ネット$/],
  ] as const;
  for (const [name, wanted] of names) {
    await choose(page, `${name}.wav`, wav(48_000, click));
    for (const linked of ['true', 'false']) {
      await expect(cabinetLink(page)).toHaveAttribute('aria-pressed', linked);
      await expect(slider(page)).toBeVisible();
      await expect.poll(() => drawn(page, name), linked).toEqual({ text: expect.stringMatching(wanted) as unknown, fits: true });
      await cabinetLink(page).click();
    }
  }
});

/** The faces of the bundled fonts, by what is in them: a build gives the files other names. */
const faces = ['Geist-Bold', 'Geist-Medium', 'Geist-Regular', 'GeistMono-Bold', 'GeistMono-Regular'].map(name =>
  [name, readFileSync(new URL(`../../node_modules/@soundor/components/assets/geist/${name}.ttf`, import.meta.url))] as const);

// 'late' comes when the test says so.
for (const [what, fate] of [
  ['they all come late', () => 'late'],
  ['its own comes late and another one is lost', face => face === 'Geist-Bold' ? 'late' : face === 'GeistMono-Regular' ? 'lost' : 'prompt'],
  ['its own comes late and another one never answers', face => face === 'Geist-Bold' ? 'late' : face === 'GeistMono-Regular' ? 'silent' : 'prompt'],
  ['they are all lost', () => 'lost'],
] as [string, (face: string) => 'prompt' | 'late' | 'lost' | 'silent'][]) test(`a name fits in the font it is drawn in: ${what}`, async ({ page }) => {
  await rewrite(page, [wideFont]);
  await page.goto('./');
  await setInWideFont(page);
  await page.evaluate(() => document.fonts.ready);
  const name = 'Größter Lautsprecher 4x12 30 cm off axis '.repeat(3).slice(0, 110);
  await choose(page, `${name}.wav`, wav(48_000, click));
  // "L+R" would be another width in another font as well, and the room for the name with it.
  await cabinetLink(page).click();
  await stored(page, saved => saved.irLeft?.length && !saved.irLinked);
  await expect.poll(() => drawn(page, name)).toEqual({ text: expect.stringContaining('…') as unknown, fits: true });
  const right = await drawn(page, name);

  let arrive!: () => void;
  const late = new Promise<void>(resolve => { arrive = resolve; });
  const seen = new Set<string>();
  await page.route('**/*.ttf', async route => {
    const response = await route.fetch();
    const body = await response.body();
    const face = faces.find(([, file]) => file.equals(body))![0];
    seen.add(face);
    const what = fate(face);
    if (what === 'silent') return;
    if (what === 'late') await late;
    await (what === 'lost' ? route.abort() : route.fulfill({ response, body }));
  });
  await page.reload({ waitUntil: 'commit' });
  // The editor waits for none of them, and works.
  const inTheOther = () => expect.poll(async () => {
    const { text, fits } = await drawn(page, name);
    return fits && text!.length < right.text!.length ? 'fits' : text;
  }).toBe('fits');
  await inTheOther();
  await expect.poll(() => seen.size).toBe(faces.length);
  await cabinetLink(page).click();
  await expect(cabinetLink(page)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(cabinetLink(page)).toHaveAttribute('aria-pressed', 'false');
  await inTheOther();

  arrive();
  if (fate('Geist-Bold') === 'late') await expect.poll(() => drawn(page, name)).toEqual(right);
});
