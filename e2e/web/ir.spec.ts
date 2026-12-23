import { expect, test, type Page } from '@playwright/test';

// Impulse responses in the web build: a file picked in the page, played by the
// AudioWorklet, and recalled from the browser's own storage after a reload.

/** A 32-bit float WAV of one or two equally long channels. */
function wav(rate: number, left: Float32Array, right?: Float32Array) {
  const width = right ? 2 : 1;
  const samples = Float32Array.from({ length: width * left.length },
    (_, i) => (right && i % 2 ? right : left)[Math.floor(i / width)]!);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + 4 * samples.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(3, 20); header.writeUInt16LE(width, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(4 * width * rate, 28); header.writeUInt16LE(4 * width, 32);
  header.writeUInt16LE(32, 34); header.write('data', 36); header.writeUInt32LE(4 * samples.length, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

/** So quiet that the output meter tells it from any other cabinet, for all the trim can do. */
const whisper = Float32Array.from({ length: 96_000 }, (_, i) => 2.5e-5 * Math.exp(-i / 4000));

/** What the strip says of it: too quiet for the trim to make up for it. */
const whispered = 'Cut to its first 200 ms. Level at its limit, may sound quiet.';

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
  const line = (text: string) => expect(page.getByText(text)).toBeVisible();
  const link = page.getByRole('button', { name: 'Link cabinets', exact: true });
  const click = Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.exp(-i / 40));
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

test('a level is heard while it moves, and not after', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('./');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const level = page.getByRole('slider', { name: 'IR level', exact: true });
  await expect(level).toHaveCount(0);
  await choose(page, 'Thud.wav', wav(48_000, Float32Array.from({ length: 4800 }, (_, i) => 0.1 * Math.sin(i / 20) * Math.exp(-i / 400))));
  await expect(level).toBeVisible();
  await button('Play').click();
  await expect.poll(() => peak(page), { timeout: 20_000 }).toBeGreaterThan(-30);
  const loud = await peak(page);
  const text = await level.getAttribute('aria-valuetext');

  const drag = async () => {
    const box = (await level.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x - 50, y, { steps: 10 });
    await expect(level).toHaveAttribute('aria-valuetext', '-36.0 dB');
    await expect.poll(() => peak(page), { timeout: 20_000 }).toBeLessThan(loud - 10);
    // Held for longer than a preview lasts by itself.
    for (let i = 0; i < 10; i += 1) {
      expect(await peak(page)).toBeLessThan(loud - 10);
      await page.waitForTimeout(100);
    }
  };
  await drag();
  await page.keyboard.press('Escape');
  await expect(level).toHaveAttribute('aria-valuetext', text!);
  await expect.poll(() => peak(page), { timeout: 20_000 }).toBeGreaterThan(loud - 5);
  await page.mouse.up();

  await drag();
  await page.mouse.up();
  await page.waitForTimeout(1000);
  expect(await peak(page)).toBeLessThan(loud - 10);
  await button('Undo').click();
  await expect(level).toHaveAttribute('aria-valuetext', text!);
  await expect.poll(() => peak(page), { timeout: 20_000 }).toBeGreaterThan(loud - 5);
});

// What a file dialog answers with, no browser does: the strip takes these for its own words of a file it cannot read.
test('strip_fits_supported_sizes', async ({ page }) => {
  test.setTimeout(90_000);
  await page.route('**/*.js', async route => {
    const response = await route.fetch();
    const own = /(["'`])The file could not be loaded\.\1/g;
    await route.fulfill({ response, body: (await response.text()).replace(own, 'globalThis.answer') });
  });
  await page.goto('./');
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
      const link = page.getByRole('button', { name: 'Link cabinets', exact: true });
      await link.click();
      await link.click();
    }
    await page.evaluate(text => { (globalThis as unknown as { answer: string }).answer = text; }, answer);
    await choose(page, 'refused.wav', Buffer.from('nothing'));
    const status = page.getByText(`L: ${answer} ${answer === apart ? '' : 'Stereo, one level. '}R not heard: Double is off.`, { exact: true });
    await expect(status).toBeVisible();
    for (const [width, height] of [[900, 576], [1280, 768], [2100, 1344], [3600, 2304]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.getByLabel(`Left cabinet: ${name}`, { exact: true })).toHaveText(/^Größter.*….*$/);
      // The lines themselves, and what is around them.
      await expect.poll(() => status.evaluate(node => {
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
