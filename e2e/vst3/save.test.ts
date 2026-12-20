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

const rightInput = {
  rightInputBoost: false, rightBoostType: 'trebleBoost', rightBoostLevel: 4.5,
  rightInEq: true, rightInEqType: 'highShelf', rightInEqFreq: 3200,
  rightInEqQ: Math.fround(2.8), rightInEqGain: Math.fround(-4.2),
  rightInLowCut: 90, rightInHighCut: 12000, rightDefinition: Math.fround(-5.4),
} as const;
const rightLabels = [
  'Input Boost R', 'Boost Type R', 'Boost Level R', 'Input EQ R', 'EQ Type R',
  'EQ Frequency R', 'EQ Q R', 'EQ Gain R', 'Low Cut R', 'High Cut R', 'Definition R',
];

const liveInputs = [
  ['Input Boost', 0, 0], ['Boost Type', 3, 4], ['Boost Level', 8.5, 22],
  ['Input EQ', 1, 1], ['EQ Type', 1, 1], ['EQ Frequency', 650, 1500],
  ['EQ Q', 1.3, 3.5], ['EQ Gain', 8.7, -8.2], ['Low Cut', 200, 400],
  ['High Cut', 9000, 4000], ['Definition', 2.5, -8],
] as const;

async function setLiveInputs(plugin: Vst3Plugin) {
  for (const [label, left, right] of liveInputs) {
    await plugin.parameter(label).set({ plain: left });
    await plugin.parameter(`${label} R`).set({ plain: right });
    expect((await plugin.parameter(label).get()).plain, label).toBeCloseTo(left, 4);
    expect((await plugin.parameter(`${label} R`).get()).plain, `${label} R`).toBeCloseTo(right, 4);
  }
}

async function expectSavedInputs(plugin: Vst3Plugin, expected: readonly (readonly [string, number])[]) {
  for (const [label, value] of expected) {
    expect((await plugin.parameter(label).get()).plain, label).toBeCloseTo(value, 4);
    expect((await plugin.parameter(`${label} R`).get()).plain, `${label} R`).toBeCloseTo(value, 4);
  }
}

test('old and current user presets recall independent Inputs', async () => {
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
  for (const [i, value] of [0, 4, 4.5, 1, 2, 3200, 2.8, -4.2, 90, 12000, -5.4].entries()) {
    await plugin.parameter(rightLabels[i]!).set({ plain: value });
  }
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
    ...rightInput,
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
  for (const [i, value] of [1, 2, 21, 0, 1, 500, 1.2, 7.4, 200, 7000, 3.2].entries()) {
    await plugin.parameter(rightLabels[i]!).set({ plain: value });
  }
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

  const currentRight = [];
  for (const label of rightLabels) currentRight.push((await plugin.parameter(label).get()).normalized);
  expect(read().parameters).toMatchObject({
    rightInputBoost: true, rightBoostType: 'superOd', rightBoostLevel: 21,
    rightInEq: false, rightInEqType: 'lowShelf', rightInEqFreq: 500,
    rightInEqQ: Math.fround(1.2), rightInEqGain: Math.fround(7.4),
    rightInLowCut: 200, rightInHighCut: 7000, rightDefinition: Math.fround(3.2),
  });

  // Escape leaves everything as it is.
  await openDialog(plugin);
  await plugin.keyboard.type('Never saved');
  await plugin.keyboard.press('Escape');
  await expect(dialog(plugin)).toBeHidden();
  await expect(presetMenu(plugin, name)).toBeVisible();

  // Historical presets have no Right members; schema 2 also predates Input EQ.
  const olderName = `${name} old`;
  cleanUp(folder, olderName);
  const olderDoc = JSON.parse(readFileSync(join(folder, `${name}${EXTENSION}`), 'utf8')) as {
    schema?: number; name: string; parameters: Record<string, unknown>;
  };
  for (const key of ['inEq', 'inEqType', 'inEqFreq', 'inEqQ', 'inEqGain', 'inLowCut', 'inHighCut', 'definition']) {
    delete olderDoc.parameters[key];
  }
  for (const key of Object.keys(rightInput)) delete olderDoc.parameters[key];
  for (const key of Object.keys(rightInput)) expect(olderDoc.parameters).not.toHaveProperty(key);
  olderDoc.schema = 2;
  olderDoc.name = olderName;
  expect(olderDoc.schema).toBe(2);
  for (const key of ['inEq', 'inEqType', 'inEqFreq', 'inEqQ', 'inEqGain', 'inLowCut', 'inHighCut', 'definition']) {
    expect(olderDoc.parameters).not.toHaveProperty(key);
  }
  writeFileSync(join(folder, `${olderName}${EXTENSION}`), JSON.stringify(olderDoc));
  const schema3Name = `${name} schema3`;
  cleanUp(folder, schema3Name);
  const schema3Doc = { ...read(), schema: 3, name: schema3Name };
  for (const key of Object.keys(rightInput)) delete schema3Doc.parameters[key];
  expect(schema3Doc.schema).toBe(3);
  for (const key of Object.keys(rightInput)) expect(schema3Doc.parameters).not.toHaveProperty(key);
  expect(schema3Doc.parameters).toMatchObject({
    inputBoost: true, boostType: 't808', boostLevel: Math.fround(15.2),
    inEq: false, inEqType: 'highShelf', inEqFreq: 3400,
    inEqQ: Math.fround(2.8), inEqGain: -4.5, inLowCut: 110,
    inHighCut: 8500, definition: Math.fround(-5.1),
  });
  writeFileSync(join(folder, `${schema3Name}${EXTENSION}`), JSON.stringify(schema3Doc));
  const savedBoost = [
    ['Input Boost', Number(olderDoc.parameters.inputBoost)],
    ['Boost Type', 1], // The saved T808 option, pinned in the schema-3 fixture assertion above.
    ['Boost Level', Number(olderDoc.parameters.boostLevel)],
  ] as const;
  const schema3Input = [
    ['Input Boost', Number(schema3Doc.parameters.inputBoost)], ['Boost Type', 1],
    ['Boost Level', Number(schema3Doc.parameters.boostLevel)],
    ['Input EQ', Number(schema3Doc.parameters.inEq)], ['EQ Type', 2],
    ['EQ Frequency', Number(schema3Doc.parameters.inEqFreq)], ['EQ Q', Number(schema3Doc.parameters.inEqQ)],
    ['EQ Gain', Number(schema3Doc.parameters.inEqGain)], ['Low Cut', Number(schema3Doc.parameters.inLowCut)],
    ['High Cut', Number(schema3Doc.parameters.inHighCut)], ['Definition', Number(schema3Doc.parameters.definition)],
  ] as const;
  const schema2Input = [
    ...savedBoost, ['Input EQ', 0], ['EQ Type', 0], ['EQ Frequency', 1000],
    ['EQ Q', 0.707], ['EQ Gain', 0], ['Low Cut', 20], ['High Cut', 20000], ['Definition', 0],
  ] as const;

  // The menu lists both, under User, and so does a new instance.
  await presetMenu(plugin, name).click();
  await expect(plugin.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await plugin.keyboard.press('Escape');
  await plugin.host.recreate();
  await plugin.openEditor();
  await presetMenu(plugin, 'Default').click();
  await plugin.getByRole('menuitem', { name, exact: true }).click();
  await expect(presetMenu(plugin, name)).toBeVisible();
  for (const [i, label] of rightLabels.entries()) {
    expect((await plugin.parameter(label).get()).normalized, label).toBeCloseTo(currentRight[i]!, 6);
  }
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

  await setLiveInputs(plugin);
  await expect(presetMenu(plugin, `${name}, modified`)).toBeVisible();
  await presetMenu(plugin, `${name}, modified`).click();
  await plugin.getByRole('menuitem', { name: schema3Name, exact: true }).click();
  await expect(presetMenu(plugin, schema3Name)).toBeVisible();
  await expectSavedInputs(plugin, schema3Input);
  expect((await plugin.parameter('Boost Level R').get()).plain).toBeCloseTo(15.2);
  expect((await plugin.parameter('EQ Frequency R').get()).plain).toBeCloseTo(3400, 0);
  await expect(plugin.parameter('Input EQ R')).toHaveNormalizedValue(0);

  // Loading the earlier user preset resets the omitted eight EQ parameters to neutral defaults.
  await setLiveInputs(plugin);
  await expect(presetMenu(plugin, `${schema3Name}, modified`)).toBeVisible();
  await presetMenu(plugin, `${schema3Name}, modified`).click();
  await plugin.getByRole('menuitem', { name: olderName, exact: true }).click();
  await expect(presetMenu(plugin, olderName)).toBeVisible();
  await expectSavedInputs(plugin, schema2Input);
  expect((await plugin.parameter('Boost Level R').get()).plain).toBeCloseTo(15.2);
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
