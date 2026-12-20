import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { expect, test } from 'vitest';

import { responseDb, responsePoints, type InputEqValues } from '../input-eq';

const neutral: InputEqValues = {
  inEqType: 'peaking', inEqFreq: 1000, inEqQ: 0.707, inEqGain: 0,
  inLowCut: 20, inHighCut: 20000, definition: 0,
};
const shapes = ['peaking', 'lowShelf', 'highShelf'] satisfies InputEqValues['inEqType'][];
const frequencies = [20, 50, 100, 200, 300, 500, 700, 1000, 1500, 2000, 3000, 5000, 7000, 10000];
const referenceUrl = new URL('../../../lib/tests/input-eq-reference.json', import.meta.url);

function reference(text: string): number[][] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data) || data.length !== 10) throw new Error('Expected ten reference rows');
  const rows = data.map((row: unknown, index) => {
    if (!Array.isArray(row) || row.length !== (index === 0 ? 14 : 21)) {
      throw new Error('Incorrect reference dimensions');
    }
    return row.map((cell: unknown) => {
      if (typeof cell !== 'number' || !Number.isFinite(cell)) throw new Error('Expected finite reference cells');
      return cell;
    });
  });
  if (!rows[0].every((hz, index) => hz === frequencies[index])) throw new Error('Incorrect reference frequencies');
  for (const [index] of rows.slice(1)) {
    if (!Number.isInteger(index) || index < 0 || index >= shapes.length) throw new Error('Illegal shape index');
  }
  return rows;
}

function rowSettings(row: readonly number[]): InputEqValues {
  const [index, inEqFreq, inEqQ, inEqGain, inLowCut, inHighCut, definition] = row;
  return { inEqType: shapes[index], inEqFreq, inEqQ, inEqGain, inLowCut, inHighCut, definition };
}

// Evaluate the complex analog polynomials, independently of squared-magnitude implementation.
function analog(settings: InputEqValues, hz: number): number {
  const r = hz / settings.inEqFreq;
  const a = 10 ** (settings.inEqGain / 40);
  let magnitude: number;
  switch (settings.inEqType) {
    case 'peaking':
      magnitude = Math.hypot(1 - r * r, r * a / settings.inEqQ)
        / Math.hypot(1 - r * r, r / a / settings.inEqQ);
      break;
    case 'lowShelf':
      magnitude = a * Math.hypot(a - r * r, r * Math.sqrt(a) / settings.inEqQ)
        / Math.hypot(1 - a * r * r, r * Math.sqrt(a) / settings.inEqQ);
      break;
    case 'highShelf':
      magnitude = a * Math.hypot(1 - a * r * r, r * Math.sqrt(a) / settings.inEqQ)
        / Math.hypot(a - r * r, r * Math.sqrt(a) / settings.inEqQ);
      break;
  }
  if (settings.inLowCut !== 20) {
    magnitude *= hz / Math.hypot(hz, settings.inLowCut);
  }
  if (settings.inHighCut !== 20000) {
    magnitude *= settings.inHighCut / Math.hypot(hz, settings.inHighCut);
  }
  const t = 10 ** (0.6 * settings.definition / 20);
  magnitude *= Math.hypot(1, t * hz / 1000) / Math.hypot(t, hz / 1000);
  return 20 * Math.log10(magnitude);
}

test('neutral settings give exactly zero dB everywhere', () => {
  for (const inEqType of shapes) {
    for (const inEqFreq of [20, 777, 20000]) {
      for (const inEqQ of [0.1, 0.707, 4]) {
        for (const hz of [20, 82, 1000, 16000, 20000]) {
          expect(responseDb({ ...neutral, inEqType, inEqFreq, inEqQ }, hz)).toBe(0);
        }
      }
    }
  }
  expect(responseDb({ ...neutral, inLowCut: 20 + 1e-6 }, 20)).toBeCloseTo(-3.0103001738, 8);
  expect(responseDb({ ...neutral, inHighCut: 20000 - 1e-6 }, 20000)).toBeCloseTo(-3.01029995686, 8);
});

test('boost and cut mirror and shelves cross half gain', () => {
  for (const inEqType of shapes) {
    for (const inEqQ of [0.1, 4]) {
      for (const inEqGain of [-12, -6, 6, 12]) {
        const settings = { ...neutral, inEqType, inEqQ, inEqGain, inEqFreq: 800 };
        expect(responseDb(settings, 800)).toBeCloseTo(inEqGain / (inEqType === 'peaking' ? 1 : 2), 10);
        for (const hz of [20, 100, 500, 800, 1200, 5000, 20000]) {
          expect(responseDb(settings, hz)).toBeCloseTo(analog(settings, hz), 10);
          expect(responseDb(settings, hz)).toBeCloseTo(-responseDb({ ...settings, inEqGain: -inEqGain }, hz), 10);
        }
        if (inEqType !== 'peaking') {
          expect(responseDb(settings, 0.001)).toBeCloseTo(inEqType === 'lowShelf' ? inEqGain : 0, 7);
          expect(responseDb(settings, 1e9)).toBeCloseTo(inEqType === 'highShelf' ? inEqGain : 0, 7);
        }
      }
    }
  }
  for (const definition of [-10, -5, 5, 10]) {
    const settings = { ...neutral, definition };
    expect(responseDb(settings, 1000)).toBe(0);
    for (const hz of [20, 200, 2000, 20000]) {
      expect(responseDb(settings, hz)).toBeCloseTo(analog(settings, hz), 10);
      expect(responseDb(settings, hz)).toBeCloseTo(-responseDb({ ...neutral, definition: -definition }, hz), 10);
    }
  }
});

test('the four section responses add in dB', () => {
  const band = { ...neutral, inEqType: 'highShelf', inEqGain: 12, inEqQ: 4 } satisfies InputEqValues;
  const low = { ...neutral, inLowCut: 303.8 };
  const high = { ...neutral, inHighCut: 5000 };
  const tilt = { ...neutral, definition: -10 };
  const all = { ...band, inLowCut: low.inLowCut, inHighCut: high.inHighCut, definition: tilt.definition };
  for (const hz of [...frequencies, 16000, 20000]) {
    const sum = [band, low, high, tilt].reduce((db, settings) => db + responseDb(settings, hz), 0);
    expect(responseDb(all, hz)).toBeCloseTo(sum, 10);
    expect(responseDb(all, hz)).toBeCloseTo(analog(all, hz), 10);
    for (const settings of [low, high]) {
      expect(responseDb(settings, hz)).toBeCloseTo(analog(settings, hz), 10);
    }
  }
  expect(responseDb(low, low.inLowCut)).toBeCloseTo(-3.01029995664, 10);
  expect(responseDb(high, high.inHighCut)).toBeCloseTo(-3.01029995664, 10);
});

test('response points cover the logarithmic domain in order', () => {
  for (const inEqType of shapes) {
    for (const inEqFreq of [20, 20 * 1000 ** 0.5, 871, 20000]) {
      const settings = { ...neutral, inEqType, inEqFreq, inEqQ: 4, inEqGain: 12 };
      for (const count of [2, 3, 128, 512]) {
        const points = responsePoints(settings, count);
        expect(points[0]?.[0]).toBe(20);
        expect(points.at(-1)?.[0]).toBe(20000);
        expect(points.filter(([hz]) => hz === inEqFreq)).toHaveLength(1);
        expect(points.length).toBeGreaterThanOrEqual(count);
        expect(points.length).toBeLessThanOrEqual(count + 1);
        points.forEach(([hz, db], index) => {
          expect(Number.isFinite(hz) && Number.isFinite(db)).toBe(true);
          if (index > 0) expect(hz).toBeGreaterThan(points[index - 1][0]);
          expect(db).toBeCloseTo(analog(settings, hz), 10);
        });
        if (count === 3) expect(points.some(([hz]) => Math.abs(hz - Math.sqrt(20 * 20000)) < 1e-9)).toBe(true);
      }
    }
  }
  const narrow = { ...neutral, inEqFreq: 871, inEqQ: 4, inEqGain: 12 };
  expect(responsePoints(narrow, 3).find(([hz]) => hz === 871)?.[1]).toBeCloseTo(12, 10);
  const extreme = { ...neutral, inLowCut: 1000 };
  expect(responsePoints(extreme, 3)[0][1]).toBeLessThan(-30);
});

test('reference data rejects incomplete and invalid rows', () => {
  const valid = () => [[...frequencies], ...Array.from({ length: 9 }, () => [0, 800, 0.707, 6, 20, 20000, 0, ...Array(14).fill(0)])];
  expect(reference(JSON.stringify(valid()))).toEqual(valid());
  const invalid: unknown[] = [null, {}, [], valid().slice(0, 9)];
  for (const [row, cell, value] of [
    [0, 0, 21], [0, 1, 20], [0, 2, 50], [1, 0, -1], [1, 0, 3], [1, 0, 0.5],
    [1, 1, '800'], [1, 2, null], [1, 3, true], [1, 7, '0'],
  ] satisfies [number, number, unknown][]) {
    const data: unknown[][] = valid();
    data[row][cell] = value;
    invalid.push(data);
  }
  const missing = valid();
  missing[2].pop();
  invalid.push(missing);
  const extra = valid();
  extra[3].push(0);
  invalid.push(extra);
  for (const data of invalid) expect(() => reference(JSON.stringify(data))).toThrow();
  expect(() => reference('{')).toThrow();
  expect(() => reference(JSON.stringify(valid()).replace('800', '1e999'))).toThrow();
  expect(() => reference(JSON.stringify(valid()).replace('800', 'NaN'))).toThrow();
});

test('the input EQ curve matches every reference response', () => {
  const [hz, ...rows] = reference(readFileSync(referenceUrl, 'utf8'));
  expect(new Set(rows.map(row => row[0]))).toEqual(new Set([0, 1, 2]));
  expect(rows.some(row => row[6] > 0)).toBe(true);
  expect(rows.some(row => row[6] < 0)).toBe(true);
  expect(rows.some(row => row[3] !== 0 && row[4] !== 20)).toBe(true);
  for (const row of rows) {
    const settings = rowSettings(row);
    hz.forEach((frequency, index) => {
      expect(Math.abs(analog(settings, frequency) - row[index + 7])).toBeLessThanOrEqual(0.051);
      expect(Math.abs(responseDb(settings, frequency) - row[index + 7])).toBeLessThanOrEqual(0.051);
    });
  }
});

test('U7 runs analog formulas and the graph domain in Vitest', () => {
  expect(20 * 1000 ** (0 / 2)).toBe(20);
  expect(20 * 1000 ** (1 / 2)).toBeCloseTo(Math.sqrt(20 * 20000), 10);
  expect(20 * 1000 ** (2 / 2)).toBe(20000);
  expect(-10 * Math.log10(1 + (300 / 300) ** 2)).toBeCloseTo(-3.01029995664, 10);
});
