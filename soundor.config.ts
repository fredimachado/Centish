import { defineSoundorConfig } from '@soundor/config';
import { vst3Runtime } from '@soundor/vst3-runtime';
import { webRuntime } from '@soundor/web-runtime';

import manifest from './package.json' with { type: 'json' };

const dial = (label: string, value = 5) => ({
  type: 'float32', label, min: 0, max: 10, step: 0.1, default: value,
} as const);
const level = (label: string, min: number, max: number, value = 0) => ({
  type: 'float32', label, unit: 'dB', min, max, step: 0.1, default: value,
} as const);
const flag = (label: string, value = false) => ({
  type: 'boolean', label, default: value,
} as const);
// A graphic equaliser slider: -10 at the bottom of its travel, 10 at the top.
const slider = (hz: number, value = 0) => ({
  type: 'float32', label: `EQ ${hz}`, min: -10, max: 10, step: 0.1, default: value,
} as const);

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
    // What the valve stages take to recover after the hardest drive.
    tail: { mode: 'fixed', seconds: 0.5 },
  },
  // Resizable, drawn larger or smaller with its layout intact: a DAW can resize it
  // and Centish Live's Size list scales it, from three quarters to three times.
  editor: {
    width: 1000,
    height: 560,
    resizable: true,
    minWidth: 750,
    minHeight: 420,
    maxWidth: 3000,
    maxHeight: 1680,
  },
  // The same amp in the browser: its Rust crate runs as WebAssembly in an
  // AudioWorklet, and web/inputs.ts lists what can feed it.
  runtimes: [vst3Runtime(), webRuntime({ inputs: './web/inputs.ts' })],
  native: { streams: {
    inputPeak: { type: 'float32' },
    outputPeak: { type: 'float32' },
  } },
  schema: {
    // The front panel of the preamp the amp is modelled on, then Centish's own.
    // The defaults are the settings matched to the reference recording.
    parameters: {
      input: level('Input', -24, 24),
      volume: dial('Volume', 5.5),
      treble: dial('Treble', 8),
      bass: dial('Bass', 5.5),
      mid: dial('Middle', 4),
      leadDrive: dial('Lead Drive', 4.5),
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
      eq80: slider(80, 8.5),
      eq240: slider(240, -3.5),
      eq750: slider(750, -7.5),
      eq2200: slider(2200, -3.5),
      eq6600: slider(6600, 7),
      output: level('Output', -36, 12),
      double: flag('Double'),
      bypass: { type: 'boolean', label: 'Bypass', default: false, role: 'bypass' },
      cab: flag('Cab', true),
      // How many times the session's rate the valve stages run at. More is
      // cleaner in the highs and costs more processor time.
      oversampling: {
        type: 'choice', label: 'Oversampling', default: 'x8',
        options: [
          { value: 'x4', label: '4x' },
          { value: 'x8', label: '8x' },
          { value: 'x16', label: '16x' },
        ],
      },
    },
  },
});
