import {
  act, advanceTime, fireEvent, mockNative, publishStream, render, screen, testHost, testParameters, testPresets, testState,
  testView, userEvent, within,
} from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import type { IrResult, IrSide } from 'soundor:native';
import { parameters } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state } from 'soundor:state';
import { focusedNode } from 'soundor:ui';
import { Profiler } from 'react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { App } from '../app';
import { copyCompare, switchCompare } from '../compare';
import { parameters as knobs } from '../gestures';
import * as ir from '../ir';
import { reset, stepPreset } from '../toolbar';

// The editor tells the controller what to prepare kernels for: the state it
// holds, at the host's sample rate, which a browser's controller has from nobody else.

const syncIrs = vi.fn();
const told = () => syncIrs.mock.calls.splice(0).map(([rate]) => rate as number);
/** Lets what is queued for the end of the current change happen. */
const settle = () => Promise.resolve();

interface Request {
  readonly side: IrSide;
  readonly linked: boolean;
  resolve(result: IrResult): void;
  reject(error: Error): void;
}
/** What `chooseIr` was asked, oldest first: a test answers when it likes. */
const requests: Request[] = [];

beforeEach(() => {
  syncIrs.mockClear();
  mockNative('syncIrs', syncIrs);
  requests.length = 0;
  mockNative('chooseIr', (side: IrSide, linked: boolean) =>
    new Promise<IrResult>((resolve, reject) => { requests.push({ side, linked, resolve, reject }); }));
});

test('editor_rate_reconciles_an_empty_set', async () => {
  testHost.set({ sampleRate: 47952 });
  const editor = await render(<App />);
  expect(told()).toEqual([47952]);

  testHost.set({ sampleRate: 96000 });
  await settle();
  expect(told()).toEqual([96000]);
  // The host's state changes for other reasons, at every frame while playing.
  testHost.set({ sampleRate: 96000 });
  testHost.set({ blockSize: 64 });
  await settle();
  expect(told()).toEqual([]);

  await editor.unmount();
  testHost.set({ sampleRate: 44100 });
  state.irLeft.set([1]);
  await settle();
  expect(told()).toEqual([]);
});

test('every committed change of the responses is prepared once, and an undo of it too', async () => {
  await render(<App />);
  told();
  state.irLeft.set([1, 48000, 7, 0, 9], { history: { label: 'Load IR' } });
  await settle();
  expect(told()).toEqual([48000]);

  // Two fields in one transaction, seen when both are as they stay.
  syncIrs.mockImplementationOnce(() => {
    expect(state.irLinked.get()).toBe(false);
    expect(state.irRight.get()).toEqual(state.irLeft.get());
  });
  ir.link(false);
  expect(told()).toEqual([]);
  await settle();
  expect(told()).toEqual([48000]);

  history.undo();
  await settle();
  expect(told()).toEqual([48000]);
  expect(state.irLinked.get()).toBe(true);
});

// Load, clear, link, unlink and Reset: one labelled step each, that leaves the
// session linked, with two independent sides, or with one stereo file's pair.

/**
 * A response's words, as lib/src/ir.rs packs them. The samples are its id. The
 * four are equally long, as files cut to 200 ms are: only what they hold differs.
 */
function words(name: string, id: number, bytes: Uint8Array = new TextEncoder().encode(name)) {
  const padded = new Uint8Array(4 * Math.ceil(bytes.length / 4));
  padded.set(bytes);
  return [1, 48000, id, bytes.length, ...new Uint32Array(padded.buffer), id];
}
const [a, b, c, d] = [words('Amber', 11), words('Bright', 12), words('Combo', 13), words('Dark 4', 14)];

interface Session {
  irLeft: number[]; irRight: number[]; irLeftTrim: number; irRightTrim: number; irLinked: boolean; irStereo: boolean;
}
const none: Session = { irLeft: [], irRight: [], irLeftTrim: 0, irRightTrim: 0, irLinked: true, irStereo: false };
const linked = (irLeft: number[], irLeftTrim: number): Session => ({ ...none, irLeft, irLeftTrim });
const apart = (irLeft: number[], irLeftTrim: number, irRight: number[], irRightTrim: number): Session =>
  ({ irLeft, irLeftTrim, irRight, irRightTrim, irLinked: false, irStereo: false });
const pair = (irLeft: number[], irRight: number[], irLeftTrim: number): Session =>
  ({ irLeft, irRight, irLeftTrim, irRightTrim: 0, irLinked: false, irStereo: true });

const session = (): Session => ({
  irLeft: state.irLeft.get(), irRight: state.irRight.get(),
  irLeftTrim: state.irLeftTrim.get(), irRightTrim: state.irRightTrim.get(),
  irLinked: state.irLinked.get(), irStereo: state.irStereo.get(),
});
/** Restores a project that holds these cabinets, whatever else it holds. */
const restore = (cabinets: Session) => act(() => testState.restore({
  version: 1, schema: 5, preset: null,
  parameters: Object.fromEntries(Object.values(parameters).map(parameter => [parameter.info.id, parameter.get()])),
  state: { compareSide: state.compareSide.get(), compareOther: state.compareOther.get(), ...cabinets },
} as Parameters<typeof testState.restore>[0]));

const cancelled: IrResult = {
  loaded: false, state: new Uint32Array(), right: new Uint32Array(), stereo: false,
  trim: 0, truncated: false, clamped: false, error: '',
};
const mono = (response: number[], trim: number, more: Partial<IrResult> = {}): IrResult =>
  ({ ...cancelled, loaded: true, state: Uint32Array.from(response), trim, ...more });
const refused = (error: string): IrResult => ({ ...cancelled, error });

/** Asks for a file as the Load button does; what it returns answers. */
async function ask(side: IrSide = 'left') {
  let done = Promise.resolve();
  await act(() => { done = ir.load(side); });
  const request = requests.at(-1)!;
  return {
    side: request.side,
    linked: request.linked,
    answer: (result: IrResult) => act(async () => { request.resolve(result); await done; }),
    fail: () => act(async () => { request.reject(new Error('C:\\private\\path')); await done; }),
  };
}
type Node = ReturnType<typeof screen.getByLabelText>;
const text = (node: Node | null): string => node ? node.text + node.kids.map(text).join('') : '';
/** The name in the strip, of the side it shows. */
const name = () => text(screen.getByLabelText(/^(Both|Left|Right) cabinets?: /));
/** The small line under it: empty for nothing worth saying. */
const status = () => text(screen.queryByLabelText(/^Cabinet status: /));
/** What the strip tells of a file, or the name when there is nothing: apart from what is heard, with no audio here, and how. */
const line = () => status().replace(/^[LR]: /, '').replace(/ ?Waiting for audio\.| ?Stereo, one level\.| ?R not heard: Double is off\./g, '') || name();
/** Presses L or R on the strip. */
const show = (side: IrSide) => userEvent.setup().click(
  within(screen.getByRole('radiogroup', { name: 'Cabinet side' })).getByRole('radio', { name: side === 'left' ? 'L' : 'R' }));
/** A button, or the switch that links and unlinks. */
const control = (name: string) => /ink cabinets$/.test(name)
  ? screen.getByRole('togglebutton', { name: 'Link cabinets' }) : screen.getByRole('button', { name, exact: true });
const steps = () => {
  const labels = [];
  while (history.canUndo()) {
    labels.push(history.undoLabel());
    history.undo();
  }
  for (const _ of labels) history.redo();
  return labels;
};
const changed = 'The file was not loaded: the cabinets changed meanwhile.';
const waiting = 'Waiting for the file…';
const overtaken = 'The earlier file was not loaded: you asked for another one.';

test('only_the_latest_load_can_commit', async () => {
  await render(<App />);
  // The older answer comes last, and changes neither the sound nor what is said of the newer.
  let [older, newer] = [await ask(), await ask()];
  await newer.answer(mono(b, 20, { truncated: true }));
  await older.answer(mono(a, 10));
  expect(session()).toEqual(linked(b, 20));
  expect(line()).toBe('Cut to its first 200 ms.');
  expect(steps()).toEqual(['Load IR']);

  // It comes first.
  [older, newer] = [await ask(), await ask()];
  await older.answer(mono(a, 10));
  expect(session()).toEqual(linked(b, 20));
  await newer.answer(mono(c, 30));
  expect(session()).toEqual(linked(c, 30));
  expect(line()).toBe('Combo');

  // The newer one fails, is refused or is cancelled: it was still the last word.
  for (const [end, said] of [
    [refused('This file is too large.'), 'This file is too large.'],
    [null, 'The file could not be loaded.'],
    [cancelled, overtaken],
  ] as const) {
    [older, newer] = [await ask(), await ask()];
    await (end ? newer.answer(end) : newer.fail());
    await older.answer(mono(a, 10));
    expect(session()).toEqual(linked(c, 30));
    expect(line()).toBe(said);
  }

  // The older one's failure, or its end, is nothing to the newer.
  for (const end of [refused('This file is too large.'), null, cancelled]) {
    [older, newer] = [await ask(), await ask()];
    await (end ? older.answer(end) : older.fail());
    expect(line()).toBe(waiting);
    expect(name()).toBe('Combo');
    await newer.answer(mono(d, 40, { truncated: true }));
    expect(session()).toEqual(linked(d, 40));
    expect(line()).toBe('Cut to its first 200 ms.');
    await act(() => { history.undo(); });
  }
  expect(steps()).toEqual(['Load IR', 'Load IR']);
});

test('a_load_follows_cabinet_changes_only', async () => {
  const editor = await render(<App />);
  await (await ask()).answer(mono(a, 10));
  const lands = async (meanwhile: () => unknown, landed: boolean, first = () => {}) => {
    // The last step put another response of the same length and trim on the right.
    await restore(linked(a, 10));
    ir.link(false);
    await (await ask('right')).answer(mono(c, 10));
    first();
    const request = await ask('right');
    await act(async () => { await meanwhile(); });
    const before = session();
    await request.answer(mono(b, 20));
    expect(session(), String(meanwhile)).toEqual(landed ? { ...before, irRight: b, irRightTrim: 20 } : before);
  };
  // Every field of the cabinets, an undo of one, and the player's own actions.
  for (const change of [
    () => state.irLeft.set(c),
    () => state.irRight.set(d),
    () => state.irLeftTrim.set(1),
    () => state.irRightTrim.set(1),
    () => state.irLinked.set(true),
    () => state.irStereo.set(true),
    () => history.undo(),
    () => { ir.clear('left'); },
    () => { ir.clear('right'); },
    () => ir.link(true),
    reset,
    () => restore(linked(c, 0)),
    () => restore(apart(a, 10, d, 10)),
    // The same project again.
    () => restore(session()),
  ]) await lands(change, false);
  await lands(() => history.redo(), false, () => history.undo());
  // One from before the request is no change since, though the editor has yet to hear of it.
  await lands(() => {}, true, () => history.undo());
  // It changes nothing, but says what is wanted.
  await lands(() => ir.clear('right'), false, () => ir.clear('right'));

  // Anything else is no reason to drop a file.
  for (const change of [
    () => testParameters.set('treble', 1),
    () => { parameters.treble.set(9, { history: true }); history.undo(); },
    () => stepPreset(1),
    () => switchCompare(state.compareSide.get() === 'a' ? 'b' : 'a'),
    copyCompare,
    () => testHost.set({ sampleRate: 96000 }),
  ]) await lands(change, true);

  // Changed by whoever hears of the knob's step, which the load ends just before it lands.
  await restore(linked(a, 10));
  let request = await ask();
  knobs.leadDrive.beginGesture({ history: true });
  knobs.leadDrive.set(9);
  const stop = history.subscribe(() => {
    stop();
    state.irLeft.set(c);
  });
  await request.answer(mono(b, 20));
  knobs.leadDrive.endGesture();
  expect(session()).toEqual(linked(c, 10));

  // Closed, and opened again before the answer comes: the new editor asked for nothing.
  await restore(linked(a, 10));
  request = await ask();
  await editor.unmount();
  const errors = vi.spyOn(console, 'error');
  onTestFinished(() => { errors.mockRestore(); });
  const reopened = await render(<App />);
  await request.answer(mono(b, 20));
  expect(session()).toEqual(linked(a, 10));
  expect(line()).toBe('Amber');
  expect(history.canUndo()).toBe(false);
  // Nor does it repeat what the old one said.
  await (await ask()).answer(refused('This is not a file.'));
  expect(line()).toBe('This is not a file.');
  await reopened.unmount();
  await render(<App />);
  expect(line()).toBe('Amber');
  expect(errors).not.toHaveBeenCalled();
});

test('discarded_selection_is_explained', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await restore(apart(a, 10, b, 20));
  let request = await ask('left');
  await act(() => { ir.clear('right'); });
  await request.answer(mono(c, 30));
  expect(session()).toEqual(apart(a, 10, [], 0));
  expect(line()).toBe(changed);
  // It is about the left side, which the right one says too, and goes with the next change of it.
  await show('right');
  expect(name()).toBe('Built-in cabinet');
  expect(status()).toMatch(`L: ${changed}`);
  await show('left');
  expect(line()).toBe(changed);
  await act(() => { history.undo(); });
  expect(line()).toBe('Amber');

  // Its own reason, when it would not have loaded anyway; and no word when none was chosen.
  for (const [end, said] of [[refused('This is not a file.'), 'This is not a file.'], [cancelled, 'Amber']] as const) {
    request = await ask('left');
    await act(() => { ir.clear('right'); });
    await request.answer(end);
    expect(line()).toBe(said);
    await act(() => { history.undo(); });
  }

  // The side it was for is no longer shown apart.
  request = await ask('right');
  await act(() => { ir.link(true); });
  await request.answer(mono(c, 30));
  expect(session()).toEqual(linked(a, 10));
  expect(line()).toBe(changed);

  // Said while the newer one is under way, and still when that is cancelled; gone when it lands.
  for (const [end, said] of [[cancelled, overtaken], [mono(d, 40), 'Dark 4']] as const) {
    const [older, newer] = [await ask(), await ask()];
    expect(line()).toBe(waiting);
    await older.answer(mono(c, 30));
    expect(line()).toBe(`${overtaken} ${waiting}`);
    await newer.answer(end);
    expect(line()).toBe(said);
  }
});

test('capture_commits_as_one_step', async () => {
  await render(<App />);
  const stereo = (left: number[], right: number[], trim: number) =>
    mono(left, trim, { stereo: true, right: Uint32Array.from(right) });
  const leftOnly = mono(c, 30, { stereo: true });
  const channel = 'Left channel only: sides not linked.';
  for (const [before, side, result, after, said] of [
    [linked(a, 10), 'left', mono(c, 30), linked(c, 30), 'Combo'],
    [linked(a, 10), 'left', stereo(c, d, 30), pair(c, d, 30), 'Combo'],
    // Nothing but the response is another.
    [linked(a, 10), 'left', mono(c, 10, { truncated: true }), linked(c, 10), 'Cut to its first 200 ms.'],
    // Over what an older build left on the right.
    [{ ...linked(a, 10), irRight: b, irRightTrim: 20 }, 'left', mono(c, 30), linked(c, 30), 'Combo'],
    [{ ...linked(a, 10), irRight: b, irRightTrim: 20 }, 'left', stereo(c, d, 30), pair(c, d, 30), 'Combo'],
    // The same samples in both channels are a pair as well.
    [none, 'left', stereo(c, c, 30), pair(c, c, 30), 'Combo'],
    [apart(a, 10, b, 20), 'left', mono(c, 30), apart(c, 30, b, 20), 'Combo'],
    [apart(a, 10, b, 20), 'right', mono(c, 30), apart(a, 10, c, 30), 'Combo'],
    [apart(a, 10, b, 20), 'left', leftOnly, apart(c, 30, b, 20), channel],
    [apart(a, 10, b, 20), 'right', leftOnly, apart(a, 10, c, 30), channel],
    [none, 'left', mono(c, 120, { clamped: true }), linked(c, 120),
      'Level at its limit, may sound quiet.'],
    [none, 'left', mono(c, -360, { clamped: true }), linked(c, -360),
      'Level at its limit, may sound loud.'],
    [apart(a, 10, b, 20), 'right', { ...leftOnly, truncated: true, trim: 120, clamped: true }, apart(a, 10, c, 120),
      `Cut to its first 200 ms. ${channel} Level at its limit, may sound quiet.`],
  ] as const) {
    await restore(before);
    if (side === 'right') await show('right');
    const request = await ask(side);
    expect(request).toMatchObject({ side, linked: before.irLinked });
    await request.answer(result);
    expect(session()).toEqual(after);
    expect(line()).toBe(said);
    expect(steps()).toEqual(['Load IR']);
    await act(() => { history.undo(); });
    expect(session()).toEqual(before);
    // What was said of the file went with it.
    expect(line()).toBe(side === 'right' ? 'Bright' : before === none ? 'Built-in cabinet' : 'Amber');
    await act(() => { history.redo(); });
    expect(session()).toEqual(after);
    expect(history.canRedo()).toBe(false);
    if (side === 'right') await show('left');
  }
});

test('unlink_copies_the_current_left', async () => {
  await render(<App />);
  // An older build left a right response behind.
  await restore({ ...linked(a, 10), irRight: b, irRightTrim: 20 });
  ir.link(false);
  expect(session()).toEqual(apart(a, 10, a, 10));
  expect(steps()).toEqual(['Unlink cabinets']);

  await (await ask('right')).answer(mono(b, 20));
  ir.link(true);
  expect(session()).toEqual(linked(a, 10));
  expect(history.undoLabel()).toBe('Link cabinets');
  await (await ask()).answer(mono(c, 30));
  ir.link(false);
  expect(session()).toEqual(apart(c, 30, c, 30));

  ir.link(true);
  ir.clear('left');
  expect(session()).toEqual(none);
  expect(history.undoLabel()).toBe('Use built-in cabinet');
  ir.link(false);
  expect(session()).toEqual(apart([], 0, [], 0));
  // A level nobody could have set plays as 0, and is copied as that.
  await restore(linked(a, 3000));
  ir.link(false);
  expect(session()).toEqual(apart(a, 0, a, 0));
});

test('breaking_stereo_keeps_the_survivor', async () => {
  await render(<App />);
  const whole = pair(a, b, -35);
  for (const [act_, after] of [
    [() => ir.clear('left'), apart([], 0, b, -35)],
    [() => ir.clear('right'), apart(a, -35, [], 0)],
    [async () => (await ask('left')).answer(mono(c, 30)), apart(c, 30, b, -35)],
    [async () => (await ask('right')).answer(mono(c, 30)), apart(a, -35, c, 30)],
    [() => ir.link(true), linked(a, -35)],
  ] as const) {
    // The trim beside the right one is not in use, whatever it holds.
    for (const saved of [whole, { ...whole, irRightTrim: 99 }]) {
      await restore(saved);
      await act_();
      expect(session()).toEqual(after);
      expect(steps()).toHaveLength(1);
      await act(() => { history.undo(); });
      expect(session()).toEqual(saved);
    }
  }
  // Half a pair is a side of its own, at the level the two shared.
  await restore(pair([], b, -35));
  await (await ask('left')).answer(mono(c, 30));
  expect(session()).toEqual(apart(c, 30, b, -35));
  // Linked wins over a pair.
  await restore({ ...whole, irLinked: true });
  await (await ask('left')).answer(mono(c, 30));
  expect(session()).toEqual(linked(c, 30));
});

test('ir_actions_follow_pending_knobs', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />);
  const user = userEvent.setup();
  const dial = screen.getByRole('adjustable', { name: 'Lead Drive', exact: true });
  const both = () => ({ ...session(), drive: parameters.leadDrive.get() });
  const press = (name: string) => () => user.click(control(name));
  for (const turn of [
    () => user.wheel(dial, { deltaY: -1 }),
    () => { dial.focus(); return user.keyboard('{ArrowUp}'); },
  ]) for (const [label, before, action] of [
    ['Use built-in cabinet', linked(a, 10), press('Use built-in cabinet')],
    ['Unlink cabinets', linked(a, 10), press('Unlink cabinets')],
    ['Link cabinets', apart(a, 10, b, 20), press('Link cabinets')],
    ['Reset amp', apart(a, 10, b, 20), press('Reset')],
    ['Load IR', linked(a, 10), async () => {
      await press('Load IR')();
      // Turned while the file was read, too.
      await turn();
      await act(async () => { requests.at(-1)!.resolve(mono(c, 30)); });
    }],
  ] as const) {
    await restore(before);
    const start = both();
    await turn();
    await action();
    const after = both();
    expect(session()).not.toEqual(before);
    await advanceTime(300);
    expect(both()).toEqual(after);
    expect(history.undoLabel()).toBe(label);
    await act(() => { history.undo(); });
    expect(session()).toEqual(before);
    expect(both().drive).not.toBe(start.drive);
    // Pressing Load ends an arrow key's edit: the next is a step of its own.
    while (history.canUndo()) {
      expect(history.undoLabel()).toBe('Change Lead Drive');
      await act(() => { history.undo(); });
      expect(session()).toEqual(before);
    }
    expect(both()).toEqual(start);
  }
});

test('reset_restores_both_cabinets_once', async () => {
  await render(<App />);
  for (const before of [apart(a, 10, b, 20), pair(a, b, -35), linked(a, 10)]) {
    await restore(before);
    testParameters.set('treble', 1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reset' }));
    expect(session()).toEqual(none);
    expect(parameters.treble.get()).toBe(parameters.treble.info.default);
    expect(steps()).toEqual(['Reset amp']);
    await act(() => { history.undo(); });
    expect(session()).toEqual(before);
    expect(parameters.treble.get()).toBe(1);
  }
  // What was said of a file goes with it.
  await (await ask()).answer(refused('This is not a file.'));
  expect(line()).toBe('This is not a file.');
  await act(reset);
  expect(line()).toBe('Built-in cabinet');
  // And with a restore, though it be of the same session.
  await (await ask()).answer(refused('This is not a file.'));
  await restore(none);
  expect(line()).toBe('Built-in cabinet');
  // A file still being read is dropped, though the cabinets are the built-in one already.
  const request = await ask();
  await act(reset);
  await request.answer(mono(a, 10));
  expect(session()).toEqual(none);
  expect(line()).toBe(changed);
});

test('refusal_preserves_the_session', async () => {
  await render(<App />);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => { warn.mockRestore(); });
  for (const before of [linked(a, 10), apart(b, 20, a, 10), pair(b, a, -35)]) {
    await restore(before);
    if (!before.irLinked) await show('right');
    // An undone step, to see that Redo is kept as well.
    parameters.treble.set(9, { history: true });
    history.undo();
    told();
    const side = before.irLinked ? 'left' : 'right';
    const words38435 = [...a, ...new Array<number>(38435 - a.length).fill(1)];
    for (const [end, said] of [
      [cancelled, 'Amber'],
      [refused('This impulse response is silent.'), 'This impulse response is silent.'],
      [refused('This impulse response has no level that can be matched.'), 'This impulse response has no level that can be matched.'],
      [null, 'The file could not be loaded.'],
      // More than the state takes, so that writing it fails, and what is no response at all.
      [mono(words38435, 30), 'The file could not be loaded.'],
      [mono([2, ...a.slice(1)], 30), 'The file could not be loaded.'],
      [mono(b, 30, { stereo: true, right: new Uint32Array(3) }), before.irLinked ? 'The file could not be loaded.' : null],
    ] as const) {
      if (said === null) continue;
      const request = await ask(side);
      await (end ? request.answer(end) : request.fail());
      expect(session()).toEqual(before);
      expect(line()).toBe(said);
      expect([history.canUndo(), history.redoLabel()]).toEqual([false, 'Change Treble']);
    }
    // The audio was told of nothing.
    expect(told()).toEqual([]);
    if (!before.irLinked) await show('left');
  }

  // What was said goes with the player's next action.
  for (const [before, action, name] of [
    [linked(a, 10), () => ir.link(false), 'Amber'],
    [apart(a, 10, b, 20), () => ir.link(true), 'Amber'],
    [linked(a, 10), () => ir.clear('left'), 'Built-in cabinet'],
    [apart(a, 10, b, 20), () => ir.clear('left'), 'Built-in cabinet'],
    [none, () => ir.clear('left'), 'Built-in cabinet'],
  ] as const) {
    await restore(before);
    await (await ask()).answer(refused('This is not a file.'));
    expect(line()).toBe('This is not a file.');
    await act(action);
    expect(line(), String(action)).toBe(name);
  }
});

test('malformed_names_do_not_break_the_editor', async () => {
  await render(<App />);
  const long = new Uint8Array(121).fill(97);
  for (const [irLeft, shown] of [
    [words('', 11), 'Unnamed response'],
    [words('Größe 4×12 キャビ', 11), 'Größe 4×12 キャビ'],
    [words('', 11, Uint8Array.of(0xff, 0xfe, 97)), 'Damaged response'],
    // Half a character.
    [words('', 11, Uint8Array.of(97, 0xc3)), 'Damaged response'],
    [words('', 11, long.subarray(0, 120)), 'a'.repeat(120)],
    [words('', 11, long), 'Damaged response'],
    [[1, 48000, 11, 0xffffffff, 97, 11], 'Damaged response'],
    // No samples after the name, no name where one is due, less than the start of one.
    [words('A', 11).slice(0, -1), 'Damaged response'],
    [[1, 48000, 11, 4], 'Damaged response'],
    [[1], 'Damaged response'],
    [[7, ...a.slice(1)], 'Damaged response'],
  ] as const) {
    await restore(linked([...irLeft], 10));
    expect(line()).toBe(shown);
    expect(session().irLeft).toEqual(irLeft);
  }
  // It is still the player's to replace.
  await (await ask()).answer(mono(b, 20));
  expect(session()).toEqual(linked(b, 20));
  expect(line()).toBe('Bright');
});

test('presets_and_compare_leave_cabinets_alone', async () => {
  await render(<App />);
  for (const cabinets of [linked(a, 10), apart(a, 10, b, 20), pair(a, b, -35)]) {
    await restore(cabinets);
    for (const act_ of [
      () => stepPreset(1),
      () => presets.load(presets.list()[0]!.ref),
      async () => {
        const saved = await presets.save({ name: 'Mine' });
        expect(testPresets.files()['Mine']).toMatch(/leadDrive/);
        expect(testPresets.files()['Mine']).not.toMatch(/irLeft|irRight|irLinked|irStereo/);
        await presets.delete(saved);
      },
      () => switchCompare('b'),
      copyCompare,
      () => switchCompare('a'),
    ]) {
      await act(async () => { await act_(); });
      expect(session()).toEqual(cabinets);
    }
    await act(() => { while (history.canUndo()) history.undo(); });
    expect(session()).toEqual(cabinets);
  }
});

// The level: heard through previewIrTrim while it is changed, and written to the
// state, which carries every sample each time, once at the end.

type Said = [mask: number, left: number, right: number, trim: number];
const withdrawn: Said = [0, 0, 0, 0];
/** What the processing is told of the level, oldest first, and with every write of the cabinets in its place. */
function listen() {
  const log: (Said | 'write')[] = [];
  const hear = (...said: Said) => { log.push(said); };
  mockNative('previewIrTrim', hear);
  const { irLeft, irRight, irLeftTrim, irRightTrim, irLinked, irStereo } = state;
  for (const field of [irLeft, irRight, irLeftTrim, irRightTrim, irLinked, irStereo]) {
    onTestFinished(field.subscribe(() => { log.push('write'); }));
  }
  return { hear, heard: () => log.splice(0) };
}
function clock() {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
}
const level = () => screen.getByRole('adjustable', { name: 'IR level' });
/** The control, 100 px long here, where nothing is laid out. */
function laidOut() {
  const node = level();
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(
    { x: 0, y: 0, width: 100, height: 20 } as ReturnType<typeof node.getBoundingClientRect>);
  return node;
}
const at = (x: number) => ({ pointerId: 1, button: 0, pageX: x, pageY: 10, clientX: x, clientY: 10 });
/** So many clicks in a row. The last release and its `dblclick` come in one go, with no render between them. */
async function click(x: number, times = 1, altKey = false) {
  const node = laidOut();
  for (let detail = 1; detail <= times; detail++) {
    await act(() => { fireEvent.pointerDown(node, { ...at(x), altKey, detail }); });
    await act(() => { fireEvent.pointerUp(node, { ...at(x), altKey }); });
  }
}
/** A drag of the control, which the test ends as it likes. */
async function drag(...to: number[]) {
  const node = laidOut();
  const move = (x: number) => act(() => { fireEvent.pointerMove(node, at(x)); });
  await act(() => { node.focus(); fireEvent.pointerDown(node, at(to[0]!)); });
  for (const x of to.slice(1)) await move(x);
  return {
    node, move,
    release: (x = to.at(-1)!) => act(() => { fireEvent.pointerUp(node, at(x)); }),
    cancel: () => act(() => { fireEvent.pointerCancel(node, at(to.at(-1)!)); }),
  };
}

test('preview_writes_once_at_the_end', async () => {
  clock();
  await render(<App />);
  const { heard } = listen();
  for (const [before, mask, side, field] of [
    [linked(a, 10), [3, 11, 11], 'left', 'irLeftTrim'],
    [apart(a, 10, b, 20), [1, 11, 12], 'left', 'irLeftTrim'],
    [apart(a, 10, b, 20), [2, 11, 12], 'right', 'irRightTrim'],
    [pair(a, b, 10), [3, 11, 12], 'left', 'irLeftTrim'],
    [pair(a, b, 10), [3, 11, 12], 'right', 'irLeftTrim'],
    // What is left of a pair has the trim it had.
    [pair([], b, 10), [2, 0, 12], 'right', 'irLeftTrim'],
  ] as const) {
    await restore(before);
    heard();
    const control = ir.getTrim(side)!;
    await act(() => { control.beginGesture({ history: true }); });
    expect(heard()).toEqual([]);
    const moves = Array.from({ length: 60 }, (_, i) => -100 - 3 * i);
    for (const trim of moves) {
      await act(() => { control.set(trim / 10); });
      expect(control.get()).toBe(trim / 10);
    }
    expect(heard()).toEqual(moves.map(trim => [...mask, trim]));
    expect(session()).toEqual(before);
    expect(steps()).toEqual([]);

    await act(() => { control.endGesture(); });
    // Said once more for as long as the write takes, and not withdrawn: that
    // could be heard before the write is.
    expect(heard()).toEqual([[...mask, -277], 'write']);
    expect(session()).toEqual({ ...before, [field]: -277 });
    expect(steps()).toEqual(['Change IR level']);
    await act(() => { history.undo(); });
    expect(session()).toEqual(before);
    await advanceTime(1000);
    // The processing may not have had that level yet.
    expect(heard().filter(said => said !== 'write')).toEqual([withdrawn]);
  }
});

test('a recorded level is withdrawn only for another one of its response', async () => {
  clock();
  await render(<App />);
  const { heard } = listen();
  const said = () => heard().filter(entry => entry !== 'write');
  const change = async (trim: number) => {
    const control = ir.getTrim('left')!;
    await act(() => { control.beginGesture(); control.set(trim); control.endGesture(); });
  };
  const undo = () => act(() => { history.undo(); });
  await restore(linked(a, 10));
  await change(-20);
  expect(said()).toEqual([[3, 11, 11, -200], [3, 11, 11, -200]]);
  // Each of these ends the preview where it is heard.
  await act(() => ir.link(false));
  await undo();
  await act(() => ir.clear('left'));
  await undo();
  expect(session()).toEqual(linked(a, -200));
  expect(said()).toEqual([]);
  // The next gesture's preview takes its place, and is left alone as well.
  await change(-30);
  expect(said()).toEqual([[3, 11, 11, -300], [3, 11, 11, -300]]);
  await undo();
  expect(said()).toEqual([withdrawn]);
  await undo();
  expect(said()).toEqual([]);
});

test('the level is one plain control for what is shown', async () => {
  clock();
  await render(<App />);
  const user = userEvent.setup();
  expect(screen.queryByRole('adjustable', { name: 'IR level' })).toBeNull();
  await restore(apart(a, -35, b, 20));
  expect(level().accessibility.value).toMatchObject({ min: -36, max: 12, now: -3.5, text: '-3.5 dB' });
  await show('right');
  expect(level().accessibility.value?.text).toBe('2.0 dB');
  await restore(apart(a, -35, [], 0));
  expect(screen.queryByRole('adjustable', { name: 'IR level' })).toBeNull();
  await show('left');

  // By the mouse, over its whole length and past its ends.
  const { release } = await drag(50, 25, -50);
  expect(level().accessibility.value?.text).toBe('-36.0 dB');
  await release();
  expect(state.irLeftTrim.get()).toBe(-360);
  await (await drag(50, 150)).release();
  expect(state.irLeftTrim.get()).toBe(120);
  expect(steps()).toEqual(['Change IR level', 'Change IR level']);
});

test('renewal_extends_only_a_live_gesture', async () => {
  clock();
  await render(<App />);
  const { heard } = listen();
  await restore(linked(a, 10));
  heard();
  const intervals: (() => void)[] = [];
  const setInterval_ = globalThis.setInterval;
  const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((tick: () => void, every: number) => {
    intervals.push(tick);
    return setInterval_(tick, every);
  }) as typeof setInterval);
  onTestFinished(() => { spy.mockRestore(); });

  let control = ir.getTrim('left')!;
  await act(() => { control.beginGesture(); });
  // Held without a move, there is nothing to hear.
  await advanceTime(1000);
  expect(heard()).toEqual([]);
  await act(() => { control.set(-5); });
  await advanceTime(50);
  await act(() => { control.set(-6); });
  expect(heard()).toEqual([[3, 11, 11, -50], [3, 11, 11, -60]]);
  // Its latest value, well within the 300 ms the processing gives it.
  await advanceTime(1000);
  expect(heard()).toEqual(Array.from({ length: 10 }, () => [3, 11, 11, -60]));
  await act(() => { control.endGesture(); });
  heard();
  await advanceTime(1000);
  expect(heard()).toEqual([]);

  // A tick of the old gesture that was already due says nothing in the next one.
  control = ir.getTrim('left')!;
  await act(() => { control.beginGesture(); control.set(3); });
  heard();
  expect(intervals).toHaveLength(2);
  await act(() => { intervals[0]!(); });
  expect(heard()).toEqual([]);
  await act(() => { intervals[1]!(); });
  expect(heard()).toEqual([[3, 11, 11, 30]]);
  await act(() => { control.endGesture(); });
});

test('preview_withdraws_on_every_exit', async () => {
  clock();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => { warn.mockRestore(); });
  let editor = await render(<App />);
  const user = userEvent.setup();
  const { hear, heard } = listen();
  // What ends the drag of a trim from 10, then the trims and responses that stay, and the undo steps.
  type Drag = Awaited<ReturnType<typeof drag>>;
  const saved = 'Change IR level';
  const rows: [string, (drag: Drag, trim: number) => unknown, (trim: number) => Session, string[]][] = [
    ['release', held => held.release(), trim => linked(a, trim), [saved]],
    ['blur', held => act(() => { held.node.blur(); }), trim => linked(a, trim), [saved]],
    ['back where it was', async held => {
      await act(() => { ir.getTrim('left')!.set(1); });
      await held.release();
    }, () => linked(a, 10), []],
    ['Escape', () => user.keyboard('{Escape}'), () => linked(a, 10), []],
    ['pointer cancel', held => held.cancel(), () => linked(a, 10), []],
    ['undo', () => user.keyboard('{Control>}z{/Control}'), () => linked(a, 10), []],
    ['the Undo button', () => user.click(screen.getByRole('button', { name: 'Undo' })),
      () => linked(a, 10), []],
    ['redo', () => user.keyboard('{Control>}y{/Control}'), trim => linked(a, trim), [saved]],
    ['clear', () => act(() => ir.clear('left')), () => none, ['Use built-in cabinet', saved]],
    ['unlink', () => act(() => ir.link(false)), trim => apart(a, trim, a, trim), ['Unlink cabinets', saved]],
    ['Reset', () => act(reset), () => none, ['Reset amp', saved]],
    ['restore', () => restore(linked(b, 20)), () => linked(b, 20), []],
    ['a restore of the same', () => restore(linked(a, 10)), () => linked(a, 10), []],
    ['replacement', () => act(() => { state.irLeft.set(c); }), () => linked(c, 10), []],
    ['a failed call', async held => {
      mockNative('previewIrTrim', () => { throw new Error('gone'); });
      await held.move(7);
      mockNative('previewIrTrim', hear);
    }, () => linked(a, 10), []],
    ['a failed renewal', async () => {
      mockNative('previewIrTrim', () => { throw new Error('gone'); });
      await advanceTime(100);
      mockNative('previewIrTrim', hear);
    }, () => linked(a, 10), []],
    ['unmount', () => editor.unmount(), () => linked(a, 10), []],
  ];
  const timers = vi.getTimerCount();
  for (const [name, exit, after, undo] of rows) {
    await restore(linked(a, 10));
    const held = await drag(50, 30);
    const trim = Math.round(ir.getTrim('left')!.get() * 10);
    expect(trim, name).not.toBe(10);
    expect(heard().at(-1), name).toEqual([3, 11, 11, trim]);
    await exit(held, trim);
    expect(session(), name).toEqual(after(trim));
    // The control shows what is saved now, and Undo whether there is a step.
    if (name !== 'unmount') {
      expect(screen.queryByRole('adjustable', { name: 'IR level' })?.accessibility.value?.now, name)
        .toBe(after(trim).irLeft.length ? after(trim).irLeftTrim / 10 : undefined);
      expect(!screen.getByRole('button', { name: 'Undo' }).accessibility.state?.disabled, name)
        .toBe(history.canUndo());
    }
    if (!name.startsWith('a failed')) {
      // One that was recorded says the same as the session from then on.
      expect(heard().filter(said => said !== 'write').at(-1), name)
        .toEqual(undo.includes(saved) ? [3, 11, 11, trim] : withdrawn);
    }
    // Nothing goes on, whatever the mouse still does.
    heard();
    await held.move(20);
    await held.release();
    await advanceTime(1000);
    expect(heard(), name).toEqual([]);
    expect(vi.getTimerCount(), name).toBe(timers);
    expect(session(), name).toEqual(after(trim));
    expect(steps(), name).toEqual(undo);
    if (name === 'unmount') editor = await render(<App />);
  }

  // A file that lands ends the drag's step first, and so is dropped.
  await restore(linked(a, 10));
  const request = await ask();
  const held = await drag(20, 10);
  const trim = Math.round(ir.getTrim('left')!.get() * 10);
  await request.answer(mono(c, 30));
  expect(session()).toEqual(linked(a, trim));
  expect(line()).toBe(changed);
  expect(heard().at(-1)).toEqual('write');
  await held.release();
});

test('each gesture of the level is taken, however soon after the last', async () => {
  clock();
  await render(<App />);
  const user = userEvent.setup();
  const { heard } = listen();
  const wheel = () => user.wheel(level(), { deltaY: -1 });
  const arrow = async () => { level().focus(); await user.keyboard('{ArrowUp}'); };
  const remove = async () => { level().focus(); await user.keyboard('{Delete}'); };
  const pull = async () => (await drag(50, 30, -50)).release();
  // The thumb is in the middle. What a gesture leaves by itself:
  const alone: [string, () => Promise<void>, (trim: number) => void][] = [
    ['a double click on the thumb', () => click(50, 2), trim => expect(trim).toBe(0)],
    ['a double click beside it', () => click(80, 2), trim => expect(trim).toBeGreaterThan(0)],
    ['a click beside it', () => click(80), trim => expect(trim).toBeGreaterThan(0)],
    ['an Alt+click', () => click(50, 1, true), trim => expect(trim).toBe(0)],
    ['Delete', remove, trim => expect(trim).toBe(0)],
    ['a drag', pull, trim => expect(trim).toBe(-360)],
  ];
  for (const [name, gesture, left] of alone) {
    await restore(linked(a, -120));
    await gesture();
    left(state.irLeftTrim.get());
    expect(steps(), name).toEqual(['Change IR level']);
    // And the same within the 250 ms of the wheel's and the arrows' own.
    for (const turn of [wheel, arrow]) {
      await restore(linked(a, -120));
      await turn();
      heard();
      await gesture();
      left(state.irLeftTrim.get());
      expect(heard().at(-1), name).toEqual('write');
      await advanceTime(300);
      left(state.irLeftTrim.get());
      expect(steps(), name).toEqual(['Change IR level', 'Change IR level']);
    }
  }
  for (const [first, second] of [[wheel, arrow], [arrow, wheel]] as const) {
    await restore(linked(a, -120));
    await first();
    await advanceTime(300);
    const one = state.irLeftTrim.get() + 120;
    await restore(linked(a, -120));
    await first();
    await second();
    await advanceTime(300);
    expect(state.irLeftTrim.get()).toBe(-120 + 2 * one);
  }

  // A wheel that turns on after Undo took its first ticks begins a step of its own.
  await restore(linked(a, -120));
  await wheel();
  await wheel();
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  await wheel();
  await advanceTime(300);
  expect(state.irLeftTrim.get()).toBeGreaterThan(-120);
  expect(steps()).toEqual(['Change IR level']);
});

test('a touch of the level changes nothing', async () => {
  await render(<App />);
  const { heard } = listen();
  await restore(linked(a, -120));
  const request = await ask();
  heard();
  await click(50);
  expect(heard()).toEqual([]);
  expect(steps()).toEqual([]);
  await request.answer(mono(c, 30));
  expect(session()).toEqual(linked(c, 30));
  expect(steps()).toEqual(['Load IR']);
});

test('a level of the other side comes after the first', async () => {
  clock();
  await render(<App />);
  const user = userEvent.setup();
  const wheel = () => user.wheel(level(), { deltaY: -1 });
  await restore(apart(a, 10, b, 20));
  await wheel();
  await show('right');
  await wheel();
  await advanceTime(300);
  expect(state.irLeftTrim.get()).toBeGreaterThan(10);
  expect(state.irRightTrim.get()).toBeGreaterThan(20);
  expect(steps()).toEqual(['Change IR level', 'Change IR level']);

  // Nor is it lost with two controls, neither of which ends the other's gesture.
  await restore(apart(a, 10, b, 20));
  const [left, right] = [ir.getTrim('left')!, ir.getTrim('right')!];
  await act(() => {
    left.beginGesture(); left.set(3);
    right.beginGesture(); right.set(4); right.endGesture();
    left.set(5); left.endGesture();
  });
  expect(session()).toEqual(apart(a, 30, b, 40));
  expect(steps()).toEqual(['Change IR level', 'Change IR level']);
});

test('wheel_and_arrows_share_gesture_order', async () => {
  clock();
  await render(<App />);
  const user = userEvent.setup();
  const { heard } = listen();
  const writes = () => heard().filter(said => said === 'write').length;
  const wheel = () => user.wheel(level(), { deltaY: -1 });
  const arrow = async () => { level().focus(); await user.keyboard('{ArrowUp}'); };
  for (const turn of [wheel, arrow]) {
    await restore(linked(a, 10));
    heard();
    // Turned on and on, it is one step, and written 250 ms after the last tick.
    for (let i = 0; i < 5; i++) {
      await turn();
      await advanceTime(200);
    }
    expect(session()).toEqual(linked(a, 10));
    expect(writes()).toBe(0);
    await advanceTime(60);
    expect(writes()).toBe(1);
    const once = session();
    expect(once.irLeftTrim).toBeGreaterThan(10);
    expect(steps()).toEqual(['Change IR level']);

    // The next is a step of its own.
    await turn();
    await advanceTime(300);
    expect(steps()).toEqual(['Change IR level', 'Change IR level']);
    await act(() => { history.undo(); });
    expect(session()).toEqual(once);

    // Undo is there for the first step ever, though History has yet to hear of it.
    for (const undo of [
      () => user.click(screen.getByRole('button', { name: 'Undo' })),
      () => user.keyboard('{Control>}z{/Control}'),
    ]) {
      await restore(linked(a, 10));
      expect(screen.getByRole('button', { name: 'Undo' }).accessibility.state?.disabled).toBe(true);
      await turn();
      expect(history.canUndo()).toBe(false);
      expect(screen.getByRole('button', { name: 'Undo' }).accessibility.state?.disabled).not.toBe(true);
      await undo();
      expect(session()).toEqual(linked(a, 10));
      expect(history.redoLabel()).toBe('Change IR level');
      await advanceTime(300);
      expect(session()).toEqual(linked(a, 10));
      expect(steps()).toEqual([]);
      expect(history.canRedo()).toBe(true);
    }

    // Another action comes after it, and leaves it alone.
    for (const [label, before, press] of [
      ['Use built-in cabinet', apart(a, 10, b, 20), 'Use built-in cabinet'],
      ['Link cabinets', apart(a, 10, b, 20), 'Link cabinets'],
      ['Unlink cabinets', linked(a, 10), 'Unlink cabinets'],
      ['Reset amp', linked(a, 10), 'Reset'],
      [expect.stringMatching(/^Load /) as string, linked(a, 10), 'Next preset'],
    ] as const) {
      await restore(before);
      await turn();
      await user.click(control(press));
      const after = session();
      await advanceTime(300);
      expect(session()).toEqual(after);
      expect(steps()).toEqual([label, 'Change IR level']);
      await act(() => { history.undo(); });
      expect(session().irLeftTrim).toBeGreaterThan(10);
      expect({ ...session(), irLeftTrim: 10 }).toEqual(before);
    }

    // A file asked for right after it still lands: the level was there first.
    await restore(linked(a, 10));
    await turn();
    const request = await ask();
    await advanceTime(300);
    await request.answer(mono(c, 30));
    expect(session()).toEqual(linked(c, 30));
    expect(steps()).toEqual(['Load IR', 'Change IR level']);
  }

  // The one side's level is kept when the other's response goes.
  await restore(apart(a, 10, b, 20));
  await show('right');
  await wheel();
  await act(() => ir.clear('left'));
  expect(session()).toMatchObject({ irLeft: [], irRight: b });
  expect(state.irRightTrim.get()).toBeGreaterThan(20);
});

test('trim_does_not_rebuild_kernels', async () => {
  clock();
  await render(<App />);
  await restore(linked(a, 10));
  await settle();
  told();
  const control = ir.getTrim('left')!;
  await act(() => { control.beginGesture(); control.set(-5); });
  await advanceTime(500);
  await act(() => { control.endGesture(); });
  await settle();
  expect(state.irLeftTrim.get()).toBe(-50);
  await act(() => { history.undo(); });
  await settle();
  expect(told()).toEqual([]);
});

// The strip: which cabinet is chosen, and on a line of its own what there is to
// say of it, above all when it is not the one that is heard.

/** What the processing says it plays, as `irPlayback` has it. */
const [fading, unready, broken] = [1, 2, 4];
const play = (left: number, right = left, leftFlags = 0, rightFlags = leftFlags) =>
  act(() => publishStream('irPlayback', Uint32Array.of(left, right, leftFlags, rightFlags)));
const spokenName = () => screen.getByLabelText(/^(Both|Left|Right) cabinets?: /).accessibility.label;
const focused = () => {
  const node = focusedNode();
  const group = node?.parent?.accessibility;
  return node && `${group?.role === 'radiogroup' ? group.label : node.accessibility.role} ${node.accessibility.label}`;
};
const both = () => act(() => testParameters.set('double', true));

test('selection_never_claims_unconfirmed_playback', async () => {
  await render(<App />);
  await both();
  const [silent, last, first] = ['Waiting for audio.', 'The last one still plays.', 'The built-in still plays.'];
  const [damaged, shared] = ['Damaged, the built-in plays.', 'Stereo, one level.'];
  expect([name(), status()]).toEqual(['Built-in cabinet', '']);
  // What is chosen, what the processing says, and what that makes of the left and of the right side.
  const rows: [Session, Parameters<typeof play> | null, string, string][] = [
    [linked(a, 10), null, silent, silent],
    [linked(a, 10), [11], '', ''],
    [linked(a, 10), [0, 0, unready], first, first],
    [linked(a, 10), [12, 12, unready], last, last],
    // Between the state and the audio, no flag says so yet.
    [linked(a, 10), [12], last, last],
    [linked(a, 10), [11, 11, fading], 'Fading in.', 'Fading in.'],
    [linked(a, 10), [11, 12], last, last],
    [linked(a, 10), [0, 0, broken], damaged, damaged],
    // The built-in cabinet has yet to take its place.
    [linked(a, 10), [12, 12, broken], last, last],
    [none, [11], last, last],
    [none, [0], '', ''],
    [apart(a, 10, b, 20), [11, 12], '', ''],
    [apart(a, 10, b, 20), [12, 11], `L: ${last}`, `R: ${last}`],
    [apart(a, 10, b, 20), [11, 0, 0, unready], `R: ${first}`, `R: ${first}`],
    [apart(a, 10, b, 20), [0, 12, broken, 0], `L: ${damaged}`, `L: ${damaged}`],
    [apart(a, 10, [], 0), [11, 0], '', ''],
    // One of a pair waits, and neither is heard.
    [pair(a, b, 10), [0, 0, 0, unready], `L: ${first} ${shared}`, `R: ${first} ${shared}`],
    [pair(a, b, 10), [11, 12], shared, shared],
  ];
  for (const [cabinets, playback, left, right] of rows) {
    // Another session's word is none about this one.
    await restore(linked(d, 0));
    await play(14);
    await restore(cabinets);
    if (playback) await play(...playback);
    for (const [side, said] of [['left', left], ['right', right]] as const) {
      if (!cabinets.irLinked) await show(side);
      expect(status(), JSON.stringify([cabinets.irLinked, playback, side])).toBe(said);
      expect(name()).toBe(ir.irName(side === 'left' || cabinets.irLinked ? cabinets.irLeft : cabinets.irRight) ?? 'Built-in cabinet');
    }
    if (!cabinets.irLinked) await show('left');
  }

  // The same id, and other samples: what was said of the whole one is not said of its damaged copy.
  await restore(linked(a, 10));
  await play(11);
  expect(status()).toBe('');
  await restore(linked([...a.slice(0, -1), 99], 10));
  expect(status()).toBe(silent);
  await play(0, 0, broken);
  expect([name(), status()]).toEqual(['Amber', damaged]);
  // Nor is what was said of the damaged one said of what replaces it.
  await restore(linked(b, 10));
  expect(status()).toBe(silent);
  await play(12);
  expect(status()).toBe('');
  // The same response on both sides, linked or not, is the same four words said again.
  for (const change of [() => ir.link(false), () => { history.undo(); }]) {
    await act(change);
    expect(status()).toMatch(/Waiting for audio\.$/);
    await play(12);
    expect(status()).toBe('');
  }
  // The plugin tells of a change and of what is played after it in one frame, and may be stopped then.
  await act(() => {
    history.redo();
    publishStream('irPlayback', Uint32Array.of(12, 12, 0, 0));
  });
  expect(status()).toBe('');
  // Nor does a response left over on the right, as an older session may have it, play before it is unlinked.
  await restore({ ...apart(a, 10, b, 20), irLinked: true });
  await play(11);
  await restore(apart(a, 10, b, 20));
  expect(status()).toBe(`L: ${silent}`);
  await restore(linked(b, 10));
  await play(12);
  // A level is no other response.
  await act(() => { const level = ir.getTrim('left')!; level.beginGesture(); level.set(-5); level.endGesture(); });
  expect(status()).toBe('');

  // Not heard at all, whatever the processing has ready: by CAB neither, by Double the right one.
  await restore(apart(a, 10, b, 20));
  await play(11, 0, 0, broken);
  await act(() => testParameters.set('double', false));
  for (const side of ['left', 'right'] as const) {
    await show(side);
    expect(status()).toBe('R: Damaged. R not heard: Double is off.');
  }
  await act(() => testParameters.set('cab', false));
  expect(status()).toBe('R: Damaged. Not heard: CAB is off.');
  await restore(apart(a, 10, c, 20));
  expect(status()).toBe('Not heard: CAB is off.');
});

test('damage heard before the editor opened is not said of the response there is now', async () => {
  const rows: [Parameters<typeof play>, string][] = [
    [[0, 0, broken, broken], 'Waiting for audio.'],
    [[11, 0, 0, broken], 'Waiting for audio.'],
    // Nor is a healthy session, in a host that is stopped, any less sure than it was.
    [[11, 11, 0, 0], ''],
  ];
  for (const [kept, opened] of rows) {
    await restore(linked(a, 10));
    await play(...kept);
    const editor = await render(<App />);
    await both();
    expect([name(), status()]).toEqual(['Amber', opened]);
    await play(11);
    expect(status()).toBe('');
    await editor.unmount();
  }
});

test('a report that says the same again reads no response', async () => {
  await render(<App />);
  await both();
  await restore(apart(a, 10, b, 20));
  await play(11, 12);
  const reads = [state.irLeft, state.irRight].map(field => vi.spyOn(field, 'get'));
  onTestFinished(() => { reads.forEach(read => read.mockRestore()); });
  // The plugin compares every sample of it at each, and is told again at every frame.
  for (let i = 0; i < 100; i++) await play(11, 12);
  expect(reads.map(read => read.mock.calls.length)).toEqual([0, 0]);
  expect(status()).toBe('');
});

test('name_and_status_are_independent', async () => {
  await render(<App />);
  await both();
  const long = 'Größe キャビ'.repeat(7);
  const whole = words(long, 21);
  const noDialog = 'No file dialog could be opened. Install zenity or an XDG desktop portal.';
  const limit = 'Level at its limit, may sound quiet.';
  // What an answer to Load for a side says beside its name, whatever is heard.
  const rows: [IrResult | null, string][] = [
    [refused(noDialog), noDialog],
    [refused('The file dialog may not be available. Try again.'), 'The file dialog may not be available. Try again.'],
    [refused('The file dialog did not tell which file was chosen. Try again.'), 'The file dialog did not tell which file was chosen. Try again.'],
    [null, 'The file could not be loaded.'],
    [cancelled, ''],
    [mono(whole, 10), ''],
    [mono(whole, 10, { truncated: true }), 'Cut to its first 200 ms.'],
    [mono(whole, 120, { truncated: true, clamped: true }), `Cut to its first 200 ms. ${limit}`],
    [mono(whole, 120, { truncated: true, clamped: true, stereo: true, right: Uint32Array.from(whole) }),
      `Cut to its first 200 ms. Left channel only: sides not linked. ${limit}`],
  ];
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => { warn.mockRestore(); });
  for (const side of ['left', 'right'] as const) {
    const [letter, word] = side === 'left' ? ['L', 'Left'] : ['R', 'Right'];
    for (const [answer, said] of rows) for (const [id, flags] of [[21, 0], [0, unready], [0, broken]] as const) {
      await restore(apart(whole, 10, whole, 10));
      const request = await ask(side);
      await (answer ? request.answer(answer) : request.fail());
      await play(id, id, flags);
      const audio = !flags ? '' : flags === broken ? 'Damaged, the built-in plays.' : 'The built-in still plays.';
      for (const shown of ['left', 'right'] as const) {
        await show(shown);
        expect(name()).toBe(long);
        expect(spokenName()).toBe(`${shown === 'left' ? 'Left' : 'Right'} cabinet: ${long}`);
        // A side that has nothing to say leaves the line to the other.
        const lines = shown === side || !audio
          ? [said, audio].filter(Boolean).join(' ') && `${letter}: ${[said, audio].filter(Boolean).join(' ')}`
          : `${shown === 'left' ? 'L' : 'R'}: ${audio}`;
        expect(status()).toBe(lines);
        // In whole words for whoever does not see the switch.
        if (lines && shown === side) {
          expect(screen.getByLabelText(/^Cabinet status: /).accessibility.label)
            .toBe(`Cabinet status: ${word}${lines.slice(1)}`);
        }
      }
    }
  }

  // Linked, it is about both. The name stays while a file is waited for, in a browser once one is chosen.
  await restore(linked(whole, 10));
  await play(21);
  let request = await ask();
  expect([name(), spokenName(), status()]).toEqual([long, `Both cabinets: ${long}`, waiting]);
  await request.answer(cancelled);
  expect(status()).toBe('');
  // Whatever overtakes the request ends the waiting.
  request = await ask();
  await act(() => ir.link(false));
  await play(21);
  expect(status()).toBe('');
  await request.answer(mono(b, 20));
  expect(status()).toBe(`L: ${changed}`);
  // A pair has one level, whatever else there is to say, on both sides.
  await restore(none);
  request = await ask();
  await request.answer(mono(whole, 120, { truncated: true, clamped: true, stereo: true, right: Uint32Array.from(whole) }));
  await play(21);
  for (const shown of ['left', 'right'] as const) {
    await show(shown);
    const said = `Cut to its first 200 ms. ${limit} Stereo, one level.`;
    expect(status()).toBe(`L: ${said}`);
    expect(screen.getByLabelText(/^Cabinet status: /).accessibility.label).toBe(`Cabinet status: Left: ${said}`);
  }
  await restore(apart(whole, 10, whole, 10));
  // The side it was for is the left's no more.
  request = await ask('right');
  await act(() => ir.link(true));
  await play(21);
  await request.answer(mono(b, 20));
  expect([name(), status()]).toEqual([long, changed]);
});

test('both_cabinets_are_reachable', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await both();
  /** Tab from the mode of the graphic EQ, on to the CAB switch. */
  const stops = async () => {
    await act(() => screen.getByRole('radio', { name: /^In$/, checked: true }).focus());
    const found: string[] = [];
    while (focused() !== 'togglebutton Cab') {
      await user.tab();
      found.push(focused()!);
      expect(found.length).toBeLessThan(20);
    }
    return found.slice(found.findIndex(stop => /cabinet|IR|^Cabinet side/.test(stop)), -1);
  };
  const tabTo = async (stop: string) => {
    while (focused() !== stop) await user.tab();
  };
  const [clear, load, level, link] =
    ['button Use built-in cabinet', 'button Load IR', 'adjustable IR level', 'togglebutton Link cabinets'];
  expect(await stops()).toEqual([load, link]);
  expect(await stops()).toEqual([load, link]);

  await tabTo(load);
  await user.keyboard('{Enter}');
  expect(requests.at(-1)).toMatchObject({ side: 'left', linked: true });
  await act(async () => { requests.at(-1)!.resolve(mono(a, 10)); });
  expect(session()).toEqual(linked(a, 10));
  expect(focused()).toBe(load);
  expect(await stops()).toEqual([clear, load, level, link]);

  // Apart: each side by the arrows, and what is done is done to that side.
  await tabTo(link);
  await user.keyboard(' ');
  expect(session()).toEqual(apart(a, 10, a, 10));
  expect(focused()).toBe(link);
  expect(await stops()).toEqual(['Cabinet side L', clear, load, level, link]);
  await tabTo('Cabinet side L');
  await user.keyboard('{ArrowRight}');
  expect(focused()).toBe('Cabinet side R');
  expect(await stops()).toEqual(['Cabinet side R', clear, load, level, link]);
  await tabTo(load);
  await user.keyboard('{Enter}');
  expect(requests.at(-1)).toMatchObject({ side: 'right', linked: false });
  await act(async () => { requests.at(-1)!.resolve(mono(b, 20)); });
  expect(session()).toEqual(apart(a, 10, b, 20));
  // Both names, without going there.
  expect(screen.getByRole('radio', { name: 'L', checked: false }).accessibility.hint).toBe('Left cabinet: Amber');
  expect(screen.getByRole('radio', { name: 'R', checked: true }).accessibility.hint).toBe('Right cabinet: Bright');
  // The right one is there to be changed with Double off as well.
  await act(() => testParameters.set('double', false));
  await tabTo(level);
  await user.keyboard('{Delete}');
  expect(session()).toEqual(apart(a, 10, b, 0));
  await tabTo(clear);
  await user.keyboard('{Enter}');
  expect(session()).toEqual(apart(a, 10, [], 0));
  expect(focused()).toBe(load);

  // A pair has one level, from either side.
  await restore(pair(a, b, -35));
  for (const arrow of ['{ArrowLeft}', '{ArrowRight}']) {
    await tabTo(arrow === '{ArrowLeft}' ? 'Cabinet side R' : 'Cabinet side L');
    await user.keyboard(arrow);
    expect(await stops()).toHaveLength(5);
    await tabTo(level);
    expect(focusedNode()!.accessibility).toMatchObject({ value: { text: '-3.5 dB' }, hint: 'Both cabinets. Delete for 0 dB.' });
  }
});

test('trim_is_accessible_only_for_a_response', async () => {
  clock();
  await render(<App />);
  const user = userEvent.setup();
  const there = () => screen.queryByRole('adjustable', { name: 'IR level' });
  expect(there()).toBeNull();
  for (const [cabinets, side, text, hint] of [
    [linked(a, -35), 'left', '-3.5 dB', 'Both cabinets'],
    [apart(a, -35, b, 20), 'left', '-3.5 dB', 'Left cabinet'],
    [apart(a, -35, b, 20), 'right', '2.0 dB', 'Right cabinet'],
    [pair(a, b, 120), 'right', '12.0 dB', 'Both cabinets'],
    // Out of range, it plays as 0.
    [linked(a, 3000), 'left', '0.0 dB', 'Both cabinets'],
  ] as const) {
    await restore(cabinets);
    if (!cabinets.irLinked) await show(side);
    expect(there()!.accessibility).toMatchObject({ value: { min: -36, max: 12, text }, hint: `${hint}. Delete for 0 dB.` });
  }
  await restore(apart(a, 10, [], 0));
  await show('left');
  expect(there()).not.toBeNull();
  await show('right');
  expect(there()).toBeNull();

  // By the keys to its ends and to 0 dB, with the focus where it was.
  await restore(linked(a, -35));
  await act(() => level().focus());
  for (const [key, trim] of [['{Home}', -360], ['{End}', 120], ['{Backspace}', 0]] as const) {
    await user.keyboard(key);
    await advanceTime(300);
    expect(state.irLeftTrim.get()).toBe(trim);
  }
  expect(focused()).toBe('adjustable IR level');
});

test('the focus stays on the strip when its control goes', async () => {
  await render(<App />);
  const user = userEvent.setup();
  const undo = '{Control>}z{/Control}';
  const focus = (role: 'button' | 'adjustable' | 'radio', name: string) => act(() => {
    (role === 'radio' ? within(screen.getByRole('radiogroup', { name: 'Cabinet side' })) : screen)
      .getByRole(role, { name, exact: true }).focus();
  });
  const load = 'button Load IR';
  for (const [why, before, leave, left] of [
    ['clear', none, async () => {
      await restore(linked(a, 10));
      await focus('button', 'Use built-in cabinet');
      await user.keyboard('{Enter}');
    }, load],
    ['undo of a load', none, async () => {
      await (await ask()).answer(mono(a, 10));
      await focus('adjustable', 'IR level');
      await user.keyboard(undo);
    }, load],
    ['undo of an unlink', linked(a, 10), async () => {
      await act(() => ir.link(false));
      await focus('radio', 'L');
      await user.keyboard(undo);
    }, load],
    ['a restore', apart(a, 10, b, 20), async () => {
      await focus('radio', 'L');
      await restore(none);
    }, load],
    // Not taken from anything else, nor from a control that stays.
    ['clear, with the focus elsewhere', none, async () => {
      await restore(linked(a, 10));
      await act(() => screen.getByRole('button', { name: 'Reset' }).focus());
      await act(() => ir.clear('left'));
    }, 'button Reset'],
    ['cancel', none, async () => {
      const request = await ask();
      await focus('button', 'Load IR');
      await request.answer(cancelled);
    }, load],
    ['another response', linked(b, 0), async () => {
      await restore(linked(a, 10));
      await focus('adjustable', 'IR level');
      await restore(linked(b, 0));
    }, 'adjustable IR level'],
  ] as const) {
    await restore(before);
    await leave();
    expect(session(), why).toEqual(why === 'cancel' ? none : why === 'a restore' ? none : before);
    expect(focused(), why).toBe(left);
  }
});

test('announcements_follow_transitions', async () => {
  clock();
  let renders = 0;
  await render(<Profiler id="editor" onRender={() => { renders += 1; }}><App /></Profiler>);
  await both();
  const spoken = () => testView.announcements().map(({ message }) => message);
  let before = spoken().length;
  /** What was said since, once everything has settled, and nothing more after that. */
  const said = async () => {
    await advanceTime(1000);
    const now = spoken().slice(before);
    before = spoken().length;
    await advanceTime(5000);
    expect(spoken()).toHaveLength(before);
    return now;
  };
  expect(await said()).toEqual([]);

  // A file: the wait for it, then its name once it plays, and none of the moments between.
  const request = await ask();
  expect(await said()).toEqual([waiting]);
  await request.answer(mono(a, 10, { truncated: true }));
  await play(0, 0, unready);
  await advanceTime(20);
  await play(11, 11, fading);
  await advanceTime(20);
  await play(11);
  expect(await said()).toEqual(['Both cabinets: Amber. Cut to its first 200 ms.']);

  // Every block says the same again: nobody is told, and nothing is drawn.
  renders = 0;
  for (let i = 0; i < 100; i++) await play(11);
  expect(renders).toBe(0);
  expect(await said()).toEqual([]);

  // What lasts is said once, however often the processing repeats it.
  await restore(linked(b, 10));
  for (let i = 0; i < 100; i++) { await play(11, 11, unready); await advanceTime(16); }
  expect(await said()).toEqual(['Both cabinets: Bright. The last one still plays.']);
  await restore(linked(c, 10));
  for (let i = 0; i < 100; i++) { await play(0, 0, broken); await advanceTime(16); }
  expect(await said()).toEqual(['Both cabinets: Combo. Damaged, the built-in plays.']);
  await play(13);
  expect(await said()).toEqual([]);

  // A refusal alone: the name is what it was. The other side by its name.
  await (await ask()).answer(refused('This is not a file.'));
  expect(await said()).toEqual(['This is not a file.']);
  await act(() => ir.link(false));
  await play(13);
  await said();
  await show('right');
  expect(await said()).toEqual(['Right cabinet: Combo.']);
  await act(() => testParameters.set('double', false));
  expect(await said()).toEqual(['Right not heard: Double is off.']);
  // Off and on again at once is as it was.
  await act(() => testParameters.set('cab', false));
  await advanceTime(20);
  await act(() => testParameters.set('cab', true));
  expect(await said()).toEqual([]);
});
