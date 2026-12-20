import { expect, test, type Page } from '@playwright/test';

// Exact names throughout: Lead, Lead Drive, Lead Master and Master share words.
const sliders = [
  'Input', 'Gate', 'Volume', 'Treble', 'Bass', 'Middle', 'Lead Drive', 'Lead Master', 'Master', 'Output',
  'EQ 80', 'EQ 240', 'EQ 750', 'EQ 2200', 'EQ 6600', 'Spread',
];
const buttons = ['Reset', 'Bypass', 'Cab', 'Double', 'Lead', 'Rhythm Bright', 'Lead Bright', 'Lead Fat',
  'Previous preset', 'Next preset', 'Save preset', 'Copy A to B', 'Undo', 'Redo'];
const choices = { EQ: ['In', 'Out', 'Auto'], Oversampling: ['4x', '8x', '16x'] };

/** What every slider shows and which option of each choice is selected. */
async function panel(page: Page) {
  const shown: Record<string, string | null> = {};
  for (const name of sliders) {
    shown[name] = await page.getByRole('slider', { name, exact: true }).getAttribute('aria-valuetext');
  }
  for (const [group, options] of Object.entries(choices)) {
    const radios = page.getByRole('radiogroup', { name: group, exact: true });
    for (const name of options) {
      shown[`${group} ${name}`] = await radios.getByRole('radio', { name, exact: true }).getAttribute('aria-checked');
    }
  }
  return shown;
}

test('the Centish tab icon loads under the site base path', async ({ page }) => {
  await page.goto('./');
  const icon = page.locator('link[rel="icon"]');
  await expect(icon).toHaveAttribute('type', 'image/svg+xml');
  const size = await icon.evaluate(async (link: HTMLLinkElement) => {
    const image = new Image();
    image.src = link.href;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  });
  expect(size).toEqual([128, 128]);
});

test('the amp loads with its matched settings', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('./');

  for (const name of sliders) {
    await expect(page.getByRole('slider', { name, exact: true })).toHaveAttribute('aria-valuetext', /\d/);
  }
  for (const name of buttons) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  for (const [group, options] of Object.entries(choices)) {
    const radios = page.getByRole('radiogroup', { name: group, exact: true });
    for (const name of options) await expect(radios.getByRole('radio', { name, exact: true })).toBeVisible();
  }
  // Loaded is matched: Reset, which recalls every default, changes nothing.
  const loaded = await panel(page);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  expect(await panel(page)).toEqual(loaded);
  expect(errors).toEqual([]);
});

test('a knob answers the keyboard, and Reset restores the matched sound', async ({ page }) => {
  await page.goto('./');
  const drive = page.getByRole('slider', { name: 'Lead Drive', exact: true });
  const matched = (await drive.getAttribute('aria-valuetext'))!;
  await drive.focus();
  await page.keyboard.press('ArrowUp');
  await expect(drive).not.toHaveAttribute('aria-valuetext', matched);
  await page.getByRole('radio', { name: '16x', exact: true }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(drive).toHaveAttribute('aria-valuetext', matched);
  await expect(page.getByRole('radio', { name: '16x', exact: true })).not.toHaveAttribute('aria-checked', 'true');
});

test('Gate responds to keyboard and reset in the browser', async ({ page }) => {
  await page.goto('./');
  const gate = page.getByRole('slider', { name: 'Gate', exact: true });
  await expect(gate).toHaveAttribute('aria-valuetext', '-40.0 dB');
  await expect(page.getByRole('img', { name: 'Gate closed', exact: true })).toBeVisible();

  await gate.focus();
  await page.keyboard.press('ArrowUp');
  await expect(gate).not.toHaveAttribute('aria-valuetext', '-40.0 dB');

  await page.keyboard.press('Home');
  await expect(gate).toHaveAttribute('aria-valuetext', '-40.0 dB');

  await page.keyboard.press('ArrowDown');
  await expect(gate).not.toHaveAttribute('aria-valuetext', '-40.0 dB');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(gate).toHaveAttribute('aria-valuetext', '-40.0 dB');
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
  await expect(page.getByRole('img', { name: 'Gate open', exact: true })).toBeVisible({ timeout: 20_000 });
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

const presetMenu = (page: Page, name: string) => page.getByRole('button', { name: `Preset menu: ${name}`, exact: true });

test('the preset buttons and menu browse the factory presets, wrapping around', async ({ page }) => {
  await page.goto('./');
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  const matched = await panel(page);

  await page.getByRole('button', { name: 'Previous preset', exact: true }).click();
  await expect(presetMenu(page, 'No Equaliser')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'EQ', exact: true }).getByRole('radio', { name: 'Out', exact: true }))
    .toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  expect(await panel(page)).toEqual(matched);

  await presetMenu(page, 'Default').click();
  await page.getByRole('menuitem', { name: 'Open Crunch', exact: true }).click();
  await expect(presetMenu(page, 'Open Crunch')).toBeVisible();
  expect(await panel(page)).not.toEqual(matched);
});

test('an edit marks the preset modified, and Ctrl+Z takes the mark away', async ({ page }) => {
  await page.goto('./');
  const leadFat = page.getByRole('button', { name: 'Lead Fat', exact: true });
  await leadFat.click();
  await expect(presetMenu(page, 'Default, modified')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();

  await leadFat.press('Control+z');
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await page.keyboard.press('Control+Shift+z');
  await expect(presetMenu(page, 'Default, modified')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
});

test('A/B keeps two setups, each with its preset', async ({ page }) => {
  await page.goto('./');
  const compare = page.getByRole('radiogroup', { name: 'Compare A/B', exact: true });
  const a = await panel(page);
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  // B starts as A.
  expect(await panel(page)).toEqual(a);
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  const b = await panel(page);
  expect(b).not.toEqual(a);

  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  expect(await panel(page)).toEqual(a);
  await page.getByRole('button', { name: 'Copy A to B', exact: true }).click();
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  expect(await panel(page)).toEqual(a);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  expect(await panel(page)).toEqual(b);
});

test('Save keeps the panel as a user preset, which the menu lists after a reload', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await page.getByRole('button', { name: 'Lead Fat', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm, modified')).toBeVisible();
  const edited = await panel(page);

  // Also set non-default boost values on the Input page before saving.
  const lower = page.getByRole('radiogroup', { name: 'Lower panel', exact: true });
  await lower.getByRole('radio', { name: 'Input', exact: true }).click();
  await page.getByRole('button', { name: 'Input Boost', exact: true }).click();
  await page.getByRole('combobox', { name: 'Boost Type', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Super OD', exact: true }).click();
  const boostLevel = page.getByRole('slider', { name: 'Boost Level', exact: true });
  await boostLevel.focus();
  await page.keyboard.press('ArrowUp');
  const savedLevel = (await boostLevel.getAttribute('aria-valuetext'))!;
  expect(savedLevel).not.toBe('12.0 dB');

  await page.getByRole('button', { name: 'Save preset', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save preset', exact: true });
  await expect(dialog).toBeVisible();
  // Prefilled with the preset showing, and selected: typing replaces it.
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Clean Rhythm');
  await page.keyboard.type('Web Tone');
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Web Tone');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(presetMenu(page, 'Web Tone')).toBeVisible();

  // The browser keeps it (IndexedDB): after a reload, the menu lists it, and
  // it loads both the Amp page and the Input page boost settings.
  await page.reload();
  await page.getByRole('button', { name: /^Preset menu: / }).click();
  await page.getByRole('menuitem', { name: 'Default', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await presetMenu(page, 'Default').click();
  await page.getByRole('menuitem', { name: 'Web Tone', exact: true }).click();
  await expect(presetMenu(page, 'Web Tone')).toBeVisible();
  expect(await panel(page)).toEqual(edited);

  await page.getByRole('radiogroup', { name: 'Lower panel', exact: true }).getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Input Boost', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('combobox', { name: 'Boost Type', exact: true })).toContainText('Super OD');
  await expect(page.getByRole('slider', { name: 'Boost Level', exact: true })).toHaveAttribute('aria-valuetext', savedLevel);
});

test('the Input page retains the boost through presets and A/B', async ({ page }) => {
  await page.goto('./');
  const lower = page.getByRole('radiogroup', { name: 'Lower panel', exact: true });
  const compare = page.getByRole('radiogroup', { name: 'Compare A/B', exact: true });
  await expect(lower.getByRole('radio', { name: 'Amp', exact: true })).toHaveAttribute('aria-checked', 'true');

  await lower.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(lower.getByRole('radio', { name: 'Input', exact: true })).toHaveAttribute('aria-checked', 'true');
  const toggle = page.getByRole('button', { name: 'Input Boost', exact: true });
  const type = page.getByRole('combobox', { name: 'Boost Type', exact: true });
  const level = page.getByRole('slider', { name: 'Boost Level', exact: true });

  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(type).toContainText('Neutral');
  await expect(level).toHaveAttribute('aria-valuetext', '12.0 dB');

  // Edit all three controls on A.
  await toggle.click();
  await type.click();
  await page.getByRole('menuitem', { name: 'T808', exact: true }).click();
  await level.focus();
  await page.keyboard.press('ArrowUp');
  const editedLevel = (await level.getAttribute('aria-valuetext'))!;
  expect(editedLevel).not.toBe('12.0 dB');

  // Switch to B (starts as A), then load Clean Rhythm (resets boost to Off / Neutral / 12.0 dB).
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(type).toContainText('T808');
  await expect(level).toHaveAttribute('aria-valuetext', editedLevel);

  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(type).toContainText('Neutral');
  await expect(level).toHaveAttribute('aria-valuetext', '12.0 dB');

  // Return to A and verify the edited boost is still intact.
  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(type).toContainText('T808');
  await expect(level).toHaveAttribute('aria-valuetext', editedLevel);

  // Switch back to Amp and confirm the Amp page controls are back.
  await lower.getByRole('radio', { name: 'Amp', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Lead', exact: true })).toBeVisible();
});

test('the Input EQ responds to keyboard edits, switch, endpoints, Reset, A/B and plays demo DI', async ({ page }) => {
  await page.goto('./');
  const lower = page.getByRole('radiogroup', { name: 'Lower panel', exact: true });
  const compare = page.getByRole('radiogroup', { name: 'Compare A/B', exact: true });

  await lower.getByRole('radio', { name: 'Input', exact: true }).click();
  const eqToggle = page.getByRole('button', { name: 'Input EQ', exact: true });
  const eqType = page.getByRole('radiogroup', { name: 'EQ Type', exact: true });
  const freq = page.getByRole('slider', { name: 'EQ Frequency', exact: true });
  const q = page.getByRole('slider', { name: 'EQ Q', exact: true });
  const gain = page.getByRole('slider', { name: 'EQ Gain', exact: true });
  const lowCut = page.getByRole('slider', { name: 'Low Cut', exact: true });
  const highCut = page.getByRole('slider', { name: 'High Cut', exact: true });
  const definition = page.getByRole('slider', { name: 'Definition', exact: true });
  const band = page.getByRole('slider', { name: 'Input EQ band', exact: true });

  await expect(eqToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(eqType.getByRole('radio', { name: 'Peaking', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(q).toHaveAttribute('aria-valuetext', '0.707');
  await expect(gain).toHaveAttribute('aria-valuetext', '0.0 dB');
  await expect(lowCut).toHaveAttribute('aria-valuetext', 'Off');
  await expect(highCut).toHaveAttribute('aria-valuetext', 'Off');
  await expect(definition).toHaveAttribute('aria-valuetext', '0.0');
  await expect(band).toBeVisible();

  // Keyboard edits on knobs, Off endpoints, Type, and band handle.
  await eqToggle.click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'true');
  await eqType.getByRole('radio', { name: 'Low Shelf', exact: true }).click();
  await expect(eqType.getByRole('radio', { name: 'Low Shelf', exact: true })).toHaveAttribute('aria-checked', 'true');

  await lowCut.focus();
  await page.keyboard.press('ArrowUp');
  await expect(lowCut).not.toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('Home');
  await expect(lowCut).toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('ArrowUp');
  const editedLowCut = (await lowCut.getAttribute('aria-valuetext'))!;

  await highCut.focus();
  await page.keyboard.press('ArrowDown');
  await expect(highCut).not.toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('Home');
  await expect(highCut).toHaveAttribute('aria-valuetext', 'Off');

  await band.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  const editedFreq = (await freq.getAttribute('aria-valuetext'))!;
  const editedGain = (await gain.getAttribute('aria-valuetext'))!;
  expect(Number(await freq.getAttribute('aria-valuenow')) / 1000).toBeCloseTo(1000 ** 0.01, 2);
  expect(editedGain).not.toBe('0.0 dB');

  // Turning Input EQ off preserves settings; turning it back on restores active EQ.
  await eqToggle.click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(gain).toHaveAttribute('aria-valuetext', editedGain);
  await expect(lowCut).toHaveAttribute('aria-valuetext', editedLowCut);
  await eqToggle.click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'true');

  // Compare A/B retains distinct EQ states.
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(gain).toHaveAttribute('aria-valuetext', '0.0 dB');
  await expect(lowCut).toHaveAttribute('aria-valuetext', 'Off');

  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(freq).toHaveAttribute('aria-valuetext', editedFreq);
  await expect(gain).toHaveAttribute('aria-valuetext', editedGain);
  await expect(lowCut).toHaveAttribute('aria-valuetext', editedLowCut);

  // Demo DI reaches the output meter while Input is selected with EQ active.
  const output = page.getByRole('progressbar', { name: 'Output peak' });
  await page.getByRole('button', { name: 'Play' }).click();
  await expect
    .poll(async () => Number(await output.getAttribute('aria-valuenow')), { timeout: 20_000 })
    .toBeGreaterThan(-40);
});
