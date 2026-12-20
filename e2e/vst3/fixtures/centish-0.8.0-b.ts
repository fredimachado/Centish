import type { PluginState } from '@soundor/vst3-host';

// Host state captured from the debug VST3 built from tag v0.8.0
// (467c61eed27a87d8322ec9ac83280ea540141011, schema version 1, pre-Gate).
//
// How the two setups were made in the v0.8.0 editor:
// - Side A (hidden in compareOther): Clean Rhythm with Treble 2.5 and Lead Fat On
//   (Volume 4.0, Treble 2.5, Bass 4.5, Middle 5.5, Lead Drive 4.5, Lead Master 3.5,
//   Master 2.5, Lead Off, Rhythm Bright On, Lead Bright Off, Lead Fat On,
//   EQ In, 80: 2.0, 240: 0.0, 750: -2.0, 2200: 1.0, 6600: 3.0).
// - Side B (showing): Open Crunch with Lead Drive 6.5
//   (Volume 5.0, Treble 7.0, Bass 4.0, Middle 5.5, Lead Drive 6.5, Lead Master 3.5,
//   Master 3.7, Lead On, Rhythm Bright Off, Lead Bright Off, Lead Fat Off,
//   EQ In, 80: 3.0, 240: 0.0, 750: -2.0, 2200: 1.0, 6600: 2.5).
// - Shared setup: Input +3.0 dB, Output 0.0 dB, Cab Off, Double Off, Spread 6.0 ms,
//   Bypass Off, Oversampling 8x.
const componentBase64 =
  'eyJ2ZXJzaW9uIjoxLCJraW5kIjoicHJvamVjdCIsInNjaGVtYSI6MSwicGx1Z2luIjp7ImlkIjoibG9jYWwuZnJlZGkuY2VudGlzaCIsInZlcnNpb24iOiIwLjguMCJ9' +
  'LCJwcmVzZXQiOnsic291cmNlIjoiZmFjdG9yeSIsImlkIjoiY3J1bmNoIiwibmFtZSI6Ik9wZW4gQ3J1bmNoIn0sInBhcmFtZXRlcnMiOnsiaW5wdXQiOjMsInZvbHVt' +
  'ZSI6NSwidHJlYmxlIjo3LCJiYXNzIjo0LCJtaWQiOjUuNSwibGVhZERyaXZlIjo2LjUsImxlYWRNYXN0ZXIiOjMuNSwibWFzdGVyIjozLjcwMDAwMDA0NzY4MzcxNiwi' +
  'bGVhZCI6dHJ1ZSwicmh5dGhtQnJpZ2h0IjpmYWxzZSwibGVhZEJyaWdodCI6ZmFsc2UsImxlYWRGYXQiOmZhbHNlLCJlcSI6ImluIiwiZXE4MCI6MywiZXEyNDAiOjAs' +
  'ImVxNzUwIjotMiwiZXEyMjAwIjoxLCJlcTY2MDAiOjIuNSwib3V0cHV0IjowLCJkb3VibGUiOmZhbHNlLCJzcHJlYWQiOjYsImJ5cGFzcyI6ZmFsc2UsImNhYiI6ZmFs' +
  'c2UsIm92ZXJzYW1wbGluZyI6Ing4In0sInN0YXRlIjp7ImNvbXBhcmVPdGhlciI6eyJ2b2x1bWUiOjQsInRyZWJsZSI6Mi41LCJiYXNzIjo0LjUsIm1pZCI6NS41LCJs' +
  'ZWFkRHJpdmUiOjQuNSwibGVhZE1hc3RlciI6My41LCJtYXN0ZXIiOjIuNSwibGVhZCI6ZmFsc2UsInJoeXRobUJyaWdodCI6dHJ1ZSwibGVhZEJyaWdodCI6ZmFsc2Us' +
  'ImxlYWRGYXQiOnRydWUsImVxIjoiaW4iLCJlcTgwIjoyLCJlcTI0MCI6MCwiZXE3NTAiOi0yLCJlcTIyMDAiOjEsImVxNjYwMCI6MywicHJlc2V0Ijp7InNvdXJjZSI6' +
  'ImZhY3RvcnkiLCJpZCI6ImNsZWFuIn19LCJjb21wYXJlU2lkZSI6ImIifX0=';

const controllerBase64 = '';

export function session080B(): PluginState {
  return {
    component: Buffer.from(componentBase64, 'base64'),
    controller: Buffer.from(controllerBase64, 'base64'),
  };
}
