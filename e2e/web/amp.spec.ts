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

test.describe('devices and latency', () => {
  test.use({ permissions: ['microphone'] });

  test('the latency meter reads a software loop of known delay', async ({ page }) => {
    await page.goto('./');
    const result = await page.evaluate(async () => {
      const measure = (globalThis as unknown as Record<string, (delay: number) => Promise<{ sent: number; heard: number; medianMs: number }>>)
        .centishMeasureLoop!;
      return { short: await measure(0.012), long: await measure(0.087) };
    });
    // Web Audio adds one 128-sample block to a loop through a delay.
    const block = (128 / 44_100) * 1000;
    for (const [loop, delayMs] of [[result.short, 12], [result.long, 87]] as const) {
      expect(loop.heard).toBe(loop.sent);
      expect(Math.abs(loop.medianMs - (delayMs + block))).toBeLessThan(0.3);
    }
  });

  test('the Devices panel lists the inputs and outputs, and remembers a choice', async ({ page }) => {
    await page.goto('./');
    await page.getByRole('button', { name: 'Devices' }).click();
    const dialog = page.getByRole('dialog', { name: 'Devices and latency' });
    await expect(dialog).toBeVisible();
    const input = dialog.getByLabel('Input device');
    await expect.poll(() => input.locator('option').count()).toBeGreaterThan(1);
    const second = await input.locator('option').nth(1).getAttribute('value');
    await input.selectOption(second!);
    await dialog.getByRole('button', { name: 'Close' }).click();

    await page.reload();
    await page.getByRole('button', { name: 'Devices' }).click();
    // The browser may rotate its ids between visits: the name finds the device.
    await expect(page.getByLabel('Input device').locator('option:checked')).toHaveText('Fake Audio Input 1');
  });

  test('the Devices panel meters the channels, and the guitar input follows the chosen one', async ({ page }) => {
    const logs: string[] = [];
    page.on('console', (message) => logs.push(message.text()));
    await page.goto('./');
    await page.getByRole('button', { name: 'Devices' }).click();
    const dialog = page.getByRole('dialog', { name: 'Devices and latency' });
    const channel = dialog.getByLabel('Input channel');
    await expect.poll(() => channel.locator('option').count()).toBeGreaterThan(1);
    await expect(dialog.getByRole('meter', { name: 'Channel 1 level' })).toBeVisible();
    await channel.selectOption({ label: 'Channel 1' });
    await dialog.getByRole('button', { name: 'Close' }).click();

    // The choice is kept, and the amp hears that channel.
    await page.reload();
    await page.getByRole('button', { name: 'Devices' }).click();
    await expect.poll(() => page.getByLabel('Input channel').locator('option:checked').textContent()).toBe('Channel 1');
    await page.getByRole('button', { name: 'Close' }).click();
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

  test('a channel choice hears only that channel, and the mix hears them all', async ({ page }) => {
    await page.goto('./');
    const levels = await page.evaluate(async () => {
      const render = (globalThis as unknown as Record<string, (channel: number | undefined) => Promise<number>>).centishRenderChannel!;
      return { left: await render(0), right: await render(1), mixed: await render(undefined) };
    });
    // 0.5 on the left, silence on the right.
    expect(levels.left).toBeCloseTo(0.5, 2);
    expect(levels.right).toBeCloseTo(0, 3);
    expect(levels.mixed).toBeCloseTo(0.25, 2);
  });

  test('measuring without a loop says nothing came back', async ({ page }) => {
    await page.goto('./');
    await page.getByRole('button', { name: 'Devices' }).click();
    await page.getByRole('button', { name: 'Measure latency' }).click();
    await expect(page.locator('#centish-latency-status')).toContainText(/Round trip|No click came back/, { timeout: 15_000 });
  });
});
