import {
  act, advanceTime, fireEvent, mockNative, render, screen, testHost, testParameters, testPresets, testState, userEvent,
} from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import type { IrResult, IrSide } from 'soundor:native';
import { parameters } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state } from 'soundor:state';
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
/** What the strip says of the side it shows. */
const line = () => {
  type Node = ReturnType<typeof screen.getByLabelText>;
  const text = (node: Node): string => node.text + node.kids.map(text).join('');
  return text(screen.getByLabelText('Impulse response'));
};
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
    expect(line()).toBe('Combo');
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
  // It is about the left side, and goes with the next change of it.
  await user.click(screen.getByRole('button', { name: 'Cabinet side: left' }));
  expect(line()).toBe('Built-in cabinet');
  await user.click(screen.getByRole('button', { name: 'Cabinet side: right' }));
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
    expect(line()).toBe('Amber');
    await older.answer(mono(c, 30));
    expect(line()).toBe(overtaken);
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
      'Turned up fully: may still be quieter than the built-in.'],
    [none, 'left', mono(c, -360, { clamped: true }), linked(c, -360),
      'Turned down fully: may still be louder than the built-in.'],
    [apart(a, 10, b, 20), 'right', { ...leftOnly, truncated: true, trim: 120, clamped: true }, apart(a, 10, c, 120),
      `Cut to its first 200 ms. ${channel} Turned up fully: may still be quieter than the built-in.`],
  ] as const) {
    await restore(before);
    if (side === 'right') await userEvent.setup().click(screen.getByRole('button', { name: 'Cabinet side: left' }));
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
    if (side === 'right') await userEvent.setup().click(screen.getByRole('button', { name: 'Cabinet side: right' }));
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
  const press = (name: string) => () => user.click(screen.getByRole('button', { name, exact: true }));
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
    if (!before.irLinked) await userEvent.setup().click(screen.getByRole('button', { name: 'Cabinet side: left' }));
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
    if (!before.irLinked) await userEvent.setup().click(screen.getByRole('button', { name: 'Cabinet side: right' }));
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
  await user.click(screen.getByRole('button', { name: 'Cabinet side: left' }));
  expect(level().accessibility.value?.text).toBe('2.0 dB');
  await restore(apart(a, -35, [], 0));
  expect(screen.queryByRole('adjustable', { name: 'IR level' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Cabinet side: right' }));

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
  await user.click(screen.getByRole('button', { name: 'Cabinet side: left' }));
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
      await user.click(screen.getByRole('button', { name: press, exact: true }));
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
  await user.click(screen.getByRole('button', { name: 'Cabinet side: left' }));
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
