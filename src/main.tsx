// The UI's entry: `soundor dev` and `soundor build` bundle it, and Soundor's
// runtime runs it inside the plugin view (no browser, no DOM).

import { registerFonts } from '@soundor/components/theme';
import { render } from '@soundor/react';
import { environment } from 'soundor:host';

import { App } from './app/app';

// Soundor lays text out again when a browser says "loadingdone". WebKit does not
// say it, and the others only once no font is on its way any more, which is never
// if one request is not answered. So it is said of each font that comes.
if (environment.format === 'web') {
  interface Fonts extends Iterable<{ readonly loaded: Promise<unknown> }> { dispatchEvent(event: Event): void }
  const { fonts } = (globalThis as unknown as { document: { fonts: Fonts } }).document;
  // Puts them all in the page. One that is lost leaves the letters of the system's font.
  registerFonts().catch(() => {});
  for (const { loaded } of fonts) loaded.then(() => fonts.dispatchEvent(new Event('loadingdone')), () => {});
}

render(<App />);
