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
    tail: { mode: 'fixed', seconds: 0.18 },
  },
  // Resizable, drawn larger or smaller with its layout intact: a DAW can resize it
  // and Centish Live's Size list scales it, from three quarters to three times.
  editor: {
    width: 824,
    height: 324,
    resizable: true,
    minWidth: 618,
    minHeight: 243,
    maxWidth: 2472,
    maxHeight: 972,
  },
  // The same amp in the browser: its Rust crate runs as WebAssembly in an
  // AudioWorklet, and web/inputs.ts lists what can feed it.
  runtimes: [vst3Runtime(), webRuntime({ inputs: './web/inputs.ts' })],
  native: { streams: {
    inputPeak: { type: 'float32' },
    outputPeak: { type: 'float32' },
  } },
  schema: {
    parameters: {
      input: level('Input', -24, 24),
      gain: dial('Gain', 4),
      bass: dial('Bass'),
      mid: dial('Mid'),
      treble: dial('Treble'),
      presence: dial('Presence'),
      output: level('Output', -36, 12),
      double: { type: 'boolean', label: 'Double', default: false },
      bypass: { type: 'boolean', label: 'Bypass', default: false, role: 'bypass' },
      cab: { type: 'boolean', label: 'Cab', default: true },
    },
  },
});
