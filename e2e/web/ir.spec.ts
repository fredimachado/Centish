import { expect, test, type Page } from '@playwright/test';
import { feed, hear, listen, loudest, wav } from './ir-audio';

// Impulse responses in the web build: a file picked in the page, played by the
// AudioWorklet, and recalled from the browser's own storage after a reload.

/** So quiet that the output meter tells it from any other cabinet, for all the trim can do. */
const whisper = Float32Array.from({ length: 96_000 }, (_, i) => 2.5e-5 * Math.exp(-i / 4000));

/** What the strip says of it: too quiet for the trim to make up for it. */
const whispered = 'Cut to its first 200 ms. Turned up fully: may still be quieter than the built-in.';

/** A note that never changes, in place of the demo's guitar: the same is loud or quiet at any time. */
const steady = Float32Array.from({ length: 48_000 }, (_, i) => 0.1 * Math.sin(2 * Math.PI * 200 * i / 48_000));

/** Playwright's WebKit for Windows has no Web Audio at all; the one for Linux has. */
const needsWebAudio = (browserName: string) =>
  test.skip(browserName === 'webkit' && process.platform === 'win32', 'No Web Audio in this WebKit');

async function choose(page: Page, name: string, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Load IR', exact: true }).click();
  await (await chooser).setFiles({ name, mimeType: 'audio/wav', buffer });
}
const peak = async (page: Page) =>
  Number(await page.getByRole('progressbar', { name: 'Output peak', exact: true }).getAttribute('aria-valuenow'));

test('a response is picked, played, undone and recalled after a reload', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('./');
  await choose(page, 'broken.wav', Buffer.from('not a wav file at all'));
  await expect(page.getByText('This is not a readable WAV file.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => peak(page), { timeout: 20_000 }).toBeGreaterThan(-30);

  await choose(page, 'Whisper 48k.wav', wav(48_000, whisper));
  await expect(page.getByText(whispered, { exact: true })).toBeVisible();
  await expect.poll(() => peak(page), { timeout: 20_000 }).toBeLessThan(-45);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => peak(page), { timeout: 20_000 }).toBeGreaterThan(-30);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => peak(page), { timeout: 20_000 }).toBeLessThan(-45);

  // Storage is written a moment after an edit.
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByText('Whisper 48k', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(async () => Number(await page.getByRole('progressbar', { name: 'Input peak', exact: true })
    .getAttribute('aria-valuenow')), { timeout: 20_000 }).toBeGreaterThan(-30);
  // Playing, and never through the built-in cabinet.
  for (let i = 0; i < 10; i += 1) {
    expect(await peak(page)).toBeLessThan(-45);
    await page.waitForTimeout(100);
  }
});

test('a stereo file is a pair or a left channel, and a refused or overtaken file changes nothing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('./');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const line = (text: string) => expect(page.getByText(text, { exact: true })).toBeVisible();
  const click = Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.exp(-i / 40));
  const thud = Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.sin(i / 20) * Math.exp(-i / 400));

  await choose(page, 'Pair.wav', wav(48_000, click, thud));
  await line('Pair');
  await button('Cabinet side: left').click();
  await line('Pair');
  // The one step of the load.
  await button('Undo').click();
  await expect(button('Unlink cabinets')).toBeVisible();
  await line('Built-in cabinet');
  await expect(button('Undo')).toBeDisabled();
  await button('Redo').click();
  await expect(button('Link cabinets')).toBeVisible();

  // The right side stays shown, and takes the left channel alone.
  await choose(page, 'Second.wav', wav(48_000, thud, click));
  await line('Left channel only: sides not linked.');
  await button('Undo').click();
  await line('Pair');
  await choose(page, 'Three.wav', Buffer.from(wav(48_000, click)).fill(3, 22, 23));
  await line('Only mono and stereo impulse responses are supported.');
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
  await line('The earlier file was not loaded: you asked for another one.');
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
  await drag();
  await page.keyboard.press('Escape');
  await expect(level).toHaveAttribute('aria-valuetext', text!);
  await hear(page, { above: loud - 1 });
  await page.mouse.up();

  await drag();
  await page.mouse.up();
  expect(await loudest(page, 1)).toBeLessThan(loud - 10);
  await button('Undo').click();
  await expect(level).toHaveAttribute('aria-valuetext', text!);
  await hear(page, { above: loud - 1 });
});
