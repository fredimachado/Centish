import type { PluginState } from '@soundor/vst3-host';

// Host state captured from the debug VST3 built from merged #9 on main
// (3568111b5de4472260229abc3bcd009227d1c443, schema version 2, with Gate and Input Boost).
//
// How the two setups were made in the merged #9 editor:
// - Side A (hidden in compareOther): Clean Rhythm with Treble 3.5, Lead Fat On,
//   Input Boost On, Boost Type T808, Boost Level 17.5 dB
//   (Volume 4.0, Treble 3.5, Bass 4.5, Middle 5.5, Lead Drive 4.5, Lead Master 3.5,
//   Master 2.5, Lead Off, Rhythm Bright On, Lead Bright Off, Lead Fat On,
//   EQ In, 80: 2.0, 240: 0.0, 750: -2.0, 2200: 1.0, 6600: 3.0).
// - Side B (showing): Singing Lead with Lead Drive 8.0, Input Boost Off,
//   Boost Type Treble Boost, Boost Level 0.0 dB
//   (Volume 6.5, Treble 6.5, Bass 3.0, Middle 6.5, Lead Drive 8.0, Lead Master 3.5,
//   Master 3.1, Lead On, Rhythm Bright Off, Lead Bright Off, Lead Fat On,
//   EQ In, 80: 1.0, 240: 1.0, 750: 2.5, 2200: 1.5, 6600: -1.0).
// - Shared setup: Input +2.5 dB, Gate -25.0 dB, Output 0.0 dB, Cab Off, Double Off,
//   Spread 8.5 ms, Bypass Off, Oversampling 8x.
const componentBase64 =
  'eyJ2ZXJzaW9uIjoxLCJraW5kIjoicHJvamVjdCIsInNjaGVtYSI6MiwicGx1Z2luIjp7ImlkIjoibG9jYWwuZnJlZGkuY2VudGlzaCIsInZlcnNpb24iOiIwLjguMCJ9' +
  'LCJwcmVzZXQiOnsic291cmNlIjoiZmFjdG9yeSIsImlkIjoibGVhZCIsIm5hbWUiOiJTaW5naW5nIExlYWQifSwicGFyYW1ldGVycyI6eyJpbnB1dCI6Mi41LCJ2b2x1' +
  'bWUiOjYuNSwidHJlYmxlIjo2LjUsImJhc3MiOjMsIm1pZCI6Ni41LCJsZWFkRHJpdmUiOjgsImxlYWRNYXN0ZXIiOjMuNSwibWFzdGVyIjozLjA5OTk5OTkwNDYzMjU2' +
  'ODQsImxlYWQiOnRydWUsInJoeXRobUJyaWdodCI6ZmFsc2UsImxlYWRCcmlnaHQiOmZhbHNlLCJsZWFkRmF0Ijp0cnVlLCJlcSI6ImluIiwiZXE4MCI6MSwiZXEyNDAi' +
  'OjEsImVxNzUwIjoyLjUsImVxMjIwMCI6MS41LCJlcTY2MDAiOi0xLCJvdXRwdXQiOjAsImRvdWJsZSI6ZmFsc2UsInNwcmVhZCI6OC41LCJieXBhc3MiOmZhbHNlLCJj' +
  'YWIiOmZhbHNlLCJvdmVyc2FtcGxpbmciOiJ4OCIsImdhdGUiOi0yNSwiaW5wdXRCb29zdCI6ZmFsc2UsImJvb3N0VHlwZSI6InRyZWJsZUJvb3N0IiwiYm9vc3RMZXZl' +
  'bCI6MH0sInN0YXRlIjp7ImNvbXBhcmVPdGhlciI6eyJ2b2x1bWUiOjQsInRyZWJsZSI6My41LCJiYXNzIjo0LjUsIm1pZCI6NS41LCJsZWFkRHJpdmUiOjQuNSwibGVh' +
  'ZE1hc3RlciI6My41LCJtYXN0ZXIiOjIuNSwibGVhZCI6ZmFsc2UsInJoeXRobUJyaWdodCI6dHJ1ZSwibGVhZEJyaWdodCI6ZmFsc2UsImxlYWRGYXQiOnRydWUsImVx' +
  'IjoiaW4iLCJlcTgwIjoyLCJlcTI0MCI6MCwiZXE3NTAiOi0yLCJlcTIyMDAiOjEsImVxNjYwMCI6MywiaW5wdXRCb29zdCI6dHJ1ZSwiYm9vc3RUeXBlIjoidDgwOCIs' +
  'ImJvb3N0TGV2ZWwiOjE3LjUsInByZXNldCI6eyJzb3VyY2UiOiJmYWN0b3J5IiwiaWQiOiJjbGVhbiJ9fSwiY29tcGFyZVNpZGUiOiJiIn19';

const controllerBase64 = '';

export function sessionSchema2B(): PluginState {
  return {
    component: Buffer.from(componentBase64, 'base64'),
    controller: Buffer.from(controllerBase64, 'base64'),
  };
}
