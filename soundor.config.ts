import { defineSoundorConfig } from '@soundor/config';
import { vst3Runtime } from '@soundor/vst3-runtime';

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
  editor: { width: 824, height: 324 },
  runtimes: [vst3Runtime()],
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
