import { launchPlugin, type Vst3Plugin } from '@soundor/vitest-e2e';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

// Saving a user preset in the Debug build's editor: the file it writes, the
// menu, and a new instance that reads it back.
//
// The VST3 runtime keeps user presets in Documents/<vendor>/<plugin>/Presets.
// On macOS and Linux it takes Documents from XDG_DOCUMENTS_DIR, so the host
// gets a folder of its own. Windows asks the system for the user's real
// Documents folder: there the test saves one preset under a throwaway name
// and removes exactly that file, and the folders it made, when it ends.
const EXTENSION = '.preset.json';

function presetFolder() {
  if (process.platform === 'win32') {
    const documents = execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('MyDocuments')"],
      { encoding: 'utf8' }).trim();
    return { folder: join(documents, 'Centish', 'Centish', 'Presets'), env: {} };
  }
  const documents = mkdtempSync(join(tmpdir(), 'centish-documents-'));
  onTestFinished(() => rmSync(documents, { recursive: true, force: true }));
  return { folder: join(documents, 'Centish', 'Centish', 'Presets'), env: { XDG_DOCUMENTS_DIR: documents } };
}

/** The files of the preset folder that `name` (and a numbered copy of it) would have. */
const ours = (folder: string, name: string) => (existsSync(folder) ? readdirSync(folder) : [])
  .filter(file => file === `${name}${EXTENSION}` || new RegExp(`^${name} \\d+\\${EXTENSION}$`).test(file));

/** Removes the files under `name` when the test ends, passed or failed, and the folders it made. */
function cleanUp(folder: string, name: string) {
  const made = [folder, dirname(folder), dirname(dirname(folder))].filter(path => !existsSync(path));
  onTestFinished(() => {
    for (const file of ours(folder, name)) rmSync(join(folder, file));
    for (const path of made) {
      try {
        rmdirSync(path); // only when empty
      } catch {
        // Something else is in it now: it stays.
      }
    }
  });
}

const presetMenu = (plugin: Vst3Plugin, name: string) =>
  plugin.getByRole('button', { name: `Preset menu: ${name}`, exact: true });
const dialog = (plugin: Vst3Plugin) => plugin.getByRole('dialog', { name: 'Save preset', exact: true });
const nameField = (plugin: Vst3Plugin) => plugin.getByRole('textinput', { name: 'Name', exact: true });

async function openDialog(plugin: Vst3Plugin) {
  await plugin.getByRole('button', { name: 'Save preset', exact: true }).click();
  await expect(dialog(plugin)).toBeVisible();
  await expect(nameField(plugin)).toHaveFocus();
}

test('Save writes a user preset the menu lists, the same name replaces it, and a new instance reads it', async () => {
  const { folder, env } = presetFolder();
  const name = `zz centish test ${randomBytes(4).toString('hex')}`;
  expect(ours(folder, name)).toEqual([]);
  cleanUp(folder, name);
  const read = () => JSON.parse(readFileSync(join(folder, `${name}${EXTENSION}`), 'utf8')) as {
    name: string; parameters: Record<string, unknown>;
  };

  const plugin = await launchPlugin({ env });
  await plugin.getByRole('button', { name: 'Next preset', exact: true }).click();
  await plugin.getByRole('togglebutton', { name: 'Lead Fat', exact: true }).click();
  await plugin.parameter('Input Boost').set(1);
  await plugin.parameter('Boost Type').set(0.75); // AC Boost
  await plugin.parameter('Boost Level').set({ plain: 18.4 });
  await plugin.parameter('Input EQ').set(1);
  await plugin.parameter('EQ Type').set(0.5); // Low Shelf
  await plugin.parameter('EQ Frequency').set({ plain: 750 });
  await plugin.parameter('EQ Q').set({ plain: 1.6 });
  await plugin.parameter('EQ Gain').set({ plain: 5.2 });
  await plugin.parameter('Low Cut').set({ plain: 240 });
  await plugin.parameter('High Cut').set({ plain: 6200 });
  await plugin.parameter('Definition').set({ plain: 3.4 });
  await plugin.parameter('Input').set({ plain: 3 });
  await plugin.parameter('Gate').set({ plain: -25 });

  // Prefilled with the preset showing, selected: typing replaces it.
  await openDialog(plugin);
  await expect(nameField(plugin)).toHaveText('Clean Rhythm');
  await plugin.keyboard.type(name);
  await expect(nameField(plugin)).toHaveText(name);
  await expect(plugin.getByText('Saves a new preset under User.', { exact: true })).toBeVisible();
  // Ctrl+Z in the field is the field's, not the editor's.
  await plugin.keyboard.press('Control+z');
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(1);
  await plugin.keyboard.press('Escape');
  await expect(dialog(plugin)).toBeHidden();
  expect(ours(folder, name)).toEqual([]);

  await openDialog(plugin);
  await plugin.keyboard.type(name);
  await plugin.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(dialog(plugin)).toBeHidden();
  await expect(presetMenu(plugin, name)).toBeVisible();
  await expect(plugin.getByRole('button', { name: 'Save preset', exact: true })).toHaveFocus();
  expect(ours(folder, name)).toEqual([`${name}${EXTENSION}`]);
  const saved = read();
  expect(saved.name).toBe(name);
  expect(saved.parameters).toMatchObject({
    leadFat: true,
    inputBoost: true,
    boostType: 'acBoost',
    boostLevel: Math.fround(18.4),
    inEq: true,
    inEqType: 'lowShelf',
    inEqFreq: 750,
    inEqQ: Math.fround(1.6),
    inEqGain: Math.fround(5.2),
    inLowCut: 240,
    inHighCut: 6200,
    definition: Math.fround(3.4),
  });
  for (const id of ['input', 'gate', 'output', 'cab', 'double', 'spread', 'oversampling', 'bypass']) {
    expect(saved.parameters).not.toHaveProperty(id);
  }

  // The same name, in other letters' case: the preset is replaced in place
  // with disabled EQ carrying non-neutral stored settings.
  await plugin.getByRole('togglebutton', { name: 'Lead Fat', exact: true }).click();
  await plugin.parameter('Boost Type').set(0.25); // T808
  await plugin.parameter('Boost Level').set({ plain: 15.2 });
  await plugin.parameter('Input EQ').set(0);
  await plugin.parameter('EQ Type').set(1); // High Shelf
  await plugin.parameter('EQ Frequency').set({ plain: 3400 });
  await plugin.parameter('EQ Q').set({ plain: 2.8 });
  await plugin.parameter('EQ Gain').set({ plain: -4.5 });
  await plugin.parameter('Low Cut').set({ plain: 110 });
  await plugin.parameter('High Cut').set({ plain: 8500 });
  await plugin.parameter('Definition').set({ plain: -5.1 });
  await expect(presetMenu(plugin, `${name}, modified`)).toBeVisible();
  await openDialog(plugin);
  await expect(nameField(plugin)).toHaveText(name);
  await plugin.keyboard.type(` ${name.toUpperCase()} `);
  await expect(plugin.getByText(`Replaces your preset “${name}”.`, { exact: true })).toBeVisible();
  await plugin.keyboard.press('Enter');
  await expect(dialog(plugin)).toBeHidden();
  await expect(presetMenu(plugin, name)).toBeVisible();
  expect(ours(folder, name)).toEqual([`${name}${EXTENSION}`]);
  expect(read()).toMatchObject({
    name,
    parameters: {
      leadFat: false,
      inputBoost: true,
      boostType: 't808',
      boostLevel: Math.fround(15.2),
      inEq: false,
      inEqType: 'highShelf',
      inEqFreq: 3400,
      inEqQ: Math.fround(2.8),
      inEqGain: Math.fround(-4.5),
      inLowCut: 110,
      inHighCut: 8500,
      definition: Math.fround(-5.1),
    },
  });

  // Escape leaves everything as it is.
  await openDialog(plugin);
  await plugin.keyboard.type('Never saved');
  await plugin.keyboard.press('Escape');
  await expect(dialog(plugin)).toBeHidden();
  await expect(presetMenu(plugin, name)).toBeVisible();

  // Also seed an earlier user preset file omitting the eight EQ keys to verify defaults on load.
  const olderName = `${name} old`;
  cleanUp(folder, olderName);
  const olderDoc = JSON.parse(readFileSync(join(folder, `${name}${EXTENSION}`), 'utf8')) as {
    schema?: number; name: string; parameters: Record<string, unknown>;
  };
  for (const key of ['inEq', 'inEqType', 'inEqFreq', 'inEqQ', 'inEqGain', 'inLowCut', 'inHighCut', 'definition']) {
    delete olderDoc.parameters[key];
  }
  olderDoc.schema = 2;
  olderDoc.name = olderName;
  writeFileSync(join(folder, `${olderName}${EXTENSION}`), JSON.stringify(olderDoc));

  // The menu lists both, under User, and so does a new instance.
  await presetMenu(plugin, name).click();
  await expect(plugin.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await plugin.keyboard.press('Escape');
  await plugin.host.recreate();
  await plugin.openEditor();
  await presetMenu(plugin, 'Default').click();
  await plugin.getByRole('menuitem', { name, exact: true }).click();
  await expect(presetMenu(plugin, name)).toBeVisible();
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0.25);
  expect((await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(15.2);
  await expect(plugin.parameter('Input EQ')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('EQ Type')).toHaveNormalizedValue(1);
  expect((await plugin.parameter('EQ Frequency').get()).plain).toBeCloseTo(3400, 0);
  expect((await plugin.parameter('EQ Q').get()).plain).toBeCloseTo(2.8, 2);
  expect((await plugin.parameter('EQ Gain').get()).plain).toBeCloseTo(-4.5, 1);
  expect((await plugin.parameter('Low Cut').get()).plain).toBeCloseTo(110, 0);
  expect((await plugin.parameter('High Cut').get()).plain).toBeCloseTo(8500, 0);
  expect((await plugin.parameter('Definition').get()).plain).toBeCloseTo(-5.1, 1);
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).not.toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'High Shelf', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'EQ Q', exact: true })).toHaveValueText('2.800');
  await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('-4.5 dB');
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('110.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('8500.0 Hz');
  await expect(plugin.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveValueText('-5.1');

  // Loading the earlier user preset resets the omitted eight EQ parameters to neutral defaults.
  await presetMenu(plugin, name).click();
  await plugin.getByRole('menuitem', { name: olderName, exact: true }).click();
  await expect(presetMenu(plugin, olderName)).toBeVisible();
  await expect(plugin.parameter('Input EQ')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('EQ Type')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('EQ Frequency').get()).plain).toBeCloseTo(1000, 1);
  expect((await plugin.parameter('EQ Q').get()).plain).toBeCloseTo(0.707, 3);
  expect((await plugin.parameter('EQ Gain').get()).plain).toBeCloseTo(0, 2);
  expect((await plugin.parameter('Low Cut').get()).plain).toBeCloseTo(20, 2);
  expect((await plugin.parameter('High Cut').get()).plain).toBeCloseTo(20000, 0);
  expect((await plugin.parameter('Definition').get()).plain).toBeCloseTo(0, 2);
  await expect(plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true })).not.toBeChecked();
  await expect(plugin.getByRole('radio', { name: 'Peaking', exact: true })).toBeChecked();
  await expect(plugin.getByRole('adjustable', { name: 'Low Cut', exact: true })).toHaveValueText('Off');
  await expect(plugin.getByRole('adjustable', { name: 'High Cut', exact: true })).toHaveValueText('Off');
});
