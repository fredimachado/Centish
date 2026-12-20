import { launchPlugin, sine } from '@soundor/vitest-e2e';
import { expect, test } from 'vitest';

test('dragging the Lead Drive knob changes the plugin and Reset recalls the matched setting', async () => {
  const plugin = await launchPlugin();
  const dial = plugin.getByRole('adjustable', { name: 'Lead Drive' });
  const matched = await plugin.parameter('Lead Drive').get();
  // The editor and the host show the matched setting alike.
  await expect(dial).toHaveValueText(matched.display!);
  await dial.drag({ deltaY: -300 });
  await expect(plugin.parameter('Lead Drive')).toHaveNormalizedValue(1);
  await plugin.getByRole('button', { name: 'Reset' }).click();
  await expect(dial).toHaveValueText(matched.display!);
  await expect.poll(async () => (await plugin.parameter('Lead Drive').get()).plain).toBeCloseTo(matched.plain);
});

test('the keyboard and independent Cab and Double buttons update the host', async () => {
  const plugin = await launchPlugin();
  const dial = plugin.getByRole('adjustable', { name: 'Lead Drive' });
  const { plain } = await plugin.parameter('Lead Drive').get();
  await dial.press('ArrowUp');
  await expect(dial).toHaveFocus();
  await expect(dial).toHaveValueText((plain + 0.1).toFixed(1));
  await plugin.getByRole('togglebutton', { name: 'Double' }).click();
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(1);
  await plugin.getByRole('togglebutton', { name: 'Cab' }).click();
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Double')).toHaveNormalizedValue(1);
  await plugin.getByRole('button', { name: 'Reset' }).click();
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Double')).toHaveNormalizedValue(0);
});

test('the amp switches and the EQ and Oversampling selectors reach the host, and Reset recalls them', async () => {
  const plugin = await launchPlugin();
  const titles = ['Lead', 'Lead Fat', 'EQ', 'Oversampling'];
  const defaults = new Map<string, number>();
  for (const title of titles) defaults.set(title, (await plugin.parameter(title).get()).normalized);

  await plugin.getByRole('togglebutton', { name: 'Lead' }).click();
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(1 - defaults.get('Lead')!);
  await plugin.getByRole('togglebutton', { name: 'Lead Fat' }).click();
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(1 - defaults.get('Lead Fat')!);
  // Three options each: In / Out / Auto and 4x / 8x / 16x.
  await plugin.getByRole('radio', { name: 'Auto' }).click();
  await expect(plugin.parameter('EQ')).toHaveNormalizedValue(1);
  await plugin.getByRole('radio', { name: '4x' }).click();
  await expect(plugin.parameter('Oversampling')).toHaveNormalizedValue(0);

  await plugin.getByRole('button', { name: 'Reset' }).click();
  for (const title of titles) {
    await expect(plugin.parameter(title)).toHaveNormalizedValue(defaults.get(title)!);
  }
});

test('host automation reaches the editor', async () => {
  const plugin = await launchPlugin();
  await plugin.parameter('Output').set({ plain: -12 });
  await expect(plugin.getByText('-12.0 dB')).toBeVisible();
  await plugin.parameter('EQ 750').set({ plain: 6.4 });
  await expect(plugin.getByRole('adjustable', { name: 'EQ 750' })).toHaveValueText('6.4');
});

test('Gate in the editor and host agree on Off, opening and reset', async () => {
  const plugin = await launchPlugin();
  const dial = plugin.getByRole('adjustable', { name: 'Gate', exact: true });
  const initial = await plugin.parameter('Gate').get();
  expect(initial.plain).toBeCloseTo(-40);
  expect(initial.display).toBe('-40.0 dB');
  await expect(dial).toHaveValueText('-40.0 dB');
  await expect(plugin.getByRole('image', { name: 'Gate closed', exact: true })).toBeVisible();

  // Drag Gate to its minimum (Off) and verify host and editor agree.
  await dial.drag({ deltaY: 300 });
  await expect(plugin.parameter('Gate')).toHaveNormalizedValue(0);
  await expect(dial).toHaveValueText('Off');
  await expect(plugin.getByText('Off', { exact: true })).toBeVisible();
  expect((await plugin.parameter('Gate').get()).display).toBe('Off');
  await expect(plugin.getByRole('image', { name: 'Gate off', exact: true })).toBeVisible();

  // Home returns Gate to default -40.0 dB.
  await dial.press('Home');
  await expect(dial).toHaveValueText('-40.0 dB');
  await expect.poll(async () => (await plugin.parameter('Gate').get()).plain).toBeCloseTo(-40);
  await expect(plugin.getByRole('image', { name: 'Gate closed', exact: true })).toBeVisible();

  // Process a sustained loud signal to light the indicator, then silence to extinguish it.
  const loud = sine(220, { seconds: 0.2, amplitude: 0.5 });
  await plugin.host.process({ inputs: [[loud]] });
  await expect(plugin.getByRole('image', { name: 'Gate open', exact: true })).toBeVisible();

  await plugin.host.process({ frames: 24000 });
  await expect(plugin.getByRole('image', { name: 'Gate closed', exact: true })).toBeVisible();

  // Disable Gate during a loud signal: light shows dark Off state.
  await plugin.host.process({ inputs: [[loud]] });
  await expect(plugin.getByRole('image', { name: 'Gate open', exact: true })).toBeVisible();
  await dial.drag({ deltaY: 300 });
  await expect(dial).toHaveValueText('Off');
  await plugin.host.process({ inputs: [[loud]] });
  await expect(plugin.getByRole('image', { name: 'Gate off', exact: true })).toBeVisible();

  // Reset restores -40.0 dB and Undo restores Off.
  await plugin.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dial).toHaveValueText('-40.0 dB');
  await expect.poll(async () => (await plugin.parameter('Gate').get()).plain).toBeCloseTo(-40);
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(dial).toHaveValueText('Off');
  await expect(plugin.parameter('Gate')).toHaveNormalizedValue(0);
});

test('the Input page edits the host and follows automation', async () => {
  const plugin = await launchPlugin();
  const inputTab = plugin.getByRole('radio', { name: 'Input', exact: true });
  const ampTab = plugin.getByRole('radio', { name: 'Amp', exact: true });
  await expect(ampTab).toBeChecked();

  await inputTab.click();
  await expect(inputTab).toBeChecked();
  const toggle = plugin.getByRole('togglebutton', { name: 'Input Boost', exact: true });
  const type = plugin.getByRole('combobox', { name: 'Boost Type', exact: true });
  const level = plugin.getByRole('adjustable', { name: 'Boost Level', exact: true });
  await expect(toggle).toBeVisible();
  await expect(type).toHaveValueText('Neutral');
  await expect(level).toHaveValueText('12.0 dB');

  await toggle.click();
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(1);

  await type.click();
  await plugin.getByRole('menuitem', { name: 'T808', exact: true }).click();
  await expect(type).toHaveValueText('T808');
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0.25);

  await level.drag({ deltaY: -120 });
  await expect.poll(async () => (await plugin.parameter('Boost Level').get()).plain).toBeGreaterThan(15);

  // Host automation updates the formatted display on Input, and while hidden on Amp.
  await plugin.parameter('Boost Level').set({ plain: 17.3 });
  await expect(level).toHaveValueText('17.3 dB');

  await level.press('Home');
  await expect(level).toHaveValueText('12.0 dB');
  await expect.poll(async () => (await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(12);

  await ampTab.click();
  await plugin.parameter('Boost Type').set(0.75); // AC Boost
  await plugin.parameter('Boost Level').set({ plain: 8.5 });
  await inputTab.click();
  await expect(type).toHaveValueText('AC Boost');
  await expect(level).toHaveValueText('8.5 dB');

  // Loading Default restores Off / Neutral / 12.0 dB.
  await plugin.getByRole('button', { name: 'Preset menu: Default, modified', exact: true }).click();
  await plugin.getByRole('menuitem', { name: 'Default', exact: true }).click();
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(type).toHaveValueText('Neutral');
  await expect(level).toHaveValueText('12.0 dB');
});
