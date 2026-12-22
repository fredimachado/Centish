import { expect, test, type Page } from '@playwright/test';

// Impulse responses in the web build: a file picked in the page, played by the
// AudioWorklet, and recalled from the browser's own storage after a reload.

/** A 32-bit float mono WAV. */
function wav(samples: Float32Array, rate: number) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + 4 * samples.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(3, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(4 * rate, 28); header.writeUInt16LE(4, 32);
  header.writeUInt16LE(32, 34); header.write('data', 36); header.writeUInt32LE(4 * samples.length, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

/** So quiet that the output meter tells it from any other cabinet. */
const whisper = Float32Array.from({ length: 96_000 }, (_, i) => 1e-4 * Math.exp(-i / 4000));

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

  await choose(page, 'Whisper 48k.wav', wav(whisper, 48_000));
  await expect(page.getByText('Cut to its first 200 ms.', { exact: true })).toBeVisible();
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
