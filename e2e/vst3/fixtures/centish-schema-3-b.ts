import type { PluginState } from '@soundor/vst3-host';

// Host state captured from the baseline debug VST3 at 54c350c
// (54c350c23b81e84b1505eda582c77bb06fa25ad3, schema version 3).
// Built with npm run test:vst3 (soundor build vst3 --debug), then launched at
// 48000 Hz through @soundor/driver/vst3, as in tools/look.mjs.
//
// Exact construction in a fresh editor, starting with Default on A:
// - Set shared Input +2.5 dB, Gate -25.0 dB, Spread 8.5 ms and Cab Off.
// - Pick Clean Rhythm from the preset menu on A. Set Treble 3.5, Lead Fat On,
//   Input Boost On, Boost Type T808 (normalized 0.25), Boost Level 17.3 dB,
//   Input EQ On, EQ Type Low Shelf (normalized 0.5), EQ Frequency 800 Hz,
//   EQ Q 1.8, EQ Gain +6.2 dB, Low Cut 300 Hz, High Cut 7000 Hz, Definition +4.5.
// - Switch to B, pick Singing Lead. Set Lead Drive 8.0, Input Boost On,
//   Boost Type Treble Boost (normalized 1), Boost Level 4.5 dB, Input EQ On,
//   EQ Type High Shelf (normalized 1), EQ Frequency 3200 Hz, EQ Q 2.8,
//   EQ Gain -4.2 dB, Low Cut 90 Hz, High Cut 12000 Hz, Definition -5.4.
// - Wait for the Singing Lead, modified preset menu, open Input, then capture host.getState()
//   with B showing and A hidden. Encode each returned Uint8Array with
//   Buffer.from(bytes).toString('base64'); preserve the empty controller stream.
// All other values retain their preset/default values. Shared Output 0.0 dB,
// Double Off, Bypass Off and Oversampling 8x. Recreate, setState before opening
// the editor, then verify B and switch to A: both match the pre-capture reads.
const componentBase64 =
  'eyJ2ZXJzaW9uIjoxLCJraW5kIjoicHJvamVjdCIsInNjaGVtYSI6MywicGx1Z2luIjp7ImlkIjoibG9jYWwuZnJlZGkuY2VudGlzaCIsInZlcnNpb24iOiIw' +
  'LjkuMCJ9LCJwcmVzZXQiOnsic291cmNlIjoiZmFjdG9yeSIsImlkIjoibGVhZCIsIm5hbWUiOiJTaW5naW5nIExlYWQifSwicGFyYW1ldGVycyI6eyJpbnB1' +
  'dCI6Mi41LCJ2b2x1bWUiOjYuNSwidHJlYmxlIjo2LjUsImJhc3MiOjMsIm1pZCI6Ni41LCJsZWFkRHJpdmUiOjgsImxlYWRNYXN0ZXIiOjMuNSwibWFzdGVy' +
  'IjozLjA5OTk5OTkwNDYzMjU2ODQsImxlYWQiOnRydWUsInJoeXRobUJyaWdodCI6ZmFsc2UsImxlYWRCcmlnaHQiOmZhbHNlLCJsZWFkRmF0Ijp0cnVlLCJl' +
  'cSI6ImluIiwiZXE4MCI6MSwiZXEyNDAiOjEsImVxNzUwIjoyLjUsImVxMjIwMCI6MS41LCJlcTY2MDAiOi0xLCJvdXRwdXQiOjAsImRvdWJsZSI6ZmFsc2Us' +
  'InNwcmVhZCI6OC41LCJieXBhc3MiOmZhbHNlLCJjYWIiOmZhbHNlLCJvdmVyc2FtcGxpbmciOiJ4OCIsImdhdGUiOi0yNSwiaW5wdXRCb29zdCI6dHJ1ZSwi' +
  'Ym9vc3RUeXBlIjoidHJlYmxlQm9vc3QiLCJib29zdExldmVsIjo0LjUsImluRXEiOnRydWUsImluRXFUeXBlIjoiaGlnaFNoZWxmIiwiaW5FcUZyZXEiOjMy' +
  'MDAsImluRXFRIjoyLjc5OTk5OTk1MjMxNjI4NCwiaW5FcUdhaW4iOi00LjE5OTk5OTgwOTI2NTEzNywiaW5Mb3dDdXQiOjkwLCJpbkhpZ2hDdXQiOjEyMDAw' +
  'LCJkZWZpbml0aW9uIjotNS40MDAwMDAwOTUzNjc0MzJ9LCJzdGF0ZSI6eyJjb21wYXJlT3RoZXIiOnsidm9sdW1lIjo0LCJ0cmVibGUiOjMuNSwiYmFzcyI6' +
  'NC41LCJtaWQiOjUuNSwibGVhZERyaXZlIjo0LjUsImxlYWRNYXN0ZXIiOjMuNSwibWFzdGVyIjoyLjUsImxlYWQiOmZhbHNlLCJyaHl0aG1CcmlnaHQiOnRy' +
  'dWUsImxlYWRCcmlnaHQiOmZhbHNlLCJsZWFkRmF0Ijp0cnVlLCJlcSI6ImluIiwiZXE4MCI6MiwiZXEyNDAiOjAsImVxNzUwIjotMiwiZXEyMjAwIjoxLCJl' +
  'cTY2MDAiOjMsImlucHV0Qm9vc3QiOnRydWUsImJvb3N0VHlwZSI6InQ4MDgiLCJib29zdExldmVsIjoxNy4yOTk5OTkyMzcwNjA1NDcsImluRXEiOnRydWUs' +
  'ImluRXFUeXBlIjoibG93U2hlbGYiLCJpbkVxRnJlcSI6ODAwLCJpbkVxUSI6MS43OTk5OTk5NTIzMTYyODQyLCJpbkVxR2FpbiI6Ni4xOTk5OTk4MDkyNjUx' +
  'MzcsImluTG93Q3V0IjozMDAsImluSGlnaEN1dCI6NzAwMCwiZGVmaW5pdGlvbiI6NC41LCJwcmVzZXQiOnsic291cmNlIjoiZmFjdG9yeSIsImlkIjoiY2xl' +
  'YW4ifX0sImNvbXBhcmVTaWRlIjoiYiJ9fQ==';

const controllerBase64 = '';

export function sessionSchema3B(): PluginState {
  return {
    component: Buffer.from(componentBase64, 'base64'),
    controller: Buffer.from(controllerBase64, 'base64'),
  };
}
