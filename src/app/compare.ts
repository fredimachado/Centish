import { history } from 'soundor:history';
import { parameters as p } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state, type CompareSide, type CompareSnapshot, type SlotPreset } from 'soundor:state';
import { closeGestures } from './gestures';

// A/B: the parameters are the setup showing; state.compareOther holds the
// other one, null until B is first used. Both hold the amp's front panel,
// what a preset holds (the config's CompareSnapshot, by parameter id), and
// the preset each was on.
export const frontPanel = {
  volume: p.volume, treble: p.treble, bass: p.bass, mid: p.mid,
  leadDrive: p.leadDrive, leadMaster: p.leadMaster, master: p.master,
  lead: p.lead, rhythmBright: p.rhythmBright, leadBright: p.leadBright, leadFat: p.leadFat,
  eq: p.eq, eq80: p.eq80, eq240: p.eq240, eq750: p.eq750, eq2200: p.eq2200, eq6600: p.eq6600,
  inputBoost: p.inputBoost, boostType: p.boostType, boostLevel: p.boostLevel,
  inEq: p.inEq, inEqType: p.inEqType, inEqFreq: p.inEqFreq, inEqQ: p.inEqQ,
  inEqGain: p.inEqGain, inLowCut: p.inLowCut, inHighCut: p.inHighCut, definition: p.definition,
  rightInputBoost: p.rightInputBoost, rightBoostType: p.rightBoostType, rightBoostLevel: p.rightBoostLevel,
  rightInEq: p.rightInEq, rightInEqType: p.rightInEqType, rightInEqFreq: p.rightInEqFreq, rightInEqQ: p.rightInEqQ,
  rightInEqGain: p.rightInEqGain, rightInLowCut: p.rightInLowCut, rightInHighCut: p.rightInHighCut, rightDefinition: p.rightDefinition,
} as const;

type Key = keyof typeof frontPanel;
const keys = Object.keys(frontPanel) as Key[];

export const otherSide = (side: CompareSide): CompareSide => (side === 'a' ? 'b' : 'a');

/** The setup showing, with its preset. */
export function capture(): CompareSnapshot {
  const values: Record<string, unknown> = {};
  for (const key of keys) values[key] = frontPanel[key].get();
  const { selected } = presets.getSnapshot();
  const preset: SlotPreset | null = selected && { source: selected.source, id: selected.id };
  return { ...values, preset } as CompareSnapshot;
}

/**
 * Puts a setup on the panel. Its preset is selected first, so that Soundor
 * compares the values against it: the header shows its name, and whether
 * the setup differs from it. Run inside a History transaction.
 */
function apply(setup: CompareSnapshot) {
  const wanted = setup.preset;
  const entry = wanted && presets.list().find(preset =>
    preset.ref.source === wanted.source && preset.ref.id === wanted.id);
  // Without one (none, or a user preset deleted since) the selection stays
  // as it is: Soundor offers no way to select none.
  if (entry) presets.load(entry.ref);
  for (const key of keys) (frontPanel[key] as { set(value: unknown): void }).set(setup[key]);
}

/** Shows `side`. The first time, B starts as a copy of A. One undo step. */
export function switchCompare(side: CompareSide) {
  if (side === state.compareSide.get()) return;
  closeGestures(() => history.transaction(`Switch to ${side.toUpperCase()}`, () => {
    const showing = capture();
    const other = state.compareOther.get();
    if (other) apply(other);
    state.compareOther.set(showing);
    state.compareSide.set(side);
  }));
}

/** Copies the setup showing over the other one. One undo step. */
export function copyCompare() {
  closeGestures(() => {
    const side = state.compareSide.get();
    const label = `Copy ${side.toUpperCase()} to ${otherSide(side).toUpperCase()}`;
    state.compareOther.set(capture(), { history: { label } });
  });
}
