import { render, screen, testParameters, testPresets, testState, userEvent, within } from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import { parameters, type ParameterInfo } from 'soundor:parameters';
import { presets, type Preset } from 'soundor:presets';
import { state } from 'soundor:state';
import { expect, test } from 'vitest';

import { App } from '../app';
import { frontPanel, switchCompare } from '../compare';
import { loadPreset } from '../toolbar';

const setupIds = ['input', 'gate', 'output', 'cab', 'double', 'spread', 'oversampling', 'bypass'];
const panel = Object.values(parameters).filter(parameter => parameter.info.id in frontPanel);

/** A valid value that is not the parameter's default. */
function elsewhere(info: ParameterInfo): number | boolean | string {
  if (info.type === 'boolean') return !info.default;
  if (info.type === 'choice') return info.options.find(option => option.value !== info.default)!.value;
  return info.default === info.max ? info.min : info.max;
}

/** The front panel's values, by id, as a preset file holds them. */
const panelValues = () => Object.fromEntries(panel.map(parameter => [parameter.info.id, parameter.get()]));

const factory = (id: string) => presets.list().find(entry => entry.ref.source === 'factory' && entry.ref.id === id)!;
const userPresets = () => presets.list().filter(entry => entry.ref.source === 'user');
/** The saved file of the user preset `id`, parsed. */
const file = (id: string) => JSON.parse(testPresets.files()[id]!) as { name: string; parameters: Record<string, unknown> };

/** Gives the plugin a user preset file named `name`, with a factory preset's values. */
async function seedUserPreset(name: string, from: string): Promise<Preset> {
  const { text } = presets.export(factory(from).ref);
  await testPresets.write(name.replace(/[<>:"/\\|?*]/g, '-'), JSON.stringify({ ...JSON.parse(text), name }));
  return userPresets().find(entry => entry.name === name)!;
}

const button = (name: string) => screen.getByRole('button', { name });
const dialog = () => screen.getByRole('dialog', { name: 'Save preset' });
const queryDialog = () => screen.queryByRole('dialog', { name: 'Save preset' });
const field = () => within(dialog()).getByLabelText('Name');
const disabled = (name: string) => Boolean(within(dialog()).getByRole('button', { name }).accessibility.state?.disabled);

async function openDialog() {
  await render(<App />);
  const user = userEvent.setup();
  await user.click(button('Save preset'));
  expect(dialog()).toBeDefined();
  return user;
}

/** Types `name` over the field's text and presses Save. */
async function saveAs(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.clear(field());
  await user.type(field(), name);
  await user.click(within(dialog()).getByRole('button', { name: 'Save' }));
}

test('the save button opens the dialog with the name the header shows, its text selected', async () => {
  const user = await openDialog();
  const name = presets.list()[0]!.name;
  expect(field().value).toBe(name);
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, name.length]);
  expect(field()).toHaveFocus();
  expect(within(dialog()).getByRole('button', { name: 'Cancel' })).toBeDefined();
  expect(within(dialog()).getByText('Saves a new preset under User.')).toBeDefined();
  await user.keyboard('{Escape}');

  // On a user preset: its name, and Save says it replaces it.
  const mine = await seedUserPreset('My Lead', 'lead');
  loadPreset(mine);
  await user.click(button('Save preset'));
  expect(field().value).toBe('My Lead');
  expect(within(dialog()).getByText('Replaces your preset “My Lead”.')).toBeDefined();
  await user.keyboard('{Escape}');

  // With no preset selected the field is empty, and Save waits for a name.
  testState.restore({ version: 1, parameters: { treble: 0.1 }, state: {} });
  expect(presets.getSnapshot().selected).toBeNull();
  await user.click(button('Save preset'));
  expect(field().value).toBe('');
  expect(disabled('Save')).toBe(true);
});

test('a new name saves the front panel as a user preset, selects it, and the menu lists it under User', async () => {
  const user = await openDialog();
  await user.keyboard('{Escape}');
  for (const parameter of [...panel, ...Object.values(parameters).filter(p => setupIds.includes(p.info.id))]) {
    parameter.set(elsewhere(parameter.info) as never);
  }
  const values = panelValues();
  await user.click(button('Save preset'));
  await saveAs(user, '  Brown Sound ');

  expect(queryDialog()).toBeNull();
  expect(Object.keys(testPresets.files())).toEqual(['Brown Sound']);
  const saved = file('Brown Sound');
  expect(saved.name).toBe('Brown Sound');
  // The front panel and nothing else: the setup around the amp stays out.
  expect(saved.parameters).toEqual(values);
  for (const id of setupIds) expect(saved.parameters).not.toHaveProperty(id);
  expect(presets.getSnapshot()).toMatchObject({ selected: { source: 'user', id: 'Brown Sound' }, modified: false });
  expect(button('Preset menu: Brown Sound')).toBeDefined();

  await user.click(button('Preset menu: Brown Sound'));
  const menu = screen.getByRole('menu', { name: 'Presets' });
  expect(within(menu).getByRole('header', { name: 'USER' })).toBeDefined();
  expect(within(menu).getByRole('menuitem', { name: 'Brown Sound' }).accessibility.state?.checked).toBe(true);
});

test('the name of a user preset replaces that preset in place, whatever the case, spaces or refused characters', async () => {
  const mine = await seedUserPreset('My Lead', 'lead');
  const slash = await seedUserPreset('Fat/Lead', 'crunch');
  expect(slash.ref.id).toBe('Fat-Lead');
  const user = await openDialog();
  await user.keyboard('{Escape}');

  for (const [preset, typed] of [[mine, 'My Lead'], [mine, '  my LEAD '], [slash, 'fat:lead']] as const) {
    loadPreset(preset);
    parameters.treble.set(parameters.treble.get() === 1 ? 2 : 1);
    parameters.leadFat.set(!parameters.leadFat.get());
    const values = panelValues();
    await user.click(button('Save preset'));
    await user.clear(field());
    await user.type(field(), typed);
    expect(within(dialog()).getByText(`Replaces your preset “${preset.name}”.`)).toBeDefined();
    await user.click(within(dialog()).getByRole('button', { name: 'Save' }));

    expect(queryDialog()).toBeNull();
    // The same single file, its name as it was, with the new values: no numbered copy.
    expect(Object.keys(testPresets.files()).sort()).toEqual(['Fat-Lead', 'My Lead']);
    expect(file(preset.ref.id)).toMatchObject({ name: preset.name, parameters: values });
    expect(userPresets().map(entry => entry.name)).toEqual(['Fat/Lead', 'My Lead']);
    expect(presets.getSnapshot()).toMatchObject({ selected: preset.ref, name: preset.name, modified: false });
  }
});

test('a factory preset’s name makes a user preset of that name, and the factory one stays as it was', async () => {
  const crunch = factory('crunch');
  const before = presets.export(crunch.ref).text;
  loadPreset(crunch);
  const user = await openDialog();
  expect(field().value).toBe(crunch.name);
  expect(within(dialog()).getByText('Saves a new preset under User.')).toBeDefined();
  await user.keyboard('{Escape}');
  parameters.mid.set(parameters.mid.get() === 9 ? 8 : 9);
  await user.click(button('Save preset'));
  await user.click(within(dialog()).getByRole('button', { name: 'Save' }));

  const id = crunch.name;
  expect(Object.keys(testPresets.files())).toEqual([id]);
  expect(file(id).parameters).toEqual(panelValues());
  expect(presets.export(crunch.ref).text).toBe(before);
  expect(presets.list().filter(entry => entry.name === crunch.name).map(entry => entry.ref.source))
    .toEqual(['factory', 'user']);
  expect(presets.getSnapshot()).toMatchObject({ selected: { source: 'user', id }, modified: false });
});

test('an empty name cannot be saved, by the button or Enter', async () => {
  const user = await openDialog();
  for (const text of ['', '   ']) {
    await user.clear(field());
    if (text) await user.type(field(), text);
    expect(disabled('Save')).toBe(true);
    await user.keyboard('{Enter}');
    expect(dialog()).toBeDefined();
  }
  expect(testPresets.files()).toEqual({});
  await user.type(field(), 'x');
  expect(disabled('Save')).toBe(false);
});

test('Cancel, Escape and a press beside the dialog close it and change nothing', async () => {
  const user = await openDialog();
  const selection = presets.getSnapshot();
  const cancels = [
    () => user.click(within(dialog()).getByRole('button', { name: 'Cancel' })),
    () => user.keyboard('{Escape}'),
    // The backdrop: the dialog's first child, under the card.
    () => user.click(dialog().children[0] as never),
  ];
  for (const [index, cancel] of cancels.entries()) {
    if (index > 0) await user.click(button('Save preset'));
    await user.type(field(), 'Nope');
    await cancel();
    expect(queryDialog()).toBeNull();
    expect(button('Save preset')).toHaveFocus();
  }
  expect(testPresets.files()).toEqual({});
  expect(presets.getSnapshot()).toBe(selection);
  expect(history.canUndo()).toBe(false);
});

test('Enter saves, and focus goes back to the save button', async () => {
  const user = await openDialog();
  await user.clear(field());
  await user.type(field(), 'Quick');
  await user.keyboard('{Enter}');
  expect(queryDialog()).toBeNull();
  expect(Object.keys(testPresets.files())).toEqual(['Quick']);
  expect(button('Save preset')).toHaveFocus();
  expect(button('Preset menu: Quick')).toBeDefined();
});

test('Tab stays in the dialog, and the rest of the editor waits for it', async () => {
  const user = await openDialog();
  const order = ['Name', 'Cancel', 'Save'];
  await user.type(field(), 'x');
  for (const name of [...order.slice(1), ...order]) {
    await user.tab();
    const focused = name === 'Name' ? field() : within(dialog()).getByRole('button', { name });
    expect(focused).toHaveFocus();
  }
  // Only the dialog is perceived while it shows.
  expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
});

test('a failed save keeps the dialog open and says why', async () => {
  // Soundor refuses a name over 128 characters: the save rejects.
  const long = 'Lead '.repeat(26);
  const user = await openDialog();
  await saveAs(user, long);
  expect(dialog()).toBeDefined();
  expect(within(dialog()).getByText('Not saved: A preset name has at most 128 characters')).toBeDefined();
  expect(field().value).toBe(long);
  expect(disabled('Save')).toBe(false);
  expect(testPresets.files()).toEqual({});

  // Editing the name takes the message away, and the next try goes through.
  await user.clear(field());
  await user.type(field(), long.slice(0, 60));
  expect(within(dialog()).queryByText(/^Not saved/)).toBeNull();
  await user.click(within(dialog()).getByRole('button', { name: 'Save' }));
  expect(queryDialog()).toBeNull();
  expect(Object.keys(testPresets.files())).toEqual([long.slice(0, 60).trim()]);
});

test('a saved preset is remembered by its A/B side', async () => {
  const user = await openDialog();
  await user.keyboard('{Escape}');
  parameters.bass.set(parameters.bass.get() === 9 ? 8 : 9);
  await user.click(button('Save preset'));
  await saveAs(user, 'Side A');
  const ref = { source: 'user', id: 'Side A' };

  switchCompare('b');
  loadPreset(factory('clean'));
  expect(state.compareOther.get()?.preset).toEqual(ref);
  switchCompare('a');
  expect(presets.getSnapshot()).toMatchObject({ selected: ref, modified: false });
  expect(button('Preset menu: Side A')).toBeDefined();
});

test('a save is no undo step: Undo after it undoes the edit before, and no preset file changes', async () => {
  const user = await openDialog();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('togglebutton', { name: 'Lead Fat' }));
  expect(history.undoLabel()).toBe('Change Lead Fat');
  const edited = panelValues();

  await user.click(button('Save preset'));
  // Ctrl+Z in the field is the field's: the panel and History are untouched.
  await user.type(field(), 'abc');
  await user.keyboard('{Control>}z{/Control}');
  expect(parameters.leadFat.get()).toBe(!parameters.leadFat.info.default);
  expect(history.undoLabel()).toBe('Change Lead Fat');
  // Nor do they reach the editor from the rest of the dialog.
  await user.click(within(dialog()).getByText('Save preset'));
  await user.keyboard('{Control>}z{/Control}');
  await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }).parent as never);
  await user.keyboard('{Control>}z{/Control}');
  expect(history.undoLabel()).toBe('Change Lead Fat');
  await saveAs(user, 'Fat');
  const files = testPresets.files();
  expect(history.undoLabel()).toBe('Change Lead Fat');

  // Undo takes the edit back; the saved preset stays selected, now modified, and its file as saved.
  await user.keyboard('{Control>}z{/Control}');
  expect(parameters.leadFat.get()).toBe(parameters.leadFat.info.default);
  expect(presets.getSnapshot()).toMatchObject({ selected: { source: 'user', id: 'Fat' }, modified: true });
  expect(testPresets.files()).toEqual(files);
  expect(button('Preset menu: Fat, modified')).toBeDefined();
  history.redo();
  expect(panelValues()).toEqual(edited);
  expect(presets.getSnapshot()).toMatchObject({ selected: { source: 'user', id: 'Fat' }, modified: false });
  expect(testPresets.files()).toEqual(files);
});

test('a saved boost preset reloads all three values', async () => {
  const user = await openDialog();
  await user.keyboard('{Escape}');
  parameters.inputBoost.set(true);
  parameters.boostType.set('acBoost');
  parameters.boostLevel.set(18.4);

  await user.click(button('Save preset'));
  await saveAs(user, 'AC Push');
  expect(file('AC Push').parameters).toMatchObject({
    inputBoost: true,
    boostType: 'acBoost',
    boostLevel: Math.fround(18.4),
  });

  parameters.inputBoost.set(false);
  parameters.boostType.set('trebleBoost');
  parameters.boostLevel.set(3.2);

  const saved = userPresets().find(entry => entry.name === 'AC Push')!;
  expect(saved).toBeDefined();
  loadPreset(saved);
  expect(parameters.inputBoost.get()).toBe(true);
  expect(parameters.boostType.get()).toBe('acBoost');
  expect(parameters.boostLevel.get()).toBe(Math.fround(18.4));
});

test('saved presets reload both complete Inputs and disabled EQ settings', async () => {
  const user = await openDialog();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('radio', { name: 'Input', exact: true }));
  await user.click(screen.getByRole('radio', { name: 'R', exact: true }));

  const rightActive = {
    rightInputBoost: false, rightBoostType: 'trebleBoost', rightBoostLevel: 4.5,
    rightInEq: false, rightInEqType: 'highShelf', rightInEqFreq: 3200,
    rightInEqQ: Math.fround(2.8), rightInEqGain: Math.fround(-4.2),
    rightInLowCut: 90, rightInHighCut: 12000, rightDefinition: Math.fround(-5.4),
  } as const;
  const rightStashed = {
    rightInputBoost: true, rightBoostType: 'superOd', rightBoostLevel: 21,
    rightInEq: true, rightInEqType: 'lowShelf', rightInEqFreq: 500,
    rightInEqQ: Math.fround(1.2), rightInEqGain: Math.fround(7.4),
    rightInLowCut: 200, rightInHighCut: 7000, rightDefinition: Math.fround(3.2),
  } as const;
  for (const [id, value] of Object.entries(rightActive)) testParameters.set(id, value);

  // Enabled EQ preset with all eight values non-default.
  parameters.inEq.set(true);
  parameters.inEqType.set('lowShelf');
  parameters.inEqFreq.set(750);
  parameters.inEqQ.set(1.6);
  parameters.inEqGain.set(5.2);
  parameters.inLowCut.set(240);
  parameters.inHighCut.set(6200);
  parameters.definition.set(3.4);

  await user.click(button('Save preset'));
  await saveAs(user, 'EQ Active');
  expect(file('EQ Active').parameters).toMatchObject({
    ...rightActive,
    inEq: true,
    inEqType: 'lowShelf',
    inEqFreq: 750,
    inEqQ: Math.fround(1.6),
    inEqGain: Math.fround(5.2),
    inLowCut: 240,
    inHighCut: 6200,
    definition: Math.fround(3.4),
  });

  for (const [id, value] of Object.entries(rightStashed)) testParameters.set(id, value);

  // Disabled EQ preset with deliberately non-neutral stored settings.
  parameters.inEq.set(false);
  parameters.inEqType.set('highShelf');
  parameters.inEqFreq.set(3400);
  parameters.inEqQ.set(2.8);
  parameters.inEqGain.set(-4.5);
  parameters.inLowCut.set(110);
  parameters.inHighCut.set(8500);
  parameters.definition.set(-5.1);

  await user.click(button('Save preset'));
  await saveAs(user, 'EQ Stashed');
  expect(file('EQ Stashed').parameters).toMatchObject({
    ...rightStashed,
    inEq: false,
    inEqType: 'highShelf',
    inEqFreq: 3400,
    inEqQ: Math.fround(2.8),
    inEqGain: Math.fround(-4.5),
    inLowCut: 110,
    inHighCut: 8500,
    definition: Math.fround(-5.1),
  });

  // Reload active preset, then stashed disabled preset.
  const active = userPresets().find(entry => entry.name === 'EQ Active')!;
  const stashed = userPresets().find(entry => entry.name === 'EQ Stashed')!;
  expect(active).toBeDefined();
  expect(stashed).toBeDefined();

  await user.click(screen.getByRole('button', { name: /^Preset menu:/ }));
  await user.click(screen.getByRole('menuitem', { name: 'EQ Active', exact: true }));
  expect(screen.getByRole('radio', { name: 'R', exact: true })).toBeChecked();
  expect(screen.getByRole('adjustable', { name: 'EQ Frequency R' }).accessibility.value?.text).toBe('3200 Hz');
  expect(panelValues()).toMatchObject(rightActive);
  expect(parameters.inEq.get()).toBe(true);
  expect(parameters.inEqType.get()).toBe('lowShelf');
  expect(parameters.inEqFreq.get()).toBe(750);
  expect(parameters.inEqQ.get()).toBe(Math.fround(1.6));
  expect(parameters.inEqGain.get()).toBe(Math.fround(5.2));
  expect(parameters.inLowCut.get()).toBe(240);
  expect(parameters.inHighCut.get()).toBe(6200);
  expect(parameters.definition.get()).toBe(Math.fround(3.4));

  await user.click(screen.getByRole('button', { name: /^Preset menu:/ }));
  await user.click(screen.getByRole('menuitem', { name: 'EQ Stashed', exact: true }));
  expect(screen.getByRole('radio', { name: 'R', exact: true })).toBeChecked();
  expect(screen.getByRole('adjustable', { name: 'EQ Frequency R' }).accessibility.value?.text).toBe('500 Hz');
  expect(panelValues()).toMatchObject(rightStashed);
  expect(parameters.inEq.get()).toBe(false);
  expect(parameters.inEqType.get()).toBe('highShelf');
  expect(parameters.inEqFreq.get()).toBe(3400);
  expect(parameters.inEqQ.get()).toBe(Math.fround(2.8));
  expect(parameters.inEqGain.get()).toBe(Math.fround(-4.5));
  expect(parameters.inLowCut.get()).toBe(110);
  expect(parameters.inHighCut.get()).toBe(8500);
  expect(parameters.definition.get()).toBe(Math.fround(-5.1));

  // Loading an earlier user preset file that omits the eight EQ keys restores neutral defaults.
  const base = JSON.parse(presets.export(factory('clean').ref).text) as {
    version: number; kind: string; schema: number; name: string; parameters: Record<string, unknown>;
  };
  for (const key of ['inEq', 'inEqType', 'inEqFreq', 'inEqQ', 'inEqGain', 'inLowCut', 'inHighCut', 'definition']) {
    delete base.parameters[key];
  }
  for (const key of Object.keys(parameters).filter(id => id.startsWith('right'))) {
    delete base.parameters[key];
    expect(base.parameters).not.toHaveProperty(key);
  }
  await testPresets.write('Old Preset', JSON.stringify({ ...base, schema: 2, name: 'Old Preset' }));
  const older = userPresets().find(entry => entry.name === 'Old Preset')!;
  expect(older).toBeDefined();
  loadPreset(active);
  loadPreset(older);
  expect(parameters.inEq.get()).toBe(false);
  expect(parameters.inEqType.get()).toBe('peaking');
  expect(parameters.inEqFreq.get()).toBe(1000);
  expect(parameters.inEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.inEqGain.get()).toBe(0);
  expect(parameters.inLowCut.get()).toBe(20);
  expect(parameters.inHighCut.get()).toBe(20000);
  expect(parameters.definition.get()).toBe(0);
});
