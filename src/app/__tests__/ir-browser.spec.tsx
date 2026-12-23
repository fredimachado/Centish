import { act, advanceTime, mockNative, render, screen } from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import type { IrResult, IrSide } from 'soundor:native';
import { state } from 'soundor:state';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { App } from '../app';
import * as ir from '../ir';

// How a page asks for a file, on a stand-in for its document: what a real one
// does with the file window is in e2e/web/ir.spec.ts, in three browsers.

vi.mock('soundor:host', async original => {
  const host = await original<typeof import('soundor:host')>();
  return { ...host, environment: { ...host.environment, format: 'web' } };
});

interface FakeFile { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }

/** A file input. Like a browser's, it opens no window unless it is a file's and clicked. */
class Input {
  type = 'text';
  accept = '';
  hidden = false;
  files: FakeFile[] = [];
  opened = false;
  listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: () => void) { this.listeners.get(type)?.delete(listener); }
  click() {
    if (refusal) throw refusal;
    this.opened = this.type === 'file';
  }
  remove() { attached.delete(this); }
  tell(type: string) { return act(async () => { for (const listener of [...this.listeners.get(type) ?? []]) listener(); }); }
  pick(file: FakeFile) { this.files = [file]; return this.tell('change'); }
}
const attached = new Set<Input>();
let refusal: Error | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  attached.clear();
  refusal = undefined;
  vi.stubGlobal('document', {
    createElement: () => new Input(),
    body: { append: (input: Input) => attached.add(input) },
  });
  onTestFinished(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
});

/** The words of a response whose name is one letter. */
const words = (letter: string) => [1, 48000, letter.charCodeAt(0), 1, letter.charCodeAt(0), 7];
const decoded = (letter: string): IrResult => ({
  loaded: true, state: Uint32Array.from(words(letter)), right: new Uint32Array(), stereo: false,
  trim: 0, truncated: false, clamped: false, error: '',
});

/** Presses Load, and returns the window it opened. */
async function open(side: IrSide = 'left') {
  await act(() => { void ir.load(side); });
  expect(attached.size).toBe(1);
  const [input] = attached;
  expect(input!.opened).toBe(true);
  return input!;
}
/** A file that is read when the test says so. */
function held(name: string, size = 100) {
  let answer!: { resolve(bytes: ArrayBuffer): void; reject(error: Error): void };
  const bytes = new Promise<ArrayBuffer>((resolve, reject) => { answer = { resolve, reject }; });
  const file = { name, size, arrayBuffer: vi.fn(() => bytes) };
  return {
    file,
    read: (length = size) => act(async () => { answer.resolve(new ArrayBuffer(length)); }),
    fail: () => act(async () => { answer.reject(new Error('C:\\private\\path')); }),
  };
}
type Node = ReturnType<typeof screen.getByLabelText>;
const text = (node: Node | null): string => node ? node.text + node.kids.map(text).join('') : '';
/** The name in the strip, and all there is on the small line under it. */
const strip = () => [text(screen.getByLabelText(/^Both cabinets: /)), text(screen.queryByLabelText(/^Cabinet status: /))];
const builtIn = 'Built-in cabinet';
const reading = 'Waiting for the file…';
/** What a response is to the strip where there is no audio. */
const silent = 'Waiting for audio.';
const loadIr = vi.fn((_side: IrSide, _linked: boolean, name: string, _wav: Uint8Array) => Promise.resolve(decoded(name)));
beforeEach(() => {
  loadIr.mockClear();
  mockNative('loadIr', loadIr);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => { warn.mockRestore(); });
});

test('browser_rejects_without_reading_oversize', async () => {
  await render(<App />);
  const limit = 16 * 1024 * 1024;
  const large = held('Large.wav', limit + 1);
  await (await open()).pick(large.file);
  expect(large.file.arrayBuffer).not.toHaveBeenCalled();
  expect(strip()).toEqual([builtIn, 'This file is too large for an impulse response.']);

  // Longer or shorter by the time it is read, or not to be read at all.
  for (const end of [
    (file: ReturnType<typeof held>) => file.read(limit + 1),
    (file: ReturnType<typeof held>) => file.read(99),
    (file: ReturnType<typeof held>) => file.fail(),
  ]) {
    const file = held('Other.wav');
    await (await open()).pick(file.file);
    await end(file);
    expect(strip()).toEqual([builtIn, 'The file could not be loaded.']);
  }
  expect(loadIr).not.toHaveBeenCalled();
  expect(history.canUndo()).toBe(false);

  const largest = held('L.wav', limit);
  await (await open()).pick(largest.file);
  await largest.read();
  expect(loadIr.mock.calls.map(([side, linked, name, wav]) => [side, linked, name, wav.length]))
    .toEqual([['left', true, 'L', limit]]);
  expect(strip()).toEqual(['L', silent]);
});

test('browser_loading_cannot_stick', async () => {
  await render(<App />);
  const slow = 'The file took too long to load.';
  // Choosing takes as long as it takes. Then a file has 30 seconds.
  let input = await open();
  await advanceTime(120_000);
  let file = held('A.wav');
  await input.pick(file.file);
  await advanceTime(29_999);
  expect(strip()).toEqual([builtIn, reading]);
  await advanceTime(1);
  expect(strip()).toEqual([builtIn, slow]);
  // What comes of it after that is not even decoded.
  await file.read();
  expect(loadIr).not.toHaveBeenCalled();
  expect(strip()).toEqual([builtIn, slow]);
  expect(state.irLeft.get()).toEqual([]);

  // Its decoding is of the same 30 seconds.
  let decode!: (result: IrResult) => void;
  loadIr.mockImplementationOnce(() => new Promise(resolve => { decode = resolve; }));
  file = held('B.wav');
  await (await open()).pick(file.file);
  await advanceTime(20_000);
  await file.read();
  await advanceTime(10_000);
  expect(strip()).toEqual([builtIn, slow]);
  await act(() => { decode(decoded('B')); });
  expect(state.irLeft.get()).toEqual([]);
  expect(history.canUndo()).toBe(false);

  // An older file's time is up while the newer one is read, which is told nothing of it.
  const older = held('C.wav');
  await (await open()).pick(older.file);
  await advanceTime(20_000);
  const newer = held('D.wav');
  input = await open();
  await input.pick(newer.file);
  await advanceTime(10_000);
  expect(strip()).toEqual([builtIn, reading]);
  await advanceTime(10_000);
  await newer.read();
  expect(state.irLeft.get()).toEqual(words('D'));
  expect(strip()).toEqual(['D', silent]);
  // Its own time ended with it.
  await advanceTime(60_000);
  await older.read();
  expect(strip()).toEqual(['D', silent]);
  expect(vi.getTimerCount()).toBe(0);

  // One that fails is over at once, and the next Load is as good as the first.
  loadIr.mockRejectedValueOnce(new Error('C:\\private\\path'));
  file = held('E.wav');
  await (await open()).pick(file.file);
  await file.read();
  expect(strip()).toEqual(['D', `The file could not be loaded. ${silent}`]);
  file = held('F.wav');
  await (await open()).pick(file.file);
  await file.read();
  expect(strip()).toEqual(['F', silent]);
});

test('a file window ends with what it was opened for', async () => {
  const editor = await render(<App />);
  const listeners = (input: Input) => [...input.listeners.values()].reduce((sum, set) => sum + set.size, 0);
  // Its own end, an empty choice, a refusal, a newer one, and the editor's end leave nothing behind.
  let input = await open();
  expect(input).toMatchObject({ accept: '.wav,audio/wav', hidden: true });
  await input.tell('cancel');
  expect([attached.size, listeners(input)]).toEqual([0, 0]);
  input = await open();
  await input.tell('change');
  expect([attached.size, listeners(input)]).toEqual([0, 0]);
  expect(strip()).toEqual([builtIn, '']);

  refusal = new Error('not allowed');
  await act(() => ir.load('left'));
  expect(attached.size).toBe(0);
  expect(strip()).toEqual([builtIn, 'The browser did not open its file window.']);
  refusal = undefined;

  const older = await open();
  const newer = await open();
  expect(attached).toEqual(new Set([newer]));
  expect(listeners(older)).toBe(0);
  const late = held('A.wav');
  await older.pick(late.file);
  expect(late.file.arrayBuffer).not.toHaveBeenCalled();
  // The older one's end left the newer one's window alone.
  const file = held('B.wav');
  await newer.pick(file.file);
  await file.read();
  expect(state.irLeft.get()).toEqual(words('B'));

  // The cabinets change while it is open: what is chosen then is not dropped without a word.
  input = await open();
  await act(() => { ir.clear('left'); });
  const discarded = held('C.wav');
  await input.pick(discarded.file);
  await discarded.read();
  expect(state.irLeft.get()).toEqual([]);
  expect(strip()).toEqual([builtIn, 'The file was not loaded: the cabinets changed meanwhile.']);

  input = await open();
  await editor.unmount();
  expect([attached.size, listeners(input)]).toEqual([0, 0]);
});

test('the strip waits for a file only while it is read', async () => {
  const editor = await render(<App />);
  const failed = 'The file could not be loaded.';
  const slow = 'The file took too long to load.';
  // However the reading ends, the waiting does, and only what there is to say of it stays.
  for (const [end, said] of [
    [(file: ReturnType<typeof held>) => file.fail(), failed],
    [(file: ReturnType<typeof held>) => file.read(99), failed],
    [() => advanceTime(31_000), slow],
    // Another file is asked for, and never chosen.
    [async () => {
      const input = await open();
      expect(strip()).toEqual([builtIn, '']);
      await input.tell('cancel');
    }, ''],
    // The cabinets change.
    [() => act(() => { history.undo(); }), ''],
    [() => act(() => { ir.clear('left'); }), ''],
  ] as const) {
    await act(() => { state.irLeftTrim.set(state.irLeftTrim.get() - 10, { history: { label: 'Any' } }); });
    const input = await open();
    expect(strip()).toEqual([builtIn, '']);
    const file = held('A.wav');
    await input.pick(file.file);
    expect(strip()).toEqual([builtIn, reading]);
    await end(file);
    expect(strip(), end.toString()).toEqual([builtIn, said]);
  }

  const file = held('B.wav');
  await (await open()).pick(file.file);
  expect(strip()).toEqual([builtIn, reading]);
  await editor.unmount();
  await render(<App />);
  expect(strip()).toEqual([builtIn, '']);
  await file.read();
  expect(strip()).toEqual([builtIn, '']);
  expect(state.irLeft.get()).toEqual([]);
});
