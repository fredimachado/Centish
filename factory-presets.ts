// The factory presets: settings of the amp's front panel. Input, Gate, Output,
// Cab, Double, Spread, Bypass and Oversampling belong to the setup around the
// amp, and a preset leaves them alone.
//
// Keep the ids, and the order, stable once released: a saved session names
// its preset by id. Values are in each control's own units.
// Master was set by measurement so that the supplied DI comes out of every
// preset as loud as the default sound, within 0.3 dB.
export interface FactoryPreset {
  readonly id: string;
  readonly name: string;
  readonly parameters: Readonly<Record<string, number | boolean | string>>;
}

const boostOff = {
  inputBoost: false,
  boostType: 'neutral',
  boostLevel: 12,
} as const;

export const neutralInputEq = {
  inEq: false,
  inEqType: 'peaking',
  inEqFreq: 1000,
  inEqQ: Math.fround(0.707),
  inEqGain: 0,
  inLowCut: 20,
  inHighCut: 20000,
  definition: 0,
} as const;

const factoryInput = {
  ...boostOff,
  ...neutralInputEq,
  rightInputBoost: boostOff.inputBoost,
  rightBoostType: boostOff.boostType,
  rightBoostLevel: boostOff.boostLevel,
  rightInEq: neutralInputEq.inEq,
  rightInEqType: neutralInputEq.inEqType,
  rightInEqFreq: neutralInputEq.inEqFreq,
  rightInEqQ: neutralInputEq.inEqQ,
  rightInEqGain: neutralInputEq.inEqGain,
  rightInLowCut: neutralInputEq.inLowCut,
  rightInHighCut: neutralInputEq.inHighCut,
  rightDefinition: neutralInputEq.definition,
} as const;

export const factoryPresets: readonly FactoryPreset[] = [
  // The defaults: the sound matched to the reference recording.
  { id: 'default', name: 'Default', parameters: { ...factoryInput } },
  // Rhythm mode with Volume low: clean until dug into.
  { id: 'clean', name: 'Clean Rhythm', parameters: {
    volume: 4, treble: 6.5, bass: 4.5, mid: 5.5, leadDrive: 4.5, leadMaster: 3.5, master: 2.5,
    lead: false, rhythmBright: true, leadBright: false, leadFat: false,
    eq: 'in', eq80: 2, eq240: 0, eq750: -2, eq2200: 1, eq6600: 3,
    ...factoryInput,
  } },
  // Rhythm mode with Volume high: clean when played softly, driven when hit.
  { id: 'breakup', name: 'Edge of Breakup', parameters: {
    volume: 8.5, treble: 6, bass: 3, mid: 6.5, leadDrive: 4.5, leadMaster: 3.5, master: 1.5,
    lead: false, rhythmBright: false, leadBright: false, leadFat: false,
    eq: 'in', eq80: 1, eq240: 0, eq750: 0, eq2200: 1.5, eq6600: 1,
    ...factoryInput,
  } },
  // Lead mode with little Lead Drive and a mild equaliser.
  { id: 'crunch', name: 'Open Crunch', parameters: {
    volume: 5, treble: 7, bass: 4, mid: 5.5, leadDrive: 3, leadMaster: 3.5, master: 3.7,
    lead: true, rhythmBright: false, leadBright: false, leadFat: false,
    eq: 'in', eq80: 3, eq240: 0, eq750: -2, eq2200: 1, eq6600: 2.5,
    ...factoryInput,
  } },
  // High Lead Drive, Lead Fat and the middle pushed instead of scooped.
  { id: 'lead', name: 'Singing Lead', parameters: {
    volume: 6.5, treble: 6.5, bass: 3, mid: 6.5, leadDrive: 7.5, leadMaster: 3.5, master: 3.1,
    lead: true, rhythmBright: false, leadBright: false, leadFat: true,
    eq: 'in', eq80: 1, eq240: 1, eq750: 2.5, eq2200: 1.5, eq6600: -1,
    ...factoryInput,
  } },
  // The default sound taken further: the 80 and 750 Hz sliders at their ends.
  { id: 'scoop', name: 'Deep Scoop', parameters: {
    volume: 6.5, treble: 8, bass: 2.5, mid: 3, leadDrive: 5.5, leadMaster: 3.5, master: 3.8,
    lead: true, rhythmBright: false, leadBright: true, leadFat: false,
    eq: 'in', eq80: 10, eq240: -1, eq750: -10, eq2200: -1, eq6600: 7.5,
    ...factoryInput,
  } },
  // The valves and tone controls alone, with the equaliser out.
  { id: 'panel', name: 'No Equaliser', parameters: {
    volume: 5.5, treble: 7, bass: 3.5, mid: 6, leadDrive: 5, leadMaster: 3.5, master: 3.6,
    lead: true, rhythmBright: false, leadBright: false, leadFat: false,
    eq: 'out', eq80: 0, eq240: 0, eq750: 0, eq2200: 0, eq6600: 0,
    ...factoryInput,
  } },
];
