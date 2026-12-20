import { Plot } from '@soundor/components';
import { advanceTime, fireEvent, render, screen, testParameters, testState, userEvent, within } from '@soundor/testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { history } from 'soundor:history';
import { parameters as p } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state } from 'soundor:state';
import { expect, onTestFinished, test, vi } from 'vitest';

import { App } from '../app';
import * as inputEq from '../input-eq';
import { createBandController, type BandParameter } from '../input-eq-panel';
import { inputSides, type SelectedInput } from '../input-sides';

function nextQ(input: SelectedInput, fraction: number) {
  return input.inEqQ.fromNormalized(Math.max(0, Math.min(1, input.inEqQ.toNormalized(input.inEqQ.get()) + fraction)));
}

function unrelatedToQ(input: SelectedInput) {
  return Object.fromEntries(Object.entries(p).filter(([id]) => id !== input.inEqQ.info.id).map(([id, parameter]) => [id, parameter.get()]));
}

test('marker wheel adjusts only the selected Q like its knob', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />); const user = userEvent.setup(); await openInput(user);
  for (const side of ['left', 'right'] as const) {
    await user.click(screen.getByRole('radio', { name: side === 'left' ? 'L' : 'R', exact: true }));
    const input = inputSides[side], suffix = side === 'left' ? '' : ' R';
    for (const deltaY of [-10, 10]) {
      testParameters.set(input.inEqQ.info.id, 1.5);
      const unrelated = unrelatedToQ(input), expected = nextQ(input, deltaY < 0 ? 0.01 : -0.01);
      await user.wheel(screen.getByRole('adjustable', { name: `Input EQ band${suffix}`, exact: true }), { deltaY });
      expect(input.inEqQ.get()).toBeCloseTo(expected, 5);
      const markerQ = input.inEqQ.get();
      expect(unrelatedToQ(input)).toEqual(unrelated);
      await advanceTime(250);
      testParameters.set(input.inEqQ.info.id, 1.5);
      await user.wheel(screen.getByRole('adjustable', { name: `EQ Q${suffix}`, exact: true }), { deltaY });
      expect(input.inEqQ.get()).toBeCloseTo(markerQ, 5);
      await advanceTime(250);
    }
  }
});

test('marker wheel uses normalized fine steps and clamps at the endpoints', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />); const user = userEvent.setup(); await openInput(user);
  for (const side of ['left', 'right'] as const) {
    await user.click(screen.getByRole('radio', { name: side === 'left' ? 'L' : 'R', exact: true }));
    const input = inputSides[side], suffix = side === 'left' ? '' : ' R';
    const marker = screen.getByRole('adjustable', { name: `Input EQ band${suffix}`, exact: true });
    const knob = screen.getByRole('adjustable', { name: `EQ Q${suffix}`, exact: true });
    for (const shiftKey of [false, true]) for (const deltaY of [-1, -1000, 1, 1000]) {
      testParameters.set(input.inEqQ.info.id, 1.5);
      const expected = nextQ(input, -Math.sign(deltaY) * (shiftKey ? 0.001 : 0.01));
      fireEvent(marker, 'wheel', { deltaY, shiftKey });
      expect(input.inEqQ.get()).toBeCloseTo(expected, 5);
      await advanceTime(250);
      testParameters.set(input.inEqQ.info.id, 1.5);
      fireEvent(knob, 'wheel', { deltaY, shiftKey });
      expect(input.inEqQ.get()).toBeCloseTo(expected, 5);
      await advanceTime(250);
    }
    for (const normalized of [0, 0.9995, 1, 0.0005]) {
      testParameters.set(input.inEqQ.info.id, input.inEqQ.fromNormalized(normalized));
      const deltaY = normalized > 0.5 ? -1000 : 1000;
      fireEvent(marker, 'wheel', { deltaY });
      expect(input.inEqQ.get()).toBe(input.inEqQ.fromNormalized(normalized > 0.5 ? 1 : 0));
      await advanceTime(250);
    }
  }
});

test('marker wheel prefers vertical motion and ignores zero', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />); const user = userEvent.setup(); await openInput(user);
  const marker = bandMarker(), input = inputSides.left;
  testParameters.set('inEqQ', 1.5); history.clear();
  const snapshot = history.snapshot();
  const zero = fireEvent(marker, 'wheel', { deltaX: 0, deltaY: 0 });
  expect(zero.defaultPrevented).toBe(false);
  await advanceTime(300);
  expect(input.inEqQ.get()).toBe(1.5); expect(history.snapshot()).toEqual(snapshot);
  for (const [deltaX, deltaY, direction] of [[10, -1, 1], [-10, 1, -1], [-10, 0, 1], [10, 0, -1]] as const) {
    const expected = nextQ(input, direction * 0.01);
    const event = fireEvent(marker, 'wheel', { deltaX, deltaY });
    expect(event.defaultPrevented).toBe(true);
    expect(input.inEqQ.get()).toBeCloseTo(expected, 5);
    await advanceTime(250);
  }
});

test('marker wheel produces one undo step per gesture', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />); const user = userEvent.setup(); await openInput(user);
  for (const side of ['left', 'right'] as const) {
    await user.click(screen.getByRole('radio', { name: side === 'left' ? 'L' : 'R', exact: true }));
    const input = inputSides[side], suffix = side === 'left' ? '' : ' R';
    for (const name of [`Input EQ band${suffix}`, `EQ Q${suffix}`]) {
      testParameters.set(input.inEqQ.info.id, 1.5); history.clear();
      const target = screen.getByRole('adjustable', { name, exact: true });
      for (let index = 0; index < 3; index++) {
        await user.wheel(target, { deltaY: -10 });
        await advanceTime(index === 2 ? 249 : 200);
        expect(() => history.transaction('Q gesture probe', () => input.inEqQ.set(input.inEqQ.get()))).toThrow('belongs to a History gesture');
        expect(history.canUndo()).toBe(false);
      }
      const final = input.inEqQ.get();
      expect(final).toBeGreaterThan(1.5);
      await advanceTime(1);
      expect(() => history.transaction('Q gesture probe', () => input.inEqQ.set(input.inEqQ.get()))).not.toThrow();

      history.undo(); expect(input.inEqQ.get()).toBe(1.5); expect(history.canUndo()).toBe(false);
      history.redo(); expect(input.inEqQ.get()).toBe(final);
      await user.wheel(target, { deltaY: 10 }); await advanceTime(250);
      history.undo(); expect(input.inEqQ.get()).toBe(final); expect(history.canUndo()).toBe(true);
      history.undo(); expect(input.inEqQ.get()).toBe(1.5); expect(history.canUndo()).toBe(false);
    }
  }
});

test('marker wheel edits stored Q while EQ is off', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  const lines = observeMountedLines(); await render(<App />);
  const user = userEvent.setup(); await openInput(user); seedResponses();
  for (const side of ['left', 'right'] as const) for (const double of [false, true]) {
    await user.click(screen.getByRole('radio', { name: side === 'left' ? 'L' : 'R', exact: true }));
    testParameters.set('double', double);
    const input = inputSides[side]; testParameters.set(input.inEq.info.id, false);
    const unrelated = unrelatedToQ(input), other = lines.otherLine().points, expected = nextQ(input, 0.01);
    await user.wheel(screen.getByRole('adjustable', { name: side === 'left' ? 'Input EQ band' : 'Input EQ band R', exact: true }), { deltaY: -1 });
    expect(input.inEqQ.get()).toBeCloseTo(expected, 5); expect(unrelatedToQ(input)).toEqual(unrelated);
    expect(lines.selectedLine().points).toEqual(FLAT_LINE); expect(lines.otherLine().points).toBe(other);
    await advanceTime(250); testParameters.set(input.inEq.info.id, true);
    expectResponse(lines.selectedLine(), input);
  }
});

test('changing Input side closes the old Q wheel gesture', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />); const user = userEvent.setup(); await openInput(user);
  for (const pageChange of [false, true]) {
    fireEvent.click(screen.getByRole('radio', { name: 'L', exact: true }));
    testParameters.set('inEqQ', 1.5); testParameters.set('rightInEqQ', 2); history.clear();
    fireEvent(bandMarker(), 'wheel', { deltaY: -10 }); const left = p.inEqQ.get();
    expect(left).toBeGreaterThan(1.5);
    fireEvent.click(pageChange ? pageRadio('Amp') : screen.getByRole('radio', { name: 'R', exact: true }));
    expect(() => history.transaction('Closure probe', () => p.inEqQ.set(left))).not.toThrow();
    expect(history.canUndo()).toBe(true);
    if (pageChange) { fireEvent.click(pageRadio('Input')); fireEvent.click(screen.getByRole('radio', { name: 'R', exact: true })); }
    fireEvent(screen.getByRole('adjustable', { name: 'Input EQ band R', exact: true }), 'wheel', { deltaY: 10 });
    const right = p.rightInEqQ.get(); expect(right).toBeLessThan(2);
    fireEvent.click(pageChange ? pageRadio('Amp') : screen.getByRole('radio', { name: 'L', exact: true }));
    await advanceTime(1000); expect(p.inEqQ.get()).toBe(left); expect(p.rightInEqQ.get()).toBe(right);
    history.undo(); expect(p.rightInEqQ.get()).toBe(2); expect(p.inEqQ.get()).toBe(left);
    history.undo(); expect(p.inEqQ.get()).toBe(1.5); expect(history.canUndo()).toBe(false);
    if (pageChange) fireEvent.click(pageRadio('Input'));
  }
});

test('wheel outside the selected marker leaves Q alone', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  await render(<App />); const user = userEvent.setup(); await openInput(user); seedResponses(); history.clear();
  const values = unrelatedToQ(inputSides.left), q = p.inEqQ.get(), snapshot = history.snapshot();
  const plot = screen.getByRole('image', { name: 'Input EQ response', exact: true });
  for (const point of [{ clientX: 10, clientY: 10 }, { clientX: 100, clientY: 100 }]) {
    const event = fireEvent(plot, 'wheel', { ...point, deltaY: -10 });
    expect(event.defaultPrevented).toBe(false);
  }
  await advanceTime(300);
  expect(p.inEqQ.get()).toBe(q); expect(unrelatedToQ(inputSides.left)).toEqual(values);
  expect(history.snapshot()).toEqual(snapshot);
});

function seedResponses() {
  for (const [id, value] of Object.entries({
    inEq: true, inEqType: 'lowShelf', inEqFreq: 800, inEqQ: 1.4, inEqGain: 6,
    inLowCut: 50, inHighCut: 16000, definition: -3,
    rightInEq: true, rightInEqType: 'highShelf', rightInEqFreq: 4200, rightInEqQ: 2,
    rightInEqGain: -6, rightInLowCut: 160, rightInHighCut: 7000, rightDefinition: 4,
  })) testParameters.set(id, value);
}

function expectResponse(line: ObservedResponse, input: SelectedInput) {
  if (input.inEq.get()) expectActiveLineMatches(line.points, currentEqSettings(input));
  else expect(line.points).toEqual(FLAT_LINE);
}

function expectLayers(lines: ReturnType<typeof observeMountedLines>, selected: SelectedInput, other: SelectedInput) {
  expect(lines.count()).toBe(2);
  expect(lines.otherLine().opacity).toBe(0.25);
  expect(lines.otherLine().hideInReadout).toBe(true);
  expect(lines.selectedLine().hideInReadout).toBe(false);
  expect(lines.selectedLine().opacity).toBeGreaterThan(0.25);
  expectResponse(lines.otherLine(), other);
  expectResponse(lines.selectedLine(), selected);
}

test('the other Input response is a faint line behind the selected response', async () => {
  const lines = observeMountedLines(); await render(<App />);
  expect(lines.count()).toBe(0);
  const user = userEvent.setup(); await openInput(user); seedResponses();
  expectLayers(lines, inputSides.left, inputSides.right);
  const foreground = lines.selectedLine().points;
  const background = lines.otherLine().points;
  expect(foreground).not.toEqual(background);
  await user.click(screen.getByRole('radio', { name: 'R', exact: true }));
  expectLayers(lines, inputSides.right, inputSides.left);
  expect(lines.selectedLine().points).toEqual(background);
  expect(lines.otherLine().points).toEqual(foreground);
  expect(screen.getAllByRole('adjustable', { name: /Input EQ band/ })).toHaveLength(1);
  await user.click(pageRadio('Amp')); expect(lines.count()).toBe(0);
});

test('both responses follow their own live settings and enables', async () => {
  const lines = observeMountedLines();
  const calculate = vi.spyOn(inputEq, 'responsePoints'); onTestFinished(() => calculate.mockRestore());
  await render(<App />); const user = userEvent.setup(); await openInput(user); seedResponses();
  for (const side of ['left', 'right'] as const) {
    await user.click(screen.getByRole('radio', { name: side === 'left' ? 'L' : 'R', exact: true }));
    const selected = inputSides[side], other = inputSides[side === 'left' ? 'right' : 'left'];
    for (const leftOn of [false, true]) for (const rightOn of [false, true]) {
      testParameters.set('inEq', leftOn); testParameters.set('rightInEq', rightOn);
      expectLayers(lines, selected, other);
    }
    const selectedPoints = lines.selectedLine().points;
    const marker = screen.getByRole('adjustable', { name: side === 'left' ? 'Input EQ band' : 'Input EQ band R', exact: true });
    const description = marker.accessibility.value?.text;
    for (const [parameter, value] of [
      [other.inEqType, 'peaking'], [other.inEqFreq, 1300], [other.inEqQ, 0.8], [other.inEqGain, 4],
      [other.inLowCut, 20], [other.inLowCut, 1000], [other.inHighCut, 20000], [other.inHighCut, 1000], [other.definition, 7],
    ] as const) {
      testParameters.set(parameter.info.id, value);
      expectLayers(lines, selected, other);
      expect(lines.selectedLine().points).toBe(selectedPoints);
      expect(marker.accessibility.value?.text).toBe(description);
    }
    testParameters.set(other.inEq.info.id, false); calculate.mockClear();
    testParameters.set(other.definition.info.id, -8);
    expect(calculate).not.toHaveBeenCalled();
    expectLayers(lines, selected, other);
  }
});

test('the faint response stays visible when Double is off', async () => {
  const lines = observeMountedLines(); await render(<App />);
  const user = userEvent.setup(); await openInput(user); seedResponses();
  for (const side of ['left', 'right'] as const) {
    await user.click(screen.getByRole('radio', { name: side === 'left' ? 'L' : 'R', exact: true }));
    const selected = inputSides[side], other = inputSides[side === 'left' ? 'right' : 'left'];
    const foreground = lines.selectedLine().points, background = lines.otherLine().points;
    for (const double of [true, false]) {
      testParameters.set('double', double);
      expectLayers(lines, selected, other);
      expect(lines.selectedLine().points).toBe(foreground);
      expect(lines.otherLine().points).toBe(background);
      expect(lines.selectedLine().color).not.toBe(lines.otherLine().color);
      expect(Boolean(screen.queryByText('Right input is inactive until Double is on.'))).toBe(!double);
    }
    testParameters.set('rightInEqGain', side === 'left' ? -4 : 3);
    expectLayers(lines, selected, other);
  }
});

test('the other response has no interaction or accessible control', async () => {
  const markers = new Set<symbol>();
  const OriginalMarker = Plot.Marker;
  const markerSpy = vi.spyOn(Plot, 'Marker').mockImplementation(function ObservedMarker(props) {
    const key = useRef(Symbol('marker')).current;
    useLayoutEffect(() => {
      markers.add(key);
      return () => { markers.delete(key); };
    }, [key]);
    return <OriginalMarker {...props} />;
  });
  onTestFinished(() => markerSpy.mockRestore());
  const lines = observeMountedLines(); await render(<App />);
  const user = userEvent.setup(); await openInput(user); seedResponses();
  expect(markers.size).toBe(1);
  expect(screen.getAllByRole('image', { name: /Input EQ response/ })).toHaveLength(1);
  expect(screen.getAllByRole('adjustable', { name: /Input EQ band/ })).toHaveLength(1);
  expect(lines.otherLine().hideInReadout).toBe(true);
  screen.getByRole('adjustable', { name: 'Definition', exact: true }).focus();
  await user.tab(); expect(bandMarker()).toHaveFocus();
  await user.tab({ shift: true }); expect(screen.getByRole('adjustable', { name: 'Definition', exact: true })).toHaveFocus();
  const values = () => Object.values(p).map(parameter => parameter.get());
  const before = values(); const undo = history.snapshot();
  const canvas = screen.getByRole('image', { name: 'Input EQ response', exact: true });
  fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, button: 0 });
  fireEvent.pointerUp(canvas, { clientX: 10, clientY: 10, button: 0 });
  expect(values()).toEqual(before); expect(history.snapshot()).toEqual(undo);
});

test('the two response layers survive copy recall and remount', async () => {
  const lines = observeMountedLines(); await render(<App />);
  const user = userEvent.setup(); await openInput(user); seedResponses();
  const check = () => expectLayers(lines, inputSides.left, inputSides.right);
  for (const name of ['Copy L to R', 'Copy R to L']) {
    await user.click(screen.getByRole('button', { name })); check();
    expect(lines.selectedLine().points).toEqual(lines.otherLine().points);
    await user.click(screen.getByRole('button', { name: 'Undo' })); check();
    await user.click(screen.getByRole('button', { name: 'Redo' })); check();
    testParameters.set('rightInEqGain', p.inEqGain.get() === -3 ? 5 : -3); check();
    expect(lines.selectedLine().points).not.toEqual(lines.otherLine().points);
  }
  const compare = screen.getByRole('radiogroup', { name: 'Compare A/B' });
  await user.click(within(compare).getByRole('radio', { name: 'B' })); check();
  testParameters.set('rightInEqGain', 9); check();
  await user.click(within(compare).getByRole('radio', { name: 'A' })); check();
  await user.click(screen.getByRole('button', { name: 'Next preset' })); check();
  await user.click(screen.getByRole('button', { name: 'Undo' })); check();
  await user.click(pageRadio('Amp')); expect(lines.count()).toBe(0);
  testParameters.set('rightDefinition', 8);
  await openInput(user); check(); testParameters.set('rightInEqFreq', 2500); check();
  await user.click(screen.getByRole('button', { name: 'Reset' })); check();
});

test('the selected response and band handle follow the selected Input', async () => {
  const lines = observeMountedLines();
  await render(<App />); const user = userEvent.setup(); await openInput(user);
  testParameters.set('inEq', true); testParameters.set('inEqGain', -4);
  testParameters.set('rightInEq', true); testParameters.set('rightInEqType', 'highShelf');
  testParameters.set('rightInEqFreq', 4000); testParameters.set('rightInEqGain', 6);
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.left));
  expectResponse(lines.otherLine(), inputSides.right);
  await user.click(screen.getByRole('radio', { name: 'R', exact: true }));
  const marker = screen.getByRole('adjustable', { name: 'Input EQ band R', exact: true });
  expect(marker.accessibility.value?.text).toBe('4000 Hz, 6.0 dB');
  expectActiveLineMatches(lines.selectedLine().points, { inEqType: 'highShelf', inEqFreq: 4000, inEqQ: p.rightInEqQ.get(), inEqGain: 6,
    inLowCut: 20, inHighCut: 20000, definition: 0 });
  expectResponse(lines.otherLine(), inputSides.left);
  const before = currentEqSettings(inputSides.left);
  await dragMarker(user, marker, 30, -20);
  expect(p.rightInEqFreq.get()).toBeGreaterThan(4000);
  expect(p.rightInEqGain.get()).toBeGreaterThan(6);
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.right));
  marker.focus(); await user.keyboard('{ArrowDown}'); await advanceTime(300);
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.right));
  expect(currentEqSettings(inputSides.left)).toEqual(before);
  expectResponse(lines.otherLine(), inputSides.left);
  testParameters.set('rightInEq', false);
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);
});

test('changing Input side closes the old band and control gestures', async () => {
  await render(<App />); const user = userEvent.setup(); await openInput(user);
  await dragMarker(user, bandMarker(), 30, -20, { end: 'none' });
  fireEvent.click(screen.getByRole('radio', { name: 'R', exact: true }));
  expect(p.inEqFreq.get()).toBe(1000); expect(p.inEqGain.get()).toBe(0);
  expect(() => history.transaction('Closed Left gesture', () => p.inEqFreq.set(900))).not.toThrow();
  const marker = screen.getByRole('adjustable', { name: 'Input EQ band R', exact: true });
  marker.focus(); await user.keyboard('{ArrowRight}');
  const moved = p.rightInEqFreq.get();
  fireEvent.click(screen.getByRole('radio', { name: 'L', exact: true }));
  await advanceTime(300);
  expect(p.rightInEqFreq.get()).toBe(moved); expect(p.inEqFreq.get()).toBe(900);
  expect(() => history.transaction('Closed Right gesture', () => p.rightInEqFreq.set(1200))).not.toThrow();
  const level = screen.getByRole('adjustable', { name: 'Boost Level', exact: true });
  await user.wheel(level, { deltaY: -1 });
  const boosted = p.boostLevel.get();
  fireEvent.click(screen.getByRole('radio', { name: 'R', exact: true }));
  await advanceTime(300);
  expect(p.boostLevel.get()).toBe(boosted); expect(p.rightBoostLevel.get()).toBe(12);
  expect(() => history.transaction('Closed Boost gesture', () => p.boostLevel.set(0))).not.toThrow();
});

type LinePoints = readonly (readonly [number, number])[];
type ObservedResponse = {
  readonly points: LinePoints | undefined;
  readonly opacity: number | undefined;
  readonly color: Parameters<typeof Plot.Line>[0]['color'];
  readonly hideInReadout: boolean;
};

const FLAT_LINE: LinePoints = [[20, 0], [20000, 0]];

function observeMountedLines() {
  const OriginalLine = Plot.Line;
  const mounted = new Map<symbol, ObservedResponse>();

  function ObservedLine(props: Parameters<typeof Plot.Line>[0]) {
    const id = useRef<symbol | null>(null);
    if (!id.current) id.current = Symbol('Plot.Line');
    const points = 'points' in props ? props.points : undefined;
    const observation = { points, opacity: props.opacity, color: props.color, hideInReadout: props.hideInReadout ?? false };
    useLayoutEffect(() => {
      const key = id.current!;
      mounted.set(key, observation);
      return () => { mounted.delete(key); };
    }, []);
    useLayoutEffect(() => {
      mounted.set(id.current!, observation);
    }, [points, props.opacity, props.color, props.hideInReadout]);
    return <OriginalLine {...props} />;
  }

  const spy = vi.spyOn(Plot, 'Line').mockImplementation(ObservedLine);
  onTestFinished(() => spy.mockRestore());

  return {
    count: () => mounted.size,
    otherLine: (): ObservedResponse => {
      expect(mounted.size).toBe(2);
      return [...mounted.values()][0]!;
    },
    selectedLine: (): ObservedResponse => {
      expect(mounted.size).toBe(2);
      return [...mounted.values()][1]!;
    },
  };
}

function currentEqSettings(input: SelectedInput): inputEq.InputEqValues {
  return {
    inEqType: input.inEqType.get(),
    inEqFreq: input.inEqFreq.get(),
    inEqQ: input.inEqQ.get(),
    inEqGain: input.inEqGain.get(),
    inLowCut: input.inLowCut.get(),
    inHighCut: input.inHighCut.get(),
    definition: input.definition.get(),
  };
}

function expectActiveLineMatches(
  points: readonly (readonly [number, number])[] | undefined,
  settings: inputEq.InputEqValues,
) {
  expect(points).toBeDefined();
  expect(points!.length).toBeGreaterThan(2);
  expect(points![0]?.[0]).toBe(20);
  expect(points!.at(-1)?.[0]).toBe(20000);
  expect(points!.some(([hz]) => hz === settings.inEqFreq)).toBe(true);
  for (const [hz, db] of points!) {
    expect(db).toBeCloseTo(inputEq.responseDb(settings, hz), 10);
  }
}

const lowerPanel = () => screen.getByRole('radiogroup', { name: 'Lower panel' });
const pageRadio = (name: 'Amp' | 'Input') => within(lowerPanel()).getByRole('radio', { name });
const typeGroup = () => screen.getByRole('radiogroup', { name: 'EQ Type' });
const bandMarker = () => screen.getByRole('adjustable', { name: 'Input EQ band' });

async function openInput(user: ReturnType<typeof userEvent.setup>) {
  await user.click(pageRadio('Input'));
}

function stubPlotBounds(marker: ReturnType<typeof bandMarker>) {
  const plotRoot = marker.parent;
  if (!plotRoot) throw new Error('Expected Plot root parent for band marker');
  Object.defineProperty(plotRoot, 'getBoundingClientRect', {
    value: () => ({ x: 0, y: 0, width: 328, height: 214 }),
    configurable: true,
  });
}

async function dragMarker(
  user: ReturnType<typeof userEvent.setup>,
  marker: ReturnType<typeof bandMarker>,
  deltaX: number,
  deltaY: number,
  { pointerId = 1, end = 'up' as 'up' | 'cancel' | 'escape' | 'none' } = {},
) {
  stubPlotBounds(marker);
  const startX = 200;
  const startY = 200;
  const stepX = deltaX === 0 ? startX : startX + Math.sign(deltaX) * 8;
  const stepY = deltaY === 0 ? startY : startY + Math.sign(deltaY) * 8;
  await user.pointer([
    { target: marker, keys: '[MouseLeft>]', pointerId, clientX: startX, clientY: startY },
    { pointerId, clientX: stepX, clientY: stepY },
    { pointerId, clientX: startX + deltaX, clientY: startY + deltaY },
  ]);
  if (end === 'up') {
    await user.pointer({ pointerId, keys: '[/MouseLeft]', clientX: startX + deltaX, clientY: startY + deltaY });
  } else if (end === 'cancel') {
    fireEvent.pointerCancel(marker, { pointerId });
  } else if (end === 'escape') {
    marker.focus();
    await user.keyboard('{Escape}');
  }
}

test('Input exposes the boost and all eight EQ controls', async () => {
  await render(<App />);
  const user = userEvent.setup();

  // Hidden on Amp: none of the Input EQ controls exist in the tree or tab order.
  expect(screen.queryByRole('togglebutton', { name: 'Input EQ' })).toBeNull();
  expect(screen.queryByRole('radiogroup', { name: 'EQ Type' })).toBeNull();
  expect(screen.queryByRole('adjustable', { name: 'EQ Frequency' })).toBeNull();
  expect(screen.queryByRole('adjustable', { name: 'Input EQ band' })).toBeNull();

  await openInput(user);

  // Boost controls stay intact.
  expect(screen.getByRole('togglebutton', { name: 'Input Boost' })).toBeDefined();
  expect(screen.getByRole('combobox', { name: 'Boost Type' })).toBeDefined();
  expect(screen.getByRole('adjustable', { name: 'Boost Level' })).toBeDefined();

  // Input EQ toggle, Type choices, six knobs, response image and band marker.
  const eqToggle = screen.getByRole('togglebutton', { name: 'Input EQ' });
  expect(eqToggle.accessibility.state?.checked).toBe(false);

  const types = typeGroup();
  for (const label of ['Peaking', 'Low Shelf', 'High Shelf']) {
    expect(within(types).getByRole('radio', { name: label })).toBeDefined();
  }
  expect(within(types).getByRole('radio', { name: 'Peaking' }).accessibility.state?.checked).toBe(true);

  for (const [name, expectedText] of [
    ['EQ Frequency', p.inEqFreq.format(1000)],
    ['EQ Q', '0.707'],
    ['EQ Gain', '0.0 dB'],
    ['Low Cut', 'Off'],
    ['High Cut', 'Off'],
    ['Definition', '0.0'],
  ] as const) {
    const knob = screen.getByRole('adjustable', { name });
    expect(knob).toBeDefined();
    expect(knob.accessibility.value?.text).toBe(expectedText);
  }
  // Short visible captions stay on the Input page knobs while accessible names use the host labels.
  for (const caption of ['Frequency', 'Q', 'Gain']) {
    expect(screen.getByText(caption)).toBeDefined();
  }

  expect(screen.getByRole('image', { name: 'Input EQ response' })).toBeDefined();
  expect(bandMarker().accessibility.value?.text).toBe(`${p.inEqFreq.format(1000)}, ${p.inEqGain.format(0)}`);

  // Returning to Amp restores switches and graphic EQ, and removes Input EQ from traversal.
  await user.click(pageRadio('Amp'));
  expect(screen.getByRole('togglebutton', { name: 'Lead' })).toBeDefined();
  expect(screen.getByRole('adjustable', { name: 'EQ 80' })).toBeDefined();
  expect(screen.queryByRole('togglebutton', { name: 'Input EQ' })).toBeNull();
  expect(screen.queryByRole('adjustable', { name: 'Input EQ band' })).toBeNull();
});

test('input EQ switches without losing its settings', async () => {
  const lines = observeMountedLines();
  const curveSpy = vi.spyOn(inputEq, 'responsePoints');
  onTestFinished(() => curveSpy.mockRestore());

  await render(<App />);
  const user = userEvent.setup();
  expect(lines.count()).toBe(0);
  await openInput(user);

  // Disabled at start: two flat lines are mounted and active curve calculation is skipped.
  expect(curveSpy).not.toHaveBeenCalled();
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);

  const toggle = screen.getByRole('togglebutton', { name: 'Input EQ' });
  await user.click(toggle);
  expect(p.inEq.get()).toBe(true);
  expect(toggle.accessibility.state?.checked).toBe(true);
  expect(curveSpy).toHaveBeenCalled();
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.left));

  // Set all seven non-neutral and verify the mounted line carries the active response.
  testParameters.set('inEqType', 'lowShelf');
  testParameters.set('inEqFreq', 800);
  testParameters.set('inEqQ', 1.8);
  testParameters.set('inEqGain', 6.2);
  testParameters.set('inLowCut', 300);
  testParameters.set('inHighCut', 7000);
  testParameters.set('definition', 4.5);

  const activeSettings = currentEqSettings(inputSides.left);
  expectActiveLineMatches(lines.selectedLine().points, activeSettings);

  // Switch Off: stored settings must be retained and the mounted line becomes flat.
  curveSpy.mockClear();
  await user.click(toggle);
  expect(p.inEq.get()).toBe(false);
  expect(toggle.accessibility.state?.checked).toBe(false);
  expect(p.inEqType.get()).toBe('lowShelf');
  expect(p.inEqFreq.get()).toBeCloseTo(800, 1);
  expect(p.inEqQ.get()).toBeCloseTo(1.8, 2);
  expect(p.inEqGain.get()).toBeCloseTo(6.2, 1);
  expect(p.inLowCut.get()).toBeCloseTo(300, 1);
  expect(p.inHighCut.get()).toBeCloseTo(7000, 1);
  expect(p.definition.get()).toBeCloseTo(4.5, 1);
  expect(curveSpy).not.toHaveBeenCalled();
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);
  // Handle remains at stored Frequency and Gain while Off.
  expect(bandMarker().accessibility.value?.text).toBe(
    `${p.inEqFreq.format(p.inEqFreq.get())}, ${p.inEqGain.format(p.inEqGain.get())}`,
  );

  // Settings remain editable while Off without turning EQ back on or un-flattening the line.
  await user.click(within(typeGroup()).getByRole('radio', { name: 'High Shelf' }));
  const gainKnob = screen.getByRole('adjustable', { name: 'EQ Gain' });
  gainKnob.focus();
  await user.keyboard('{ArrowDown}');
  expect(p.inEq.get()).toBe(false);
  expect(p.inEqType.get()).toBe('highShelf');
  expect(p.inEqGain.get()).toBeLessThan(6.2);
  expect(curveSpy).not.toHaveBeenCalled();
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);

  const editedGain = p.inEqGain.get();

  // Enable again: edited settings are still intact and the mounted line updates to the active response.
  await user.click(toggle);
  expect(p.inEq.get()).toBe(true);
  expect(p.inEqType.get()).toBe('highShelf');
  expect(p.inEqGain.get()).toBeCloseTo(editedGain, 3);
  expect(curveSpy).toHaveBeenCalled();
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.left));

  // Host automation in both directions, including while unmounted on Amp.
  await user.click(pageRadio('Amp'));
  expect(lines.count()).toBe(0);
  testParameters.set('inEq', false);
  testParameters.set('inEqType', 'peaking');
  testParameters.set('inEqFreq', 2400);
  testParameters.set('inEqGain', -3.5);
  await openInput(user);
  expect(screen.getByRole('togglebutton', { name: 'Input EQ' }).accessibility.state?.checked).toBe(false);
  expect(within(typeGroup()).getByRole('radio', { name: 'Peaking' }).accessibility.state?.checked).toBe(true);
  expect(screen.getByRole('adjustable', { name: 'EQ Frequency' }).accessibility.value?.text).toBe(p.inEqFreq.format(2400));
  expect(screen.getByRole('adjustable', { name: 'EQ Gain' }).accessibility.value?.text).toBe('-3.5 dB');
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);

  testParameters.set('inEq', true);
  expect(screen.getByRole('togglebutton', { name: 'Input EQ' }).accessibility.state?.checked).toBe(true);
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.left));
});

test('input EQ follows keyboard wheel reset and automation', async () => {
  await render(<App />);
  const user = userEvent.setup();
  await openInput(user);

  // Switch Type through all three options.
  for (const [value, label] of [
    ['lowShelf', 'Low Shelf'],
    ['highShelf', 'High Shelf'],
    ['peaking', 'Peaking'],
  ] as const) {
    await user.click(within(typeGroup()).getByRole('radio', { name: label }));
    expect(p.inEqType.get()).toBe(value);
    expect(within(typeGroup()).getByRole('radio', { name: label }).accessibility.state?.checked).toBe(true);
  }

  // Move every continuous control with keyboard, Shift fine step, wheel and Home.
  const controls = [
    { name: 'EQ Frequency', param: p.inEqFreq, dir: '{ArrowUp}', fineDir: '{Shift>}{ArrowUp}{/Shift}', wheelDelta: -1 },
    { name: 'EQ Q', param: p.inEqQ, dir: '{ArrowUp}', fineDir: '{Shift>}{ArrowUp}{/Shift}', wheelDelta: -1 },
    { name: 'EQ Gain', param: p.inEqGain, dir: '{ArrowUp}', fineDir: '{Shift>}{ArrowUp}{/Shift}', wheelDelta: -1 },
    { name: 'Low Cut', param: p.inLowCut, dir: '{ArrowUp}', fineDir: '{Shift>}{ArrowUp}{/Shift}', wheelDelta: -1 },
    { name: 'High Cut', param: p.inHighCut, dir: '{ArrowDown}', fineDir: '{Shift>}{ArrowDown}{/Shift}', wheelDelta: 1 },
    { name: 'Definition', param: p.definition, dir: '{ArrowUp}', fineDir: '{Shift>}{ArrowUp}{/Shift}', wheelDelta: -1 },
  ] as const;

  for (const { name, param, dir, fineDir, wheelDelta } of controls) {
    const knob = screen.getByRole('adjustable', { name });
    const initial = param.get();
    knob.focus();
    await user.keyboard(dir);
    const afterCoarse = param.get();
    expect(afterCoarse).not.toBe(initial);

    await user.keyboard('{Home}');
    expect(param.get()).toBeCloseTo(param.info.default, 4);

    await user.keyboard(fineDir);
    const afterFine = param.get();
    expect(afterFine).not.toBe(initial);
    expect(Math.abs(afterFine - initial)).toBeLessThan(Math.abs(afterCoarse - initial));

    await user.wheel(knob, { deltaY: wheelDelta });
    expect(param.get()).not.toBe(afterFine);

    await user.keyboard('{Home}');
    expect(param.get()).toBeCloseTo(param.info.default, 4);
    expect(knob.accessibility.value?.text).toBe(param.format(param.info.default));
  }

  // Q reaches its maximum 4.000 and formats to three decimal places.
  testParameters.set('inEqQ', 4);
  expect(p.inEqQ.get()).toBe(4);
  expect(screen.getByRole('adjustable', { name: 'EQ Q' }).accessibility.value?.text).toBe('4.000');

  // Both Off endpoints format as Off and active neighbours format as Hz.
  testParameters.set('inLowCut', 20);
  expect(screen.getByRole('adjustable', { name: 'Low Cut' }).accessibility.value?.text).toBe('Off');
  testParameters.set('inLowCut', 120);
  expect(screen.getByRole('adjustable', { name: 'Low Cut' }).accessibility.value?.text).toBe('120.0 Hz');
  testParameters.set('inLowCut', 20);
  expect(screen.getByRole('adjustable', { name: 'Low Cut' }).accessibility.value?.text).toBe('Off');

  testParameters.set('inHighCut', 20000);
  expect(screen.getByRole('adjustable', { name: 'High Cut' }).accessibility.value?.text).toBe('Off');
  testParameters.set('inHighCut', 8500);
  expect(screen.getByRole('adjustable', { name: 'High Cut' }).accessibility.value?.text).toBe('8500.0 Hz');
  testParameters.set('inHighCut', 20000);
  expect(screen.getByRole('adjustable', { name: 'High Cut' }).accessibility.value?.text).toBe('Off');
});

test('the band handle moves Frequency and Gain together', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });

  await render(<App />);
  const user = userEvent.setup();
  await openInput(user);

  // Set non-default neighbours to prove dragging leaves them untouched.
  testParameters.set('inEq', true);
  testParameters.set('inEqType', 'lowShelf');
  testParameters.set('inEqQ', 1.5);
  testParameters.set('inLowCut', 150);
  testParameters.set('inHighCut', 9000);
  testParameters.set('definition', 2.5);
  testParameters.set('inputBoost', true);
  history.clear();

  const marker = bandMarker();

  // Diagonal up-right: higher Frequency, higher Gain.
  await dragMarker(user, marker, 70, -50);
  const upRightFreq = p.inEqFreq.get();
  const upRightGain = p.inEqGain.get();
  expect(upRightFreq).toBeGreaterThan(1000);
  expect(upRightGain).toBeGreaterThan(0);
  expect(screen.getByRole('adjustable', { name: 'EQ Frequency' }).accessibility.value?.text).toBe(p.inEqFreq.format(upRightFreq));
  expect(screen.getByRole('adjustable', { name: 'EQ Gain' }).accessibility.value?.text).toBe(p.inEqGain.format(upRightGain));
  expect(marker.accessibility.value?.text).toBe(`${p.inEqFreq.format(upRightFreq)}, ${p.inEqGain.format(upRightGain)}`);

  // Diagonal drag produced two axis undo entries; undoing both restores defaults and redoing restores both.
  expect(history.canUndo()).toBe(true);
  history.undo();
  history.undo();
  expect(p.inEqFreq.get()).toBeCloseTo(1000, 1);
  expect(p.inEqGain.get()).toBeCloseTo(0, 2);
  expect(history.canUndo()).toBe(false);
  history.redo();
  history.redo();
  expect(p.inEqFreq.get()).toBeCloseTo(upRightFreq, 2);
  expect(p.inEqGain.get()).toBeCloseTo(upRightGain, 2);

  // Diagonal down-left: lower Frequency, lower Gain.
  await dragMarker(user, marker, -120, 90);
  expect(p.inEqFreq.get()).toBeLessThan(upRightFreq);
  expect(p.inEqGain.get()).toBeLessThan(upRightGain);

  // Horizontal-only drag from a non-default Gain (+5 dB): changes Frequency only,
  // preserves Gain (no reset to 0), records one undo entry, and follows logarithmic mapping.
  testParameters.set('inEqFreq', 100);
  testParameters.set('inEqGain', 5);
  history.clear();
  await dragMarker(user, marker, 45, 0, { pointerId: 21 });
  const lowRatio = p.inEqFreq.get() / 100;
  expect(lowRatio).toBeGreaterThan(2);
  expect(lowRatio).toBeLessThan(8);
  expect(p.inEqGain.get()).toBeCloseTo(5, 3);
  expect(history.undoLabel()).toBe('Change EQ Frequency');
  history.undo();
  expect(p.inEqFreq.get()).toBeCloseTo(100, 1);
  expect(p.inEqGain.get()).toBeCloseTo(5, 3);
  expect(history.canUndo()).toBe(false);

  testParameters.set('inEqFreq', 1000);
  history.clear();
  await dragMarker(user, marker, 45, 0, { pointerId: 22 });
  const highRatio = p.inEqFreq.get() / 1000;
  expect(highRatio).toBeCloseTo(lowRatio, 2);
  expect(p.inEqGain.get()).toBeCloseTo(5, 3);
  expect(history.undoLabel()).toBe('Change EQ Frequency');
  history.undo();
  expect(p.inEqFreq.get()).toBeCloseTo(1000, 1);
  expect(p.inEqGain.get()).toBeCloseTo(5, 3);
  expect(history.canUndo()).toBe(false);

  // Vertical-only drag from a non-default Frequency (300 Hz): changes Gain only,
  // preserves Frequency (no reset to 1000 Hz), and records one undo entry.
  testParameters.set('inEqFreq', 300);
  testParameters.set('inEqGain', -2);
  history.clear();
  await dragMarker(user, marker, 0, -50, { pointerId: 2 });
  expect(p.inEqGain.get()).toBeGreaterThan(-2);
  expect(p.inEqFreq.get()).toBeCloseTo(300, 1);
  expect(history.undoLabel()).toBe('Change EQ Gain');
  history.undo();
  expect(p.inEqGain.get()).toBeCloseTo(-2, 3);
  expect(p.inEqFreq.get()).toBeCloseTo(300, 1);
  expect(history.canUndo()).toBe(false);

  // All four boundaries clamp cleanly to [20, 20000] Hz and [-12, 12] dB.
  await dragMarker(user, marker, -1200, 1200, { pointerId: 3 });
  expect(p.inEqFreq.get()).toBe(20);
  expect(p.inEqGain.get()).toBe(-12);

  await dragMarker(user, marker, 1200, -1200, { pointerId: 4 });
  expect(p.inEqFreq.get()).toBe(20000);
  expect(p.inEqGain.get()).toBe(12);

  // Keyboard adjustments on the marker move Frequency logarithmically (1% of 3 decades = 1000^0.01)
  // while leaving non-default Gain intact, and move Gain while leaving non-default Frequency intact.
  const expectedKeyRatio = 1000 ** 0.01;
  testParameters.set('inEqFreq', 100);
  testParameters.set('inEqGain', 5);
  history.clear();
  marker.focus();
  await user.keyboard('{ArrowRight}');
  await advanceTime(300);
  expect(p.inEqFreq.get() / 100).toBeCloseTo(expectedKeyRatio, 3);
  expect(p.inEqGain.get()).toBeCloseTo(5, 3);
  expect(history.undoLabel()).toBe('Change EQ Frequency');

  testParameters.set('inEqFreq', 1000);
  history.clear();
  await user.keyboard('{ArrowRight}');
  await advanceTime(300);
  expect(p.inEqFreq.get() / 1000).toBeCloseTo(expectedKeyRatio, 3);
  expect(p.inEqGain.get()).toBeCloseTo(5, 3);
  expect(history.undoLabel()).toBe('Change EQ Frequency');

  const afterKeyFreq = p.inEqFreq.get();
  await user.keyboard('{ArrowUp}');
  await advanceTime(300);
  expect(p.inEqGain.get()).toBeGreaterThan(5);
  expect(p.inEqFreq.get()).toBeCloseTo(afterKeyFreq, 2);
  expect(history.undoLabel()).toBe('Change EQ Gain');

  // Wheel changes Q alone; undo before checking the original unrelated settings.
  const expectedWheelQ = nextQ(inputSides.left, 0.01);
  await user.wheel(marker, { deltaY: -10 });
  expect(p.inEqQ.get()).toBeCloseTo(expectedWheelQ, 5);
  await advanceTime(250); history.undo();
  expect(p.inEqQ.get()).toBeCloseTo(1.5, 3);

  // Unrelated parameters were never touched by marker interaction.
  expect(p.inEq.get()).toBe(true);
  expect(p.inEqType.get()).toBe('lowShelf');
  expect(p.inEqQ.get()).toBeCloseTo(1.5, 3);
  expect(p.inLowCut.get()).toBeCloseTo(150, 1);
  expect(p.inHighCut.get()).toBeCloseTo(9000, 1);
  expect(p.definition.get()).toBeCloseTo(2.5, 1);
  expect(p.inputBoost.get()).toBe(true);
});

test('invalid band points cannot partially edit the controls', () => {
  const makeAxis = () => ({
    beginGesture: vi.fn(),
    set: vi.fn(),
    endGesture: vi.fn(),
  });

  // Non-finite coordinate on either axis must be rejected before either setter runs.
  const freq = makeAxis();
  const gain = makeAxis();
  const controller = createBandController(freq, gain);
  for (const point of [
    [Number.NaN, 3],
    [Number.POSITIVE_INFINITY, 3],
    [Number.NEGATIVE_INFINITY, 3],
    [800, Number.NaN],
    [800, Number.POSITIVE_INFINITY],
    [800, Number.NEGATIVE_INFINITY],
    [Number.NaN, Number.NaN],
  ] as const) {
    controller.move(point);
    expect(freq.set).not.toHaveBeenCalled();
    expect(gain.set).not.toHaveBeenCalled();
  }

  // Out-of-bounds finite points are constrained before writing.
  controller.move([5, 40]);
  expect(freq.set).toHaveBeenLastCalledWith(20);
  expect(gain.set).toHaveBeenLastCalledWith(12);
  controller.move([50000, -40]);
  expect(freq.set).toHaveBeenLastCalledWith(20000);
  expect(gain.set).toHaveBeenLastCalledWith(-12);

  // Failure opening the second gesture closes the first and returns to idle.
  const freq2 = makeAxis();
  const gain2: BandParameter = {
    beginGesture: vi.fn(() => { throw new Error('gain gesture failed'); }),
    set: vi.fn(),
    endGesture: vi.fn(),
  };
  const controller2 = createBandController(freq2, gain2);
  expect(() => controller2.begin()).toThrow('gain gesture failed');
  expect(freq2.beginGesture).toHaveBeenCalledTimes(1);
  expect(freq2.endGesture).toHaveBeenCalledTimes(1);
  expect(gain2.endGesture).not.toHaveBeenCalled();
  // Already idle: calling end() does not double-close frequency.
  controller2.end();
  expect(freq2.endGesture).toHaveBeenCalledTimes(1);

  // Failure closing the first gesture still closes the second and leaves idle.
  const freq3: BandParameter = {
    beginGesture: vi.fn(),
    set: vi.fn(),
    endGesture: vi.fn(() => { throw new Error('freq end failed'); }),
  };
  const gain3 = makeAxis();
  const controller3 = createBandController(freq3, gain3);
  controller3.begin();
  expect(() => controller3.end()).toThrow('freq end failed');
  expect(gain3.endGesture).toHaveBeenCalledTimes(1);
  // Already idle: a subsequent end() is a no-op.
  controller3.end();
  expect(freq3.endGesture).toHaveBeenCalledTimes(1);
  expect(gain3.endGesture).toHaveBeenCalledTimes(1);
});

test('cancelling or leaving the graph closes its gestures', async () => {
  const view = await render(<App />);
  const user = userEvent.setup();
  await openInput(user);

  // 1. Escape during pointer drag restores values and closes gestures.
  testParameters.set('inEqFreq', 1000);
  testParameters.set('inEqGain', 0);
  history.clear();
  await dragMarker(user, bandMarker(), 80, -60, { pointerId: 10, end: 'escape' });
  expect(p.inEqFreq.get()).toBeCloseTo(1000, 1);
  expect(p.inEqGain.get()).toBeCloseTo(0, 2);
  expect(history.canUndo()).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Reset' }));

  // 2. Pointer cancellation restores values and closes gestures.
  testParameters.set('inEqFreq', 1000);
  testParameters.set('inEqGain', 0);
  history.clear();
  await dragMarker(user, bandMarker(), 80, -60, { pointerId: 11, end: 'cancel' });
  expect(p.inEqFreq.get()).toBeCloseTo(1000, 1);
  expect(p.inEqGain.get()).toBeCloseTo(0, 2);
  expect(history.canUndo()).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Reset' }));

  // 3. Page change mid-drag cancels/closes gestures so Reset (history.transaction) and later edits succeed.
  testParameters.set('inEqFreq', 500);
  testParameters.set('inEqGain', 6);
  history.clear();
  await dragMarker(user, bandMarker(), 80, -60, { pointerId: 12, end: 'none' });
  expect(p.inEqFreq.get()).not.toBeCloseTo(500, 1);
  // Click Amp radio without pre-blurring the marker so page change unmounts mid-drag.
  fireEvent.click(pageRadio('Amp'));
  // Pointer drag cancellation on unmount restores the pre-drag point and closes both gestures.
  expect(p.inEqFreq.get()).toBeCloseTo(500, 1);
  expect(p.inEqGain.get()).toBeCloseTo(6, 1);
  // If a gesture remained open on inEqFreq or inEqGain, Reset's history.transaction throws.
  await user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(p.inEqFreq.get()).toBeCloseTo(1000, 1);
  expect(p.inEqGain.get()).toBeCloseTo(0, 2);
  expect(history.undoLabel()).toBe('Reset amp');

  // Also check page change mid-keyboard-gesture (before the 250 ms deferEnd timer fires).
  await openInput(user);
  bandMarker().focus();
  await user.keyboard('{ArrowRight}');
  expect(p.inEqFreq.get()).toBeGreaterThan(1000);
  await user.click(pageRadio('Amp'));
  await user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(p.inEqFreq.get()).toBeCloseTo(1000, 1);
  expect(history.undoLabel()).toBe('Reset amp');

  // Subsequent edit on Input works normally.
  await openInput(user);
  await user.click(screen.getByRole('togglebutton', { name: 'Input EQ' }));
  expect(p.inEq.get()).toBe(true);

  // 4. Unmount mid-drag closes gestures so subsequent Reset / transactions succeed.
  testParameters.set('inEqFreq', 600);
  testParameters.set('inEqGain', 4);
  await dragMarker(user, bandMarker(), 60, -40, { pointerId: 13, end: 'none' });
  await view.unmount();
  expect(() => history.transaction('After unmount', () => {
    p.inEqFreq.set(1000);
    p.inEqGain.set(0);
  })).not.toThrow();
  expect(p.inEqFreq.get()).toBe(1000);
  expect(p.inEqGain.get()).toBe(0);
});

test('the response follows a preset compare switch and restored session', async () => {
  const lines = observeMountedLines();
  await render(<App />);
  const user = userEvent.setup();
  expect(lines.count()).toBe(0);
  await openInput(user);
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);

  // Combined measured example: Low Cut 303.8 Hz with Peaking 800.03 Hz, Q 0.463, +6 dB.
  testParameters.set('inEq', true);
  testParameters.set('inEqType', 'peaking');
  testParameters.set('inEqFreq', 800.03);
  testParameters.set('inEqQ', 0.463);
  testParameters.set('inEqGain', 6);
  testParameters.set('inLowCut', 303.8);
  testParameters.set('inHighCut', 20000);
  testParameters.set('definition', 0);

  const combined = currentEqSettings(inputSides.left);
  const combinedLine = lines.selectedLine().points;
  expectActiveLineMatches(combinedLine, combined);
  expect(combinedLine!.find(([hz]) => hz === combined.inEqFreq)?.[1]).toBeCloseTo(
    inputEq.responseDb(combined, combined.inEqFreq),
    10,
  );
  expect(bandMarker().accessibility.value?.text).toBe(
    `${p.inEqFreq.format(combined.inEqFreq)}, ${p.inEqGain.format(combined.inEqGain)}`,
  );

  // Compare A/B: B gets disabled EQ with distinct stored settings -> mounted line goes flat.
  const compare = screen.getByRole('radiogroup', { name: 'Compare A/B' });
  await user.click(within(compare).getByRole('radio', { name: 'B' }));
  await user.click(screen.getByRole('togglebutton', { name: 'Input EQ' }));
  await user.click(within(typeGroup()).getByRole('radio', { name: 'High Shelf' }));
  testParameters.set('inEqFreq', 3500);
  testParameters.set('inEqGain', -5);
  expect(screen.getByRole('togglebutton', { name: 'Input EQ' }).accessibility.state?.checked).toBe(false);
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);
  expect(bandMarker().accessibility.value?.text).toBe(`${p.inEqFreq.format(3500)}, ${p.inEqGain.format(-5)}`);

  // Switch back to A: enabled combined curve returns on the mounted Plot.Line.
  await user.click(within(compare).getByRole('radio', { name: 'A' }));
  expect(screen.getByRole('togglebutton', { name: 'Input EQ' }).accessibility.state?.checked).toBe(true);
  expect(within(typeGroup()).getByRole('radio', { name: 'Peaking' }).accessibility.state?.checked).toBe(true);
  expectActiveLineMatches(lines.selectedLine().points, combined);
  expect(bandMarker().accessibility.value?.text).toBe(
    `${p.inEqFreq.format(combined.inEqFreq)}, ${p.inEqGain.format(combined.inEqGain)}`,
  );

  // Loading a factory preset restores neutral disabled EQ (flat line); undo restores A's curve.
  await user.click(screen.getByRole('button', { name: 'Next preset' }));
  expect(p.inEq.get()).toBe(false);
  expect(p.inEqGain.get()).toBe(0);
  expect(p.inLowCut.get()).toBe(20);
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);
  expect(bandMarker().accessibility.value?.text).toBe(`${p.inEqFreq.format(1000)}, ${p.inEqGain.format(0)}`);

  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(p.inEq.get()).toBe(true);
  expect(p.inEqGain.get()).toBeCloseTo(6, 1);
  expectActiveLineMatches(lines.selectedLine().points, combined);
  await user.click(screen.getByRole('button', { name: 'Redo' }));
  expect(p.inEq.get()).toBe(false);
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);

  // Reset restores neutral defaults and flat line.
  await user.click(screen.getByRole('togglebutton', { name: 'Input EQ' }));
  testParameters.set('inEqGain', 9);
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.left));
  await user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(p.inEq.get()).toBe(false);
  expect(p.inEqGain.get()).toBe(0);
  expect(lines.selectedLine().points).toEqual(FLAT_LINE);

  // Restoring a schema-3 session updates the displayed EQ values, marker and mounted curve.
  testState.restore({
    version: 1,
    schema: 3,
    parameters: {
      inEq: true,
      inEqType: 'lowShelf',
      inEqFreq: 250,
      inEqQ: 1.2,
      inEqGain: 4.5,
      inLowCut: 80,
      inHighCut: 12000,
      definition: -3,
    },
    state: {},
  });
  expect(screen.getByRole('togglebutton', { name: 'Input EQ' }).accessibility.state?.checked).toBe(true);
  expect(within(typeGroup()).getByRole('radio', { name: 'Low Shelf' }).accessibility.state?.checked).toBe(true);
  expect(screen.getByRole('adjustable', { name: 'Low Cut' }).accessibility.value?.text).toBe('80.0 Hz');
  expect(screen.getByRole('adjustable', { name: 'High Cut' }).accessibility.value?.text).toBe('12000.0 Hz');
  expect(screen.getByRole('adjustable', { name: 'Definition' }).accessibility.value?.text).toBe('-3.0');
  expect(bandMarker().accessibility.value?.text).toBe(`${p.inEqFreq.format(250)}, ${p.inEqGain.format(4.5)}`);
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.left));
  expectResponse(lines.otherLine(), inputSides.right);

  // Page selection alone never changes parameters, presets, state or history;
  // switching to Amp unmounts the line and returning to Input remounts both live lines.
  const beforePage = {
    values: Object.values(p).map(param => param.get()),
    compareSide: state.compareSide.get(),
    preset: presets.getSnapshot(),
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
  };
  await user.click(pageRadio('Amp'));
  expect(lines.count()).toBe(0);
  await user.click(pageRadio('Input'));
  expect({
    values: Object.values(p).map(param => param.get()),
    compareSide: state.compareSide.get(),
    preset: presets.getSnapshot(),
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
  }).toEqual(beforePage);
  expectActiveLineMatches(lines.selectedLine().points, currentEqSettings(inputSides.left));
  expectResponse(lines.otherLine(), inputSides.right);
});
