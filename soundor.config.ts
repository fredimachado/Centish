import { defineSoundorConfig, type Float32Parameter } from '@soundor/config';
import { vst3Runtime } from '@soundor/vst3-runtime';
import { webRuntime } from '@soundor/web-runtime';

import { factoryPresets, neutralInputEq } from './factory-presets';
import manifest from './package.json' with { type: 'json' };
import { pinOnLinux } from './tools/linux-pin';

// Linux only: a host can crash on quit without this (tools/linux-pin.ts says
// why). Soundor's builder evaluates this config in the process that links.
pinOnLinux(process.platform, process.env);

const dial = (label: string, value = 5) => ({
  type: 'float32', label, min: 0, max: 10, step: 0.1, default: value,
} as const);
// Input, Gate and Output trim and gate the amp for the guitar and the session,
// so presets and A/B leave them alone.
const level = (label: string, min: number, max: number, value = 0) => ({
  type: 'float32', label, unit: 'dB', min, max, step: 0.1, default: value, preset: false,
} as const);
const flag = (label: string, value = false) => ({
  type: 'boolean', label, default: value,
} as const);
// A graphic equaliser slider: -10 at the bottom of its travel, 10 at the top.
const slider = (hz: number, value = 0) => ({
  type: 'float32', label: `EQ ${hz}`, min: -10, max: 10, step: 0.1, default: value,
} as const);
const boostOptions = [
  { value: 'neutral',     label: 'Neutral' },
  { value: 't808',        label: 'T808' },
  { value: 'superOd',     label: 'Super OD' },
  { value: 'acBoost',     label: 'AC Boost' },
  { value: 'trebleBoost', label: 'Treble Boost' },
] as const;

const INPUT_EQ_Q_MAX = 4;

// A saved impulse response, as lib/src/ir.rs packs it: a header, the file's
// name and up to 200 ms at 192 kHz of its samples. A session document may hold
// 100,000 values in all, on every runtime, or none of it loads: two of these fit.
const IR_WORDS = 38_434;

const inputEqOptions = [
  { value: 'peaking',   label: 'Peaking' },
  { value: 'lowShelf',  label: 'Low Shelf' },
  { value: 'highShelf', label: 'High Shelf' },
] as const;

function cut(
  label: string,
  min: number,
  max: number,
  off: number,
): Float32Parameter {
  return {
    type: 'float32', label, unit: 'Hz', min, max,
    default: off, mapping: 'log',
    format: e => {
      const nearOff = off === min
        ? e.lt(e.value, min + 0.1)
        : e.gt(e.value, max - 0.1);
      const numeric = e.if(
        nearOff,
        e.fixed(e.value, off === min ? 6 : 3),
        e.fixed(e.value, 1),
      );
      return e.if(e.eq(e.value, off), 'Off', e.concat(numeric, ' Hz'));
    },
    parse: e => {
      const text = e.lower(e.trim(e.text));
      return e.if(
        e.eq(text, 'off'),
        e.float32(off),
        e.parseFloat32(e.removeSuffix(text, 'hz')),
      );
    },
  };
}

const leftInputParameters = {
  inputBoost: flag('Input Boost'),
  boostType: {
    type: 'choice', label: 'Boost Type',
    default: 'neutral', options: boostOptions,
  },
  boostLevel: {
    type: 'float32', label: 'Boost Level', unit: 'dB',
    min: 0, max: 24, step: 0.1, default: 12,
  },
  inEq: flag('Input EQ'),
  inEqType: {
    type: 'choice', label: 'EQ Type',
    default: neutralInputEq.inEqType, options: inputEqOptions,
  },
  inEqFreq: {
    type: 'float32', label: 'EQ Frequency', unit: 'Hz',
    min: 20, max: 20000, default: neutralInputEq.inEqFreq,
    mapping: 'log',
  },
  inEqQ: {
    type: 'float32', label: 'EQ Q',
    min: 0.1, max: INPUT_EQ_Q_MAX, default: neutralInputEq.inEqQ,
    mapping: 'log',
    format: e => e.fixed(e.value, 3), parse: 'default',
  } satisfies Float32Parameter,
  inEqGain: {
    type: 'float32', label: 'EQ Gain', unit: 'dB',
    min: -12, max: 12, step: 0.1, default: neutralInputEq.inEqGain,
  },
  inLowCut: cut('Low Cut', 20, 1000, neutralInputEq.inLowCut),
  inHighCut: cut('High Cut', 1000, 20000, neutralInputEq.inHighCut),
  definition: {
    type: 'float32', label: 'Definition',
    min: -10, max: 10, step: 0.1, default: neutralInputEq.definition,
  },
} as const;

// The crates of macOS's file dialog come without a license file, and Soundor
// does not build without one. It asks for two that are not compiled in: dispatch2,
// optional in objc2-core-foundation, and objc2-uniform-type-identifiers, which
// only rfd has a use for.
const objc2 = { license: 'MIT', file: './licenses/objc2.md' };

export default defineSoundorConfig({
  plugin: {
    id: 'local.fredi.centish',
    name: 'Centish',
    // release-please bumps package.json; the plugin reports that version.
    version: manifest.version,
    kind: 'effect',
    categories: ['distortion'],
    vendor: { name: 'Centish' },
  },
  audio: {
    buses: {
      input: { direction: 'input', name: 'Guitar' },
      output: { direction: 'output', name: 'Cabinet' },
    },
    layouts: {
      mono: { input: 'mono', output: 'mono' },
      guitar: { input: 'mono', output: 'stereo' },
      stereo: { input: 'stereo', output: 'stereo' },
    },
    // The amp starts in mono. Reserve a second output for switching Double live.
    defaultLayout: 'guitar',
    // What the valve stages take to recover after the hardest drive (0.5 s),
    // then the length of a loaded impulse response.
    tail: { mode: 'dynamic' },
  },
  licenses: {
    crates: {
      block2: objc2,
      dispatch2: objc2,
      objc2,
      'objc2-app-kit': objc2,
      'objc2-core-foundation': objc2,
      'objc2-encode': objc2,
      'objc2-foundation': objc2,
      'objc2-uniform-type-identifiers': objc2,
    },
  },
  // Resizable, drawn larger or smaller with its layout intact: a DAW can resize it
  // and Centish Live's Size list scales it, from three quarters to three times.
  editor: {
    width: 1200,
    height: 768,
    resizable: true,
    minWidth: 900,
    minHeight: 576,
    maxWidth: 3600,
    maxHeight: 2304,
  },
  // The same amp in the browser: its Rust crate runs as WebAssembly in an
  // AudioWorklet, and web/inputs.ts lists what can feed it.
  runtimes: [vst3Runtime(), webRuntime({ inputs: './web/inputs.ts' })],
  native: {
    types: {
      IrSide: { enum: ['left', 'right'] },
      // A file ready to play. `state` is what irLeft or irRight is to hold, and
      // `right` what irRight is, for both channels of a stereo file. `stereo` says
      // that the file has two, if only its left one was asked for. `trim` matches
      // it to the built-in cabinet, in tenths of a dB, as far as a trim goes:
      // `clamped` when that is not far enough. `error` is empty when it worked, or
      // was cancelled.
      IrResult: { struct: {
        loaded: 'boolean', state: 'buffer<uint32>', truncated: 'boolean', error: 'string',
        right: 'buffer<uint32>', stereo: 'boolean', trim: 'int16', clamped: 'boolean',
      } },
    },
    // They return the state for the editor to set: what a controller sets itself
    // is not recorded in the VST3's History.
    methods: {
      // Asks for a WAV with the system's file dialog (VST3 and Centish Live). Both
      // channels of a stereo file are read for `linked` cabinets, else its left one.
      chooseIr: { args: { side: 'IrSide', linked: 'boolean' }, returns: 'IrResult', async: true },
      // Takes a WAV's bytes: what a browser's file input gives.
      loadIr: {
        args: { side: 'IrSide', linked: 'boolean', name: 'string', wav: 'buffer<uint8>' },
        returns: 'IrResult', async: true,
      },
      // Prepares what the state holds, after any change of it, for the rates in
      // use and the editor's: a browser's processing cannot tell its own. 0: unknown.
      syncIrs: { args: { rate: 'float64' } },
      // A trim, in tenths of a dB, heard while the player still moves it, which the
      // state is not told until the end. `mask` says whose: 1 the left's, 2 the
      // right's, 3 both, as linked cabinets and stereo pairs have it; 0 ends it.
      // `left` and `right` are the ids of the responses meant. It ends by itself
      // unless it is said again: hold it by a call every 100 ms or so.
      previewIrTrim: { args: { mask: 'uint32', left: 'uint32', right: 'uint32', trim: 'int16' } },
    },
    // Kernels for the rates in use, for a state that changes while playing.
    resources: {
      irLeftKernel: { type: 'buffer<float32>' },
      irRightKernel: { type: 'buffer<float32>' },
      // What previewIrTrim said last: the number of the call, then its arguments, as
      // the bits they have. Empty for none.
      irTrimPreview: { type: 'buffer<int32>' },
    },
    streams: {
      inputPeak: { type: 'float32' },
      outputPeak: { type: 'float32' },
      gateGain: { type: 'float32' },
      // What the cabinets play: the left's and the right's response (0 is the
      // built-in one), then a set of flags each: 1 it is being faded to, 2 the
      // state's waits for its kernel, 4 the state's is damaged.
      irPlayback: { type: 'buffer<uint32>', maxLength: 4 },
    },
  },
  // Settings of the amp's front panel: what a preset and an A/B setup hold.
  presets: factoryPresets,
  schema: {
    version: 5,
    types: {
      CompareSide: { enum: ['a', 'b'] },
      // The EQ parameter's option values.
      EqMode: { enum: ['in', 'out', 'auto'] },
      // The Boost Type parameter's option values.
      BoostMode: { enum: boostOptions.map(option => option.value) },
      // The Input EQ Type parameter's option values.
      InEqMode: { enum: inputEqOptions.map(option => option.value) },
      // Which preset a setup was on: soundor:presets' PresetRef.
      PresetSource: { enum: ['factory', 'user'] },
      SlotPreset: { struct: { source: 'PresetSource', id: 'string' } },
      // The setup A/B keeps behind the one showing: the front panel, by
      // parameter id, and the preset it was on (null for none). Saved with
      // sessions, so a member stays once released.
      CompareSnapshot: { struct: {
        volume: 'float32', treble: 'float32', bass: 'float32', mid: 'float32',
        leadDrive: 'float32', leadMaster: 'float32', master: 'float32',
        lead: 'boolean', rhythmBright: 'boolean', leadBright: 'boolean', leadFat: 'boolean',
        eq: 'EqMode', eq80: 'float32', eq240: 'float32', eq750: 'float32',
        eq2200: 'float32', eq6600: 'float32',
        inputBoost: 'boolean', boostType: 'BoostMode', boostLevel: 'float32',
        inEq: 'boolean', inEqType: 'InEqMode', inEqFreq: 'float32', inEqQ: 'float32',
        inEqGain: 'float32', inLowCut: 'float32', inHighCut: 'float32', definition: 'float32',
        rightInputBoost: 'boolean', rightBoostType: 'BoostMode', rightBoostLevel: 'float32',
        rightInEq: 'boolean', rightInEqType: 'InEqMode', rightInEqFreq: 'float32', rightInEqQ: 'float32',
        rightInEqGain: 'float32', rightInLowCut: 'float32', rightInHighCut: 'float32', rightDefinition: 'float32',
        preset: 'SlotPreset?',
      } },
    },
    // A/B: the parameters are the setup showing, compareOther the other one
    // (null until B is first used). A preset load leaves both alone.
    state: {
      compareSide: { type: 'CompareSide', default: 'a' },
      compareOther: { type: 'CompareSnapshot?', default: null },
      // The cabinets' impulse responses, embedded; empty is the built-in one.
      // Session settings like Cab and Double, so presets and A/B leave them alone.
      irLeft: { type: 'uint32[]', maxLength: IR_WORDS, default: [], audio: true },
      irRight: { type: 'uint32[]', maxLength: IR_WORDS, default: [], audio: true },
      // What each response is turned up by, in tenths of a dB: -360 to 120, and
      // anything else plays as 0. The built-in cabinet has no trim.
      irLeftTrim: { type: 'int16', default: 0, audio: true },
      irRightTrim: { type: 'int16', default: 0, audio: true },
      // Both voices play irLeft at irLeftTrim; the right's stay stored.
      irLinked: { type: 'boolean', default: true, audio: true },
      // Unlinked, the two are the channels of one file: they change together, both
      // at irLeftTrim.
      irStereo: { type: 'boolean', default: false, audio: true },
    },
    // The front panel of the preamp the amp is modelled on, then Centish's own.
    // The defaults are the settings matched to the reference recording.
    parameters: {
      input: level('Input', -24, 24),
      volume: dial('Volume', 5.5),
      treble: dial('Treble', 8),
      bass: dial('Bass', 2),
      mid: dial('Middle', 4),
      leadDrive: dial('Lead Drive', 5),
      leadMaster: dial('Lead Master', 3.5),
      master: dial('Master', 4),
      lead: flag('Lead', true),
      rhythmBright: flag('Rhythm Bright'),
      leadBright: flag('Lead Bright'),
      leadFat: flag('Lead Fat'),
      // Auto switches the equaliser in with Lead, as the amp's footswitch does.
      eq: {
        type: 'choice', label: 'EQ', default: 'in',
        options: [
          { value: 'in', label: 'In' },
          { value: 'out', label: 'Out' },
          { value: 'auto', label: 'Auto' },
        ],
      },
      eq80: slider(80, 9.5),
      eq240: slider(240, -0.5),
      eq750: slider(750, -8),
      eq2200: slider(2200, -5.5),
      eq6600: slider(6600, 7),
      output: level('Output', -36, 12),
      // Double and Cab route the amp's output: the setup around it, not a preset's.
      double: { ...flag('Double'), preset: false },
      // How far behind the first the second take plays, on average: its timing
      // drifts around this, by up to about 30 percent either way.
      spread: {
        type: 'float32', label: 'Spread', unit: 'ms', min: 3, max: 20, step: 0.1, default: 6,
        preset: false,
      },
      bypass: { type: 'boolean', label: 'Bypass', default: false, role: 'bypass' },
      cab: { ...flag('Cab', true), preset: false },
      // How many times the session's rate the valve stages run at. More is
      // cleaner in the highs and costs more processor time.
      oversampling: {
        type: 'choice', label: 'Oversampling', default: 'x8',
        options: [
          { value: 'x4', label: '4x' },
          { value: 'x8', label: '8x' },
          { value: 'x16', label: '16x' },
        ],
        preset: false,
      },
      // Level after Input above which the gate is fully open; minimum is Off.
      gate: {
        ...level('Gate', -90, -20, -40),
        format: e => e.if(
          e.eq(e.value, -90),
          'Off',
          e.concat(e.fixed(e.value, 1), ' dB'),
        ),
        parse: e => {
          const text = e.lower(e.trim(e.text));
          return e.if(
            e.eq(text, 'off'),
            e.float32(-90),
            e.parseFloat32(e.removeSuffix(text, 'db')),
          );
        },
      } satisfies Float32Parameter,
      ...leftInputParameters,
      rightInputBoost: { ...leftInputParameters.inputBoost, label: 'Input Boost R' },
      rightBoostType: { ...leftInputParameters.boostType, label: 'Boost Type R' },
      rightBoostLevel: { ...leftInputParameters.boostLevel, label: 'Boost Level R' },
      rightInEq: { ...leftInputParameters.inEq, label: 'Input EQ R' },
      rightInEqType: { ...leftInputParameters.inEqType, label: 'EQ Type R' },
      rightInEqFreq: { ...leftInputParameters.inEqFreq, label: 'EQ Frequency R' },
      rightInEqQ: { ...leftInputParameters.inEqQ, label: 'EQ Q R' },
      rightInEqGain: { ...leftInputParameters.inEqGain, label: 'EQ Gain R' },
      rightInLowCut: { ...leftInputParameters.inLowCut, label: 'Low Cut R' },
      rightInHighCut: { ...leftInputParameters.inHighCut, label: 'High Cut R' },
      rightDefinition: { ...leftInputParameters.definition, label: 'Definition R' },
    },
  },
});
