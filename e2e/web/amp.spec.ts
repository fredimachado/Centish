import { expect, test } from '@playwright/test';

test('the amp loads with its matched settings', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('./');

  for (const [name, text] of [
    ['Input', '0.0 dB'], ['Gain', '4.0'], ['Bass', '5.0'], ['Mid', '5.0'],
    ['Treble', '5.0'], ['Presence', '5.0'], ['Output', '0.0 dB'],
  ] as const) {
    await expect(page.getByRole('slider', { name, exact: true })).toHaveAttribute('aria-valuetext', text);
  }
  await expect(page.getByRole('button', { name: 'Cab', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a knob answers the keyboard, and Reset restores the matched sound', async ({ page }) => {
  await page.goto('./');
  const gain = page.getByRole('slider', { name: 'Gain', exact: true });
  await gain.focus();
  await page.keyboard.press('ArrowUp');
  await expect(gain).not.toHaveAttribute('aria-valuetext', '4.0');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(gain).toHaveAttribute('aria-valuetext', '4.0');
});

test('the demo DI plays through the amp in WebAssembly', async ({ page }) => {
  await page.goto('./');
  const output = page.getByRole('progressbar', { name: 'Output peak' });
  await page.getByRole('button', { name: 'Play' }).click();
  // The meter reports dB; silence is below −60.
  await expect
    .poll(async () => Number(await output.getAttribute('aria-valuenow')), { timeout: 20_000 })
    .toBeGreaterThan(-40);
  await expect(page.getByRole('progressbar', { name: 'Input peak' })).toBeVisible();
});

test.describe('with a microphone', () => {
  test.use({ permissions: ['microphone'] });

  test('the low-latency guitar input feeds the amp', async ({ page }) => {
    const logs: string[] = [];
    page.on('console', (message) => logs.push(message.text()));
    await page.goto('./');
    await page.getByRole('button', { name: 'Host settings' }).first().click();
    await page
      .locator('aside select', { has: page.locator('option', { hasText: 'Guitar · low latency' }) })
      .selectOption({ label: 'Guitar · low latency' });
    await page.getByRole('button', { name: 'Play' }).click();

    await expect.poll(() => logs.some((line) => line.includes('Centish live input')), { timeout: 20_000 }).toBe(true);
    const input = page.getByRole('progressbar', { name: 'Input peak' });
    await expect
      .poll(async () => Number(await input.getAttribute('aria-valuenow')), { timeout: 20_000 })
      .toBeGreaterThan(-60);
  });
});
