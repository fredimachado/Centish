// The UI's entry: `soundor dev` and `soundor build` bundle it, and Soundor's
// runtime runs it inside the plugin view (no browser, no DOM).

import { registerFonts } from '@soundor/components/theme';
import { render } from '@soundor/react';

import { App } from './app/app';

// The strip measures names in the bundled font, which a browser first has to load.
registerFonts()
  .catch((error: unknown) => { console.warn('Centish: the bundled font could not be loaded', error); })
  .then(() => { render(<App />); });
