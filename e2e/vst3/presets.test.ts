import { readSnapshot, record } from '@soundor/core/state';
import { launchHost, launchPlugin, rms, sine, type Vst3Plugin } from '@soundor/vitest-e2e';
import { expect, test } from 'vitest';

import { session080B } from './fixtures/centish-0.8.0-b';
import { sessionSchema2B } from './fixtures/centish-schema-2-b';
import { sessionSchema3B } from './fixtures/centish-schema-3-b';

// Presets, A/B and undo in the Debug build's editor, heard through the
// processor. The preset names are factory-presets.ts's, in its order. The
// user's own presets (Documents/Centish/Centish/Presets) follow them in the
// list, so no step here wraps around its ends.
const input = sine(146.83, { seconds: 0.5, amplitude: 0.18 });

/** What the amp makes of the same DI from a settled start. */
async function sound(plugin: Vst3Plugin) {
  await plugin.host.reset();
  await plugin.host.process({ frames: 8192 });
  return (await plugin.host.process({ inputs: [[input]] })).outputs[0]![0]!;
}

/** How far apart two renders are, relative to the first: under 1e-3 (-60 dB) is the same sound. */
const change = (a: Float32Array, b: Float32Array) => rms(a.map((v, i) => v - b[i]!)) / rms(a);

const presetMenu = (plugin: Vst3Plugin, name: string) =>
  plugin.getByRole('button', { name: `Preset menu: ${name}`, exact: true });

test('a preset picked in the editor changes the sound and the host’s values, and leaves the setup alone', async () => {
  const plugin = await launchPlugin();
  await expect(presetMenu(plugin, 'Default')).toBeVisible();
  await plugin.parameter('Input').set({ plain: 3 });
  await plugin.parameter('Gate').set({ plain: -25 });
  const matched = await sound(plugin);
  const volume = (await plugin.parameter('Volume').get()).plain;

  await plugin.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(plugin, 'Clean Rhythm')).toBeVisible();
  const loaded = await plugin.parameter('Volume').get();
  expect(loaded.plain).not.toBeCloseTo(volume);
  await expect(plugin.getByRole('adjustable', { name: 'Volume', exact: true })).toHaveValueText(loaded.display!);
  expect((await plugin.parameter('Input').get()).plain).toBeCloseTo(3);
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(1);
  expect(change(matched, await sound(plugin))).toBeGreaterThan(0.1);

  // The menu, then the previous button. The user's own presets come after
  // the factory ones, so neither end of the list is the factory's here.
  await presetMenu(plugin, 'Clean Rhythm').click();
  await plugin.getByRole('menuitem', { name: 'No Equaliser', exact: true }).click();
  await expect(presetMenu(plugin, 'No Equaliser')).toBeVisible();
  await expect(plugin.parameter('EQ')).toHaveNormalizedValue(0.5);
  await plugin.getByRole('button', { name: 'Previous preset', exact: true }).click();
  await expect(presetMenu(plugin, 'Deep Scoop')).toBeVisible();
  await presetMenu(plugin, 'Deep Scoop').click();
  await plugin.getByRole('menuitem', { name: 'Default', exact: true }).click();
  await expect(presetMenu(plugin, 'Default')).toBeVisible();
  expect(change(matched, await sound(plugin))).toBeLessThan(1e-3);
});

test('A and B in the editor each keep their sound and their preset', async () => {
  const plugin = await launchPlugin();
  await plugin.parameter('Gate').set({ plain: -25 });
  const a = await sound(plugin);
  await plugin.getByRole('radio', { name: 'B', exact: true }).click();
  // B starts as A.
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  expect(change(a, await sound(plugin))).toBeLessThan(1e-3);
  await presetMenu(plugin, 'Default').click();
  await plugin.getByRole('menuitem', { name: 'No Equaliser', exact: true }).click();
  await expect(presetMenu(plugin, 'No Equaliser')).toBeVisible();
  const b = await sound(plugin);
  expect(change(a, b)).toBeGreaterThan(0.1);

  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(presetMenu(plugin, 'Default')).toBeVisible();
  await expect(plugin.parameter('EQ')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  expect(change(a, await sound(plugin))).toBeLessThan(1e-3);
  await plugin.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(presetMenu(plugin, 'No Equaliser')).toBeVisible();
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  expect(change(b, await sound(plugin))).toBeLessThan(1e-3);
});

test('a saved session brings back both setups, the side showing and each preset', async () => {
  const plugin = await launchPlugin();
  await plugin.parameter('Gate').set({ plain: -25 });
  await plugin.getByRole('button', { name: 'Next preset', exact: true }).click();
  await plugin.getByRole('togglebutton', { name: 'Lead Fat', exact: true }).click();
  await plugin.parameter('Input Boost').set(1);
  await plugin.parameter('Boost Type').set(0.25); // T808
  await plugin.parameter('Boost Level').set({ plain: 17.3 });
  await plugin.parameter('Input EQ').set(1);
  await plugin.parameter('EQ Type').set(0.5); // Low Shelf
  await plugin.parameter('EQ Frequency').set({ plain: 800 });
  await plugin.parameter('EQ Q').set({ plain: 1.8 });
  await plugin.parameter('EQ Gain').set({ plain: 6.2 });
  await plugin.parameter('Low Cut').set({ plain: 300 });
  await plugin.parameter('High Cut').set({ plain: 7000 });
  await plugin.parameter('Definition').set({ plain: 4.5 });
  const a = await sound(plugin);
  await plugin.getByRole('radio', { name: 'B', exact: true }).click();
  await presetMenu(plugin, 'Clean Rhythm, modified').click();
  await plugin.getByRole('menuitem', { name: 'Singing Lead', exact: true }).click();
  // Disabled boost and disabled EQ with non-default stored values on B.
  await plugin.parameter('Input Boost').set(0);
  await plugin.parameter('Boost Type').set(1); // Treble Boost
  await plugin.parameter('Boost Level').set({ plain: 4.5 });
  await plugin.parameter('Input EQ').set(0);
  await plugin.parameter('EQ Type').set(1); // High Shelf
  await plugin.parameter('EQ Frequency').set({ plain: 3200 });
  await plugin.parameter('EQ Q').set({ plain: 2.8 });
  await plugin.parameter('EQ Gain').set({ plain: -4.2 });
  await plugin.parameter('Low Cut').set({ plain: 90 });
  await plugin.parameter('High Cut').set({ plain: 12000 });
  await plugin.parameter('Definition').set({ plain: -5.4 });
  const b = await sound(plugin);
  expect(change(a, b)).toBeGreaterThan(0.1);
  const saved = await plugin.host.getState();

  await plugin.host.recreate();
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-40);
  expect(change(b, await sound(plugin))).toBeGreaterThan(0.1);
  await plugin.host.setState(saved);
  await plugin.openEditor();

  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Singing Lead, modified')).toBeVisible();
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(1);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(4.5);
  await expect(plugin.parameter('Input EQ')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('EQ Type')).toHaveNormalizedValue(1);
  expect((await plugin.parameter('EQ Frequency').get()).plain).toBeCloseTo(3200, 0);
  expect((await plugin.parameter('EQ Q').get()).plain).toBeCloseTo(2.8, 2);
  expect((await plugin.parameter('EQ Gain').get()).plain).toBeCloseTo(-4.2, 1);
  expect((await plugin.parameter('Low Cut').get()).plain).toBeCloseTo(90, 0);
  expect((await plugin.parameter('High Cut').get()).plain).toBeCloseTo(12000, 0);
  expect((await plugin.parameter('Definition').get()).plain).toBeCloseTo(-5.4, 1);
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('Treble Boost');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('4.5 dB');
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).not.toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'High Shelf', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('-4.2 dB');
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('90.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('12000.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveValueText('-5.4');
  expect(change(b, await sound(plugin))).toBeLessThan(1e-3);
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(presetMenu(plugin, 'Clean Rhythm, modified')).toBeVisible();
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0.25);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(17.3);
  await expect(plugin.parameter('Input EQ')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('EQ Type')).toHaveNormalizedValue(0.5);
  expect((await plugin.parameter('EQ Frequency').get()).plain).toBeCloseTo(800, 0);
  expect((await plugin.parameter('EQ Q').get()).plain).toBeCloseTo(1.8, 2);
  expect((await plugin.parameter('EQ Gain').get()).plain).toBeCloseTo(6.2, 1);
  expect((await plugin.parameter('Low Cut').get()).plain).toBeCloseTo(300, 0);
  expect((await plugin.parameter('High Cut').get()).plain).toBeCloseTo(7000, 0);
  expect((await plugin.parameter('Definition').get()).plain).toBeCloseTo(4.5, 1);
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('T808');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('17.3 dB');
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'Low Shelf', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('6.2 dB');
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('300.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('7000.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveValueText('4.5');
  expect(change(a, await sound(plugin))).toBeLessThan(1e-3);
  // Undo history is not saved: the switch is the only step.
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(plugin.getByRole('button', { name: 'Undo', exact: true })).not.toBeEnabled();
});

test('Undo and Redo in the editor, and Ctrl+Z, change what the processor does', async () => {
  const plugin = await launchPlugin();
  const before = await sound(plugin);
  await plugin.getByRole('togglebutton', { name: 'Lead', exact: true }).click();
  const after = await sound(plugin);
  expect(change(before, after)).toBeGreaterThan(0.1);

  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(change(before, await sound(plugin))).toBeLessThan(1e-3);
  await plugin.getByRole('button', { name: 'Redo', exact: true }).click();
  expect(change(after, await sound(plugin))).toBeLessThan(1e-3);

  // The shortcut reaches the editor from a focused control.
  await plugin.getByRole('togglebutton', { name: 'Lead', exact: true }).focus();
  await plugin.keyboard.press('Control+z');
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(1);
  expect(change(before, await sound(plugin))).toBeLessThan(1e-3);
  await plugin.keyboard.press('Control+Shift+z');
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(0);
  await plugin.keyboard.press('Control+z');
  await plugin.keyboard.press('Control+y');
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(0);
  // And with nothing focused: a press on the bare panel, by the meters.
  await plugin.pointer.click(5, 590);
  await plugin.keyboard.press('Control+z');
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(1);
});

test('a 0.8.0 session restores B and the edited A behind it', async () => {
  const plugin = await launchPlugin();
  await plugin.host.recreate();
  await plugin.host.setState(historicalSession(session080B));
  await plugin.openEditor();

  // B is showing before any A/B action, with its edited preset and shared setup.
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Open Crunch, modified')).toBeVisible();
  expect((await plugin.parameter('Lead Drive').get()).plain).toBeCloseTo(6.5);
  expect((await plugin.parameter('Volume').get()).plain).toBeCloseTo(5);
  expect((await plugin.parameter('Input').get()).plain).toBeCloseTo(3);
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-40);
  expect((await plugin.parameter('Spread').get()).plain).toBeCloseTo(6);
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(12);
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('Neutral');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('12.0 dB');
  const b = await sound(plugin);
  expect(rms(b)).toBeGreaterThan(0.005);

  // Switching to A restores the hidden setup and its preset identity.
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'A', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Clean Rhythm, modified')).toBeVisible();
  expect((await plugin.parameter('Treble').get()).plain).toBeCloseTo(2.5);
  expect((await plugin.parameter('Volume').get()).plain).toBeCloseTo(4);
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('Input').get()).plain).toBeCloseTo(3);
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-40);
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(12);
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('Neutral');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('12.0 dB');
  const a = await sound(plugin);
  expect(rms(a)).toBeGreaterThan(0.005);
  expect(change(a, b)).toBeGreaterThan(0.1);

  // Undo returns to the restored B and stops: prior session history did not come back.
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Open Crunch, modified')).toBeVisible();
  await expect(plugin.getByRole('button', { name: 'Undo', exact: true })).not.toBeEnabled();
  expect(change(b, await sound(plugin))).toBeLessThan(1e-3);
});

test('restoring the same 0.8.0 session twice discards intervening edits', async () => {
  const plugin = await launchPlugin();
  await plugin.host.recreate();
  await plugin.host.setState(historicalSession(session080B));
  await plugin.openEditor();

  // Edit both sides away from the captured values.
  await plugin.parameter('Lead Drive').set({ plain: 1.5 });
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await plugin.parameter('Treble').set({ plain: 9.5 });
  await plugin.getByRole('togglebutton', { name: 'Lead Fat', exact: true }).click();
  expect((await plugin.parameter('Treble').get()).plain).toBeCloseTo(9.5);
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(0);

  // Recreate and restore the original fixture bytes again.
  await plugin.host.recreate();
  await plugin.host.setState(historicalSession(session080B));
  await plugin.openEditor();

  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Open Crunch, modified')).toBeVisible();
  expect((await plugin.parameter('Lead Drive').get()).plain).toBeCloseTo(6.5);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(12);
  // Edit B's boost before switching to A to confirm A still restores 12 dB.
  await plugin.parameter('Input Boost').set(1);
  await plugin.parameter('Boost Level').set({ plain: 21 });
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(presetMenu(plugin, 'Clean Rhythm, modified')).toBeVisible();
  expect((await plugin.parameter('Treble').get()).plain).toBeCloseTo(2.5);
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(12);
});

test('schema 2 restores both edited boost setups', async () => {
  const plugin = await launchPlugin();
  await plugin.host.recreate();
  await plugin.host.setState(historicalSession(sessionSchema2B));
  await plugin.openEditor();

  // B is showing: Singing Lead with Lead Drive 8.0 and disabled boost at Treble Boost / 0.0 dB.
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Singing Lead, modified')).toBeVisible();
  expect((await plugin.parameter('Lead Drive').get()).plain).toBeCloseTo(8);
  expect((await plugin.parameter('Volume').get()).plain).toBeCloseTo(6.5);
  expect((await plugin.parameter('Input').get()).plain).toBeCloseTo(2.5);
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  expect((await plugin.parameter('Spread').get()).plain).toBeCloseTo(8.5);
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(1);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(0);
  await expect(plugin.getByRole('button', { name: 'Undo', exact: true })).not.toBeEnabled();
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('Treble Boost');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('0.0 dB');
  const b = await sound(plugin);
  expect(rms(b)).toBeGreaterThan(0.005);

  // Switching to A restores Clean Rhythm with Treble 3.5, Lead Fat On and enabled T808 / 17.5 dB.
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'A', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Clean Rhythm, modified')).toBeVisible();
  expect((await plugin.parameter('Treble').get()).plain).toBeCloseTo(3.5);
  expect((await plugin.parameter('Volume').get()).plain).toBeCloseTo(4);
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('Input').get()).plain).toBeCloseTo(2.5);
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-25);
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0.25);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(17.5);
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('T808');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('17.5 dB');
  const a = await sound(plugin);
  expect(rms(a)).toBeGreaterThan(0.005);
  expect(change(a, b)).toBeGreaterThan(0.1);

  // Undo returns to B and stops: prior session history did not come back.
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Singing Lead, modified')).toBeVisible();
  await expect(plugin.getByRole('button', { name: 'Undo', exact: true })).not.toBeEnabled();
  expect(change(b, await sound(plugin))).toBeLessThan(1e-3);
});

test('schema 3 fixture restores its edited A and B', async () => {
  // Normalized host readbacks from the schema-3 capture at DSP baseline 54c350c.
  // capture-readback.json supplies the original subset; full-capture-readback.json
  // supplements it by restoring those exact bytes in the unchanged baseline build.
  // Both evidence files are in scratchpad/t1 (the full readback in review-round-1).
  // Shared settings are repeated on both sides so A/B cannot change the setup.
  const expectedParameters = [
    { name: 'Input', a: 0.5520833333333334, b: 0.5520833333333334 },
    { name: 'Volume', a: 0.4, b: 0.65 },
    { name: 'Treble', a: 0.35, b: 0.65 },
    { name: 'Bass', a: 0.45, b: 0.3 },
    { name: 'Middle', a: 0.55, b: 0.65 },
    { name: 'Lead Drive', a: 0.45, b: 0.8 },
    { name: 'Lead Master', a: 0.35, b: 0.35 },
    { name: 'Master', a: 0.25, b: 0.3099999904632568 },
    { name: 'Lead', a: 0, b: 1 },
    { name: 'Rhythm Bright', a: 1, b: 0 },
    { name: 'Lead Bright', a: 0, b: 0 },
    { name: 'Lead Fat', a: 1, b: 1 },
    { name: 'EQ', a: 0, b: 0 },
    { name: 'EQ 80', a: 0.6, b: 0.55 },
    { name: 'EQ 240', a: 0.5, b: 0.55 },
    { name: 'EQ 750', a: 0.4, b: 0.625 },
    { name: 'EQ 2200', a: 0.55, b: 0.575 },
    { name: 'EQ 6600', a: 0.65, b: 0.45 },
    { name: 'Output', a: 0.75, b: 0.75 },
    { name: 'Double', a: 0, b: 0 },
    { name: 'Spread', a: 0.3235294117647059, b: 0.3235294117647059 },
    { name: 'Bypass', a: 0, b: 0 },
    { name: 'Cab', a: 0, b: 0 },
    { name: 'Oversampling', a: 0.5, b: 0.5 },
    { name: 'Gate', a: 0.9285714285714286, b: 0.9285714285714286 },
    { name: 'Input Boost', a: 1, b: 1 },
    { name: 'Boost Type', a: 0.25, b: 1 },
    { name: 'Boost Level', a: 0.7208333015441895, b: 0.1875 },
    { name: 'Input EQ', a: 1, b: 1 },
    { name: 'EQ Type', a: 0.5, b: 1 },
    { name: 'EQ Frequency', a: 0.5340199971093208, b: 0.7347066608853082 },
    { name: 'EQ Q', a: 0.7835365094898376, b: 0.9033107572623829 },
    { name: 'EQ Gain', a: 0.7583333253860474, b: 0.32500000794728595 },
    { name: 'Low Cut', a: 0.6922378005816024, b: 0.38447560116320495 },
    { name: 'High Cut', a: 0.6495607655709434, b: 0.829482217661603 },
    { name: 'Definition', a: 0.725, b: 0.22999999523162842 },
    { name: 'Input Boost R', a: 1, b: 1 },
    { name: 'Boost Type R', a: 0.25, b: 1 },
    { name: 'Boost Level R', a: 0.7208333015441895, b: 0.1875 },
    { name: 'Input EQ R', a: 1, b: 1 },
    { name: 'EQ Type R', a: 0.5, b: 1 },
    { name: 'EQ Frequency R', a: 0.5340199971093208, b: 0.7347066608853082 },
    { name: 'EQ Q R', a: 0.7835365094898376, b: 0.9033107572623829 },
    { name: 'EQ Gain R', a: 0.7583333253860474, b: 0.32500000794728595 },
    { name: 'Low Cut R', a: 0.6922378005816024, b: 0.38447560116320495 },
    { name: 'High Cut R', a: 0.6495607655709434, b: 0.829482217661603 },
    { name: 'Definition R', a: 0.725, b: 0.22999999523162842 },
  ];

  const plugin = await launchPlugin();
  await plugin.host.recreate();
  await plugin.host.setState(historicalSession(sessionSchema3B));
  await plugin.openEditor();

  // B is showing; A's edited Clean Rhythm is hidden in the saved session.
  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Singing Lead, modified')).toBeVisible();
  expect((await plugin.host.getParameters()).map(({ title }) => title).sort()).toEqual(
    expectedParameters.map(({ name }) => name).sort(),
  );
  for (const { name, b } of expectedParameters) {
    expect((await plugin.parameter(name).get()).normalized, `B: ${name}`).toBeCloseTo(b, 6);
  }
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('Treble Boost');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('4.5 dB');
  await expect(plugin.getByRole('togglebutton', { name: 'Input Boost', exact: true })).toBeChecked();
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'High Shelf', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'EQ Frequency', exact: true })).toHaveValueText('3200 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'EQ Q', exact: true })).toHaveValueText('2.800');
  await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('-4.2 dB');
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('90.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('12000.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveValueText('-5.4');

  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'A', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, 'Clean Rhythm, modified')).toBeVisible();
  for (const { name, a } of expectedParameters) {
    expect((await plugin.parameter(name).get()).normalized, `A: ${name}`).toBeCloseTo(a, 6);
  }
  await expect(plugin.getByRole('combobox', { name: 'Boost Type', exact: true })).toHaveValueText('T808');
  await expect(plugin.getByRole('adjustable', { name: 'Boost Level', exact: true })).toHaveValueText('17.3 dB');
  await expect(plugin.getByRole('togglebutton', { name: 'Input Boost', exact: true })).toBeChecked();
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'Low Shelf', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'EQ Frequency', exact: true })).toHaveValueText('800 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'EQ Q', exact: true })).toHaveValueText('1.800');
  await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('6.2 dB');
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('300.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('7000.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveValueText('4.5');
});

test('schema 3 fixture returns fresh state buffers', () => {
  const first = sessionSchema3B();
  const second = sessionSchema3B();
  const expectedComponent = Buffer.from(first.component);
  const expectedController = Buffer.from(first.controller);
  expect(first.component).not.toBe(second.component);
  expect(first.controller).not.toBe(second.controller);
  expect(first.component).toEqual(second.component);
  expect(first.controller).toEqual(second.controller);
  first.component[0] = first.component[0]! ^ 0xff;
  const third = sessionSchema3B();
  expect(second.component).toEqual(expectedComponent);
  expect(third.component).toEqual(expectedComponent);
  expect(third.controller).not.toBe(second.controller);
  expect(second.controller).toEqual(expectedController);
  expect(third.controller).toEqual(expectedController);
});

test('native sessions can be restored repeatedly without mixing setups', async () => {
  const cases = [
    {
      name: 'v0.8.0',
      load: session080B,
      bPreset: 'Open Crunch, modified',
      aPreset: 'Clean Rhythm, modified',
      bLeadDrive: 6.5,
      aTreble: 2.5,
      bBoostOn: 0,
      bBoostType: 0,
      bBoostLevel: 12,
      aBoostOn: 0,
      aBoostType: 0,
      aBoostLevel: 12,
    },
    {
      name: 'schema-2',
      load: sessionSchema2B,
      bPreset: 'Singing Lead, modified',
      aPreset: 'Clean Rhythm, modified',
      bLeadDrive: 8,
      aTreble: 3.5,
      bBoostOn: 0,
      bBoostType: 1,
      bBoostLevel: 0,
      aBoostOn: 1,
      aBoostType: 0.25,
      aBoostLevel: 17.5,
    },
  ] as const;

  const plugin = await launchPlugin();
  for (const fixture of cases) {
    const first = historicalSession(fixture.load);
    const second = historicalSession(fixture.load);
    // Fixture loader returns fresh buffers each time.
    expect(first.component).not.toBe(second.component);
    expect(first.controller).not.toBe(second.controller);

    await plugin.host.recreate();
    await plugin.host.setState(first);
    await plugin.openEditor();

    // Mutate both sides and switch away.
    await plugin.parameter('Lead Drive').set({ plain: 1.5 });
    await plugin.parameter('Input Boost').set(1 - fixture.bBoostOn);
    await plugin.parameter('Boost Level').set({ plain: 22 });
    await plugin.getByRole('radio', { name: 'A', exact: true }).click();
    await plugin.parameter('Treble').set({ plain: 9.5 });
    await plugin.parameter('Input Boost').set(1 - fixture.aBoostOn);
    await plugin.parameter('Boost Level').set({ plain: 5 });

    // Negative control: truncated state is rejected by the host.
    await plugin.host.recreate();
    await expect(plugin.host.setState({
      component: second.component.subarray(0, 24),
      controller: Buffer.alloc(0),
    })).rejects.toThrow();

    // Restore again and confirm original setups and empty history.
    await plugin.host.recreate();
    await plugin.host.setState(second);
    await plugin.openEditor();

    await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
    await expect(presetMenu(plugin, fixture.bPreset)).toBeVisible();
    await expect(plugin.getByRole('button', { name: 'Undo', exact: true })).not.toBeEnabled();
    expect((await plugin.parameter('Lead Drive').get()).plain).toBeCloseTo(fixture.bLeadDrive);
    await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(fixture.bBoostOn);
    await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(fixture.bBoostType);
    expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(fixture.bBoostLevel);

    await plugin.getByRole('radio', { name: 'A', exact: true }).click();
    await expect(presetMenu(plugin, fixture.aPreset)).toBeVisible();
    expect((await plugin.parameter('Treble').get()).plain).toBeCloseTo(fixture.aTreble);
    await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(fixture.aBoostOn);
    await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(fixture.aBoostType);
    expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(fixture.aBoostLevel);
  }
});

async function expectNeutralInputEq(plugin: Vst3Plugin) {
  await expect(plugin.parameter('Input EQ')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('EQ Type')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('EQ Frequency').get()).plain).toBeCloseTo(1000, 1);
  const q = await plugin.parameter('EQ Q').get();
  expect(q.plain).toBeCloseTo(0.707, 3);
  expect(q.display).toBe('0.707');
  expect((await plugin.parameter('EQ Gain').get()).plain).toBeCloseTo(0, 2);
  const lowCut = await plugin.parameter('Low Cut').get();
  expect(lowCut.plain).toBeCloseTo(20, 2);
  expect(lowCut.display).toBe('Off');
  const highCut = await plugin.parameter('High Cut').get();
  expect(highCut.plain).toBeCloseTo(20000, 0);
  expect(highCut.display).toBe('Off');
  expect((await plugin.parameter('Definition').get()).plain).toBeCloseTo(0, 2);
}

test.each([
  ['v0.8.0', session080B, 'Open Crunch, modified', 'Clean Rhythm, modified'],
  ['schema-2', sessionSchema2B, 'Singing Lead, modified', 'Clean Rhythm, modified'],
] as const)('native migration restores both input EQ defaults on both setups (%s)', async (label, load, bPreset, aPreset) => {
  const plugin = await launchPlugin();
  await plugin.host.recreate();
  await plugin.host.setState(historicalSession(load));
  await plugin.openEditor();

  await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, bPreset)).toBeVisible();
  await expectNeutralInputEq(plugin);
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).not.toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'Peaking', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'EQ Q', exact: true })).toHaveValueText('0.707');
  await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('0.0 dB');
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('Off');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('Off');
  await expect(plugin.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveValueText('0.0');

  // Move B away from defaults before switching to A to confirm A comes from migration.
  await plugin.parameter('Input EQ').set(1);
  await plugin.parameter('EQ Type').set(1);
  await plugin.parameter('EQ Frequency').set({ plain: 400 });
  await plugin.parameter('EQ Q').set({ plain: 3 });
  await plugin.parameter('EQ Gain').set({ plain: -6 });
  await plugin.parameter('Low Cut').set({ plain: 250 });
  await plugin.parameter('High Cut').set({ plain: 4000 });
  await plugin.parameter('Definition').set({ plain: 5 });

  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(plugin.getByRole('radio', { name: 'A', exact: true })).toBeChecked();
  await expect(presetMenu(plugin, aPreset), `${label} hidden A preset`).toBeVisible();
  await expectNeutralInputEq(plugin);
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).not.toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'Peaking', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'EQ Q', exact: true })).toHaveValueText('0.707');
  await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('0.0 dB');
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('Off');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('Off');
  await expect(plugin.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveValueText('0.0');
});

const inputMembers = [
  ['inputBoost', 'rightInputBoost', 'Input Boost', 0],
  ['boostType', 'rightBoostType', 'Boost Type', 0],
  ['boostLevel', 'rightBoostLevel', 'Boost Level', 12],
  ['inEq', 'rightInEq', 'Input EQ', 0],
  ['inEqType', 'rightInEqType', 'EQ Type', 0],
  ['inEqFreq', 'rightInEqFreq', 'EQ Frequency', 1000],
  ['inEqQ', 'rightInEqQ', 'EQ Q', 0.707],
  ['inEqGain', 'rightInEqGain', 'EQ Gain', 0],
  ['inLowCut', 'rightInLowCut', 'Low Cut', 20],
  ['inHighCut', 'rightInHighCut', 'High Cut', 20000],
  ['definition', 'rightDefinition', 'Definition', 0],
] as const;
const defaultInput = inputMembers.map(([, , , value]) => value);
const schema3A = [1, 1, 17.3, 1, 1, 800, 1.8, 6.2, 300, 7000, 4.5];
const schema3B = [1, 4, 4.5, 1, 2, 3200, 2.8, -4.2, 90, 12000, -5.4];

async function expectInputs(plugin: Vst3Plugin, left: readonly number[], right: readonly number[]) {
  for (const [i, [, , label]] of inputMembers.entries()) {
    expect((await plugin.parameter(label).get()).plain, label).toBeCloseTo(left[i]!, 3);
    expect((await plugin.parameter(`${label} R`).get()).plain, `${label} R`).toBeCloseTo(right[i]!, 3);
  }
}

test.each([
  ['v0.8.0', session080B, defaultInput, defaultInput],
  ['schema-2', sessionSchema2B, [1, 1, 17.5, ...defaultInput.slice(3)], [0, 4, 0, ...defaultInput.slice(3)]],
  ['schema-3', sessionSchema3B, schema3A, schema3B],
] as const)('native migration copies the original Input settings on both setups (%s)', async (name, load, a, b) => {
  const plugin = await launchPlugin();
  for (let repeat = 0; repeat < 2; repeat++) {
    const saved = historicalSession(load);
    const document = readSnapshot(Buffer.from(saved.component).toString('utf8'));
    expect(document.schema).toBe(name === 'v0.8.0' ? 1 : name === 'schema-2' ? 2 : 3);
    await plugin.host.recreate();
    await plugin.host.setState(saved);
    await expectInputs(plugin, b, b);
    await plugin.openEditor();
    await expect(plugin.getByRole('radio', { name: 'B', exact: true })).toBeChecked();
    for (const [, , label] of inputMembers) await plugin.parameter(`${label} R`).set(1);
    await plugin.getByRole('radio', { name: 'A', exact: true }).click();
    await expectInputs(plugin, a, a);
    for (const [, , label] of inputMembers) await plugin.parameter(`${label} R`).set(0);
    await plugin.getByRole('radio', { name: 'B', exact: true }).click();
    for (const [, , label] of inputMembers) expect((await plugin.parameter(`${label} R`).get()).normalized).toBe(1);
  }
});

test('unstamped legacy state uses the cumulative migration', async () => {
  const original = readSnapshot(Buffer.from(session080B().component).toString('utf8'));
  const { schema: _schema, ...unstamped } = original;
  expect(unstamped).not.toHaveProperty('schema');
  if (!record(unstamped.state.compareOther)) throw new Error('Historical session must contain hidden A');
  for (const [left, right] of inputMembers) {
    expect(unstamped.parameters).not.toHaveProperty(left);
    expect(unstamped.parameters).not.toHaveProperty(right);
    expect(unstamped.state.compareOther).not.toHaveProperty(left);
    expect(unstamped.state.compareOther).not.toHaveProperty(right);
  }
  const plugin = await launchPlugin();
  await plugin.host.recreate();
  await plugin.host.setState({ component: Buffer.from(JSON.stringify(unstamped)), controller: Buffer.alloc(0) });
  await expectInputs(plugin, defaultInput, defaultInput);
  expect((await plugin.parameter('Lead Drive').get()).plain).toBeCloseTo(6.5);
  await plugin.openEditor();
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expectInputs(plugin, defaultInput, defaultInput);
  expect((await plugin.parameter('Treble').get()).plain).toBeCloseTo(2.5);
});

test('saved independent Input settings restore without an editor', async () => {
  const plugin = await launchPlugin();
  await plugin.host.recreate();
  await plugin.host.setState(historicalSession(sessionSchema3B));
  await plugin.openEditor();
  const bLeft = [...schema3B]; bLeft[0] = 0; bLeft[2] = 6.5;
  const aLeft = [...schema3A]; aLeft[3] = 0;
  const aRight = [...schema3B]; aRight[0] = 0;
  const bRight = [...schema3A]; bRight[3] = 0; bRight[2] = 21;
  for (const [i, [, , label]] of inputMembers.entries()) {
    await plugin.parameter(label).set({ plain: bLeft[i]! });
    await plugin.parameter(`${label} R`).set({ plain: bRight[i]! });
  }
  await plugin.parameter('Gate').set({ plain: -32 });
  await plugin.parameter('Double').set(1);
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  for (const [i, [, , label]] of inputMembers.entries()) {
    await plugin.parameter(label).set({ plain: aLeft[i]! });
    await plugin.parameter(`${label} R`).set({ plain: aRight[i]! });
  }
  const saved = await plugin.host.getState();
  expect(readSnapshot(Buffer.from(saved.component).toString('utf8')).schema).toBe(4);
  await plugin.host.recreate();
  await plugin.host.setState(saved);
  await expectInputs(plugin, aLeft, aRight);
  expect((await plugin.parameter('Gate').get()).plain).toBeCloseTo(-32);
  expect((await plugin.parameter('Double').get()).plain).toBe(1);
  await plugin.openEditor();
  await plugin.getByRole('radio', { name: 'B', exact: true }).click();
  await expectInputs(plugin, bLeft, bRight);
  await plugin.getByRole('button', { name: 'Copy B to A', exact: true }).click();
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await plugin.getByRole('radio', { name: 'A', exact: true }).click();
  await expectInputs(plugin, aLeft, aRight);
  await plugin.getByRole('button', { name: 'Copy A to B', exact: true }).click();
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await plugin.getByRole('button', { name: 'Reset', exact: true }).click();
  await expectInputs(plugin, defaultInput, defaultInput);
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await expectInputs(plugin, aLeft, aRight);
  await plugin.getByRole('radio', { name: 'B', exact: true }).click();
  await expectInputs(plugin, bLeft, bRight);
  const restored = await plugin.host.getState();
  await plugin.host.recreate();
  await plugin.host.setState(restored);
  await expectInputs(plugin, bLeft, bRight);
}, 120_000);

// Real host readback from baseline 309d9f5, before the eleven Right lanes.
const releasedHostParameters = [
  ['Input', 100358090, 0, 0.5],
  ['Volume', 1336600346, 0, 0.55],
  ['Treble', 1281885780, 0, 0.8],
  ['Bass', 3016415, 0, 0.2],
  ['Middle', 108104, 0, 0.4],
  ['Lead Drive', 1116357518, 0, 0.5],
  ['Lead Master', 489603294, 0, 0.35],
  ['Master', 1066216034, 0, 0.4],
  ['Lead', 3317596, 1, 1],
  ['Rhythm Bright', 1079383856, 1, 0],
  ['Lead Bright', 190072182, 1, 0],
  ['Lead Fat', 50325021, 1, 0],
  ['EQ', 3244, 2, 0],
  ['EQ 80', 3119268, 0, 0.975],
  ['EQ 240', 96691714, 0, 0.475],
  ['EQ 750', 96696550, 0, 0.1],
  ['EQ 2200', 849957612, 0, 0.225],
  ['EQ 6600', 850080620, 0, 0.85],
  ['Output', 1141971201, 0, 0.75],
  ['Double', 821525457, 1, 0],
  ['Spread', 1251799411, 0, 0.17647058823529413],
  ['Bypass', 773352680, 1, 0],
  ['Cab', 98244, 1, 1],
  ['Oversampling', 1420097723, 2, 0.5],
  ['Gate', 3165387, 0, 0.7142857142857143],
  ['Input Boost', 1359751673, 1, 0],
  ['Boost Type', 124820861, 4, 0],
  ['Boost Level', 1713984929, 0, 0.5],
  ['Input EQ', 3236017, 1, 0],
  ['EQ Type', 1382523787, 2, 0],
  ['EQ Frequency', 1382099657, 0, 0.5663233347786729],
  ['EQ Q', 100316608, 0, 0.5302045047873563],
  ['EQ Gain', 1382113232, 0, 0.5],
  ['Low Cut', 1582071763, 0, 0],
  ['High Cut', 211556443, 0, 1],
  ['Definition', 1133065555, 0, 0.5],
] as const;

test('host preserves existing lanes and exposes eleven new automatable Inputs', async () => {
  const host = await launchHost();
  const actual = (await host.getParameters()).filter(parameter => !parameter.flags.hidden);
  expect(actual).toHaveLength(47);
  expect(new Set(actual.map(parameter => parameter.id)).size).toBe(47);
  expect(actual.map(parameter => parameter.title).sort()).toEqual([
    ...releasedHostParameters.map(([label]) => label),
    ...inputMembers.map(([, , label]) => `${label} R`),
  ].sort());
  for (const [title, id, stepCount, defaultNormalized] of releasedHostParameters) {
    const parameter = actual.find(parameter => parameter.title === title)!;
    expect(parameter.id, title).toBe(id);
    expect(parameter.stepCount, title).toBe(stepCount);
    expect(parameter.defaultNormalized, title).toBeCloseTo(defaultNormalized, 6);
    expect(parameter.flags.canAutomate, title).toBe(true);
  }
  for (const [, , label] of inputMembers) {
    const left = actual.find(parameter => parameter.title === label)!;
    const right = actual.find(parameter => parameter.title === `${label} R`)!;
    expect(right.id).not.toBe(left.id);
    expect(right.flags).toEqual(left.flags);
    expect(right.flags.canAutomate).toBe(true);
    expect(right.stepCount).toBe(left.stepCount);
    expect(right.defaultNormalized).toBe(left.defaultNormalized);
    expect(right.units).toBe(left.units);
    for (const value of [0, 0.5, 1]) {
      const l = await host.parameter(label).set(value);
      const r = await host.parameter(`${label} R`).set(value);
      expect(r.normalized).toBe(l.normalized);
      expect(r.plain).toBe(l.plain);
      expect(r.display).toBe(l.display);
    }
    await host.parameter(label).set(0);
    await host.parameter(`${label} R`).set(1);
    expect((await host.parameter(label).get()).normalized).toBe(0);
    expect((await host.parameter(`${label} R`).get()).normalized).toBe(1);
  }
});

function historicalSession(load: typeof session080B) {
  const saved = load();
  const document = readSnapshot(Buffer.from(saved.component).toString('utf8'));
  expect(document.schema).toBeLessThan(4);
  const other = document.state.compareOther;
  if (!record(other)) throw new Error('Historical session must contain hidden A');
  for (const [, right] of inputMembers) {
    expect(document.parameters).not.toHaveProperty(right);
    expect(other).not.toHaveProperty(right);
  }
  return saved;
}
