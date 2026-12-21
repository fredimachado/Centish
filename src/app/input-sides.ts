import { history } from 'soundor:history';
import type { Parameter } from 'soundor:parameters';
import { closeGestures, parameters as p } from './gestures';

export type InputSide = 'left' | 'right';
type BoostChoice = ReturnType<typeof p.boostType.get>;
type EqChoice = ReturnType<typeof p.inEqType.get>;

export interface InputParameters {
  readonly inputBoost: Parameter<boolean>;
  readonly boostType: Parameter<BoostChoice>;
  readonly boostLevel: Parameter<number>;
  readonly inEq: Parameter<boolean>;
  readonly inEqType: Parameter<EqChoice>;
  readonly inEqFreq: Parameter<number>;
  readonly inEqQ: Parameter<number>;
  readonly inEqGain: Parameter<number>;
  readonly inLowCut: Parameter<number>;
  readonly inHighCut: Parameter<number>;
  readonly definition: Parameter<number>;
}

export const inputSides = {
  left: {
    inputBoost: p.inputBoost, boostType: p.boostType, boostLevel: p.boostLevel,
    inEq: p.inEq, inEqType: p.inEqType, inEqFreq: p.inEqFreq, inEqQ: p.inEqQ,
    inEqGain: p.inEqGain, inLowCut: p.inLowCut, inHighCut: p.inHighCut, definition: p.definition,
  },
  right: {
    inputBoost: p.rightInputBoost, boostType: p.rightBoostType, boostLevel: p.rightBoostLevel,
    inEq: p.rightInEq, inEqType: p.rightInEqType, inEqFreq: p.rightInEqFreq, inEqQ: p.rightInEqQ,
    inEqGain: p.rightInEqGain, inLowCut: p.rightInLowCut, inHighCut: p.rightInHighCut, definition: p.rightDefinition,
  },
} as const satisfies Record<InputSide, InputParameters>;

export type SelectedInput = (typeof inputSides)[InputSide];

export function copyInput(from: InputSide): void {
  const source = inputSides[from];
  const destination = inputSides[from === 'left' ? 'right' : 'left'];
  closeGestures(() => history.transaction(from === 'left' ? 'Copy L to R' : 'Copy R to L', () => {
    destination.inputBoost.set(source.inputBoost.get());
    destination.boostType.set(source.boostType.get());
    destination.boostLevel.set(source.boostLevel.get());
    destination.inEq.set(source.inEq.get());
    destination.inEqType.set(source.inEqType.get());
    destination.inEqFreq.set(source.inEqFreq.get());
    destination.inEqQ.set(source.inEqQ.get());
    destination.inEqGain.set(source.inEqGain.get());
    destination.inLowCut.set(source.inLowCut.get());
    destination.inHighCut.set(source.inHighCut.get());
    destination.definition.set(source.definition.get());
  }));
}
