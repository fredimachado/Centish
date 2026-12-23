import { mockNative, render, testHost } from '@soundor/testing-library/react';
import { history } from 'soundor:history';
import { state } from 'soundor:state';
import { beforeEach, expect, test, vi } from 'vitest';
import { App } from '../app';
import * as ir from '../ir';

// The editor tells the controller what to prepare kernels for: the state it
// holds, at the host's sample rate, which a browser's controller has from nobody else.

const syncIrs = vi.fn();
const told = () => syncIrs.mock.calls.splice(0).map(([rate]) => rate as number);
/** Lets what is queued for the end of the current change happen. */
const settle = () => Promise.resolve();

beforeEach(() => {
  syncIrs.mockClear();
  mockNative('syncIrs', syncIrs);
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
