import { launchPlugin, type Vst3Plugin } from '@soundor/vitest-e2e';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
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
  });
  for (const id of ['input', 'gate', 'output', 'cab', 'double', 'spread', 'oversampling', 'bypass']) {
    expect(saved.parameters).not.toHaveProperty(id);
  }

  // The same name, in other letters' case: the preset is replaced in place.
  await plugin.getByRole('togglebutton', { name: 'Lead Fat', exact: true }).click();
  await plugin.parameter('Boost Type').set(0.25); // T808
  await plugin.parameter('Boost Level').set({ plain: 15.2 });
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
    },
  });

  // Escape leaves everything as it is.
  await openDialog(plugin);
  await plugin.keyboard.type('Never saved');
  await plugin.keyboard.press('Escape');
  await expect(dialog(plugin)).toBeHidden();
  await expect(presetMenu(plugin, name)).toBeVisible();

  // The menu lists it, under User, and so does a new instance.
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
});
