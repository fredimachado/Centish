import type { parameters } from 'soundor:parameters';

export type InputEqValues = {
  readonly inEqType: ReturnType<typeof parameters.inEqType.get>;
  readonly inEqFreq: number;
  readonly inEqQ: number;
  readonly inEqGain: number;
  readonly inLowCut: number;
  readonly inHighCut: number;
  readonly definition: number;
};

export function responseDb(settings: InputEqValues, hz: number): number {
  let db = 0;
  if (settings.inEqGain !== 0) {
    const r = hz / settings.inEqFreq;
    const a = 10 ** (settings.inEqGain / 40);
    const q = settings.inEqQ;
    switch (settings.inEqType) {
      case 'peaking':
        db = 10 * Math.log10(
          ((1 - r * r) ** 2 + (r * a / q) ** 2)
          / ((1 - r * r) ** 2 + (r / (a * q)) ** 2),
        );
        break;
      case 'lowShelf':
      case 'highShelf': {
        const numerator = (a - r * r) ** 2 + a * r * r / (q * q);
        const denominator = (1 - a * r * r) ** 2 + a * r * r / (q * q);
        db = 10 * Math.log10(a * a * (settings.inEqType === 'lowShelf'
          ? numerator / denominator
          : denominator / numerator));
        break;
      }
      default: {
        const exhaustive: never = settings.inEqType;
        return exhaustive;
      }
    }
  }
  if (settings.inLowCut !== 20) {
    db -= 10 * Math.log10(1 + (settings.inLowCut / hz) ** 2);
  }
  if (settings.inHighCut !== 20000) {
    db -= 10 * Math.log10(1 + (hz / settings.inHighCut) ** 2);
  }
  if (settings.definition !== 0) {
    const r = hz / 1000;
    const t = 10 ** (0.6 * settings.definition / 20);
    db += 10 * Math.log10((1 + (t * r) ** 2) / (t * t + r * r));
  }
  return db;
}

export function responsePoints(
  settings: InputEqValues,
  count: number,
): readonly (readonly [number, number])[] {
  const frequencies = new Set<number>([20, 20000, settings.inEqFreq]);
  for (let index = 1; index < count - 1; index += 1) {
    frequencies.add(20 * 1000 ** (index / (count - 1)));
  }
  return [...frequencies].sort((a, b) => a - b)
    .map(hz => [hz, responseDb(settings, hz)]);
}
