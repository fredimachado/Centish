import { history } from 'soundor:history';
import { environment, getHostState, subscribeHostState } from 'soundor:host';
import { chooseIr, loadIr, syncIrs, type IrResult, type IrSide } from 'soundor:native';
import { state } from 'soundor:state';

// The impulse responses the state holds (lib/src/ir.rs packs them), and how
// each runtime asks for a file.

/** The name of a packed response, or null for the built-in cabinet. */
export function irName(words: readonly number[]): string | null {
  if (words.length < 5) return null;
  const bytes = words.slice(4, 4 + Math.ceil(words[3]! / 4))
    .flatMap(word => [word & 255, (word >>> 8) & 255, (word >>> 16) & 255, word >>> 24])
    .slice(0, words[3]);
  return decodeURIComponent(bytes.map(byte => `%${byte.toString(16).padStart(2, '0')}`).join(''));
}

/** What a browser has and the plugin's runtime does not. */
interface Page {
  createElement(tag: 'input'): {
    type: string; accept: string; click(): void;
    readonly files: ArrayLike<{ name: string; arrayBuffer(): Promise<ArrayBuffer> }>;
    addEventListener(type: 'change' | 'cancel', listener: () => void): void;
  };
}

async function chooseInBrowser(side: IrSide): Promise<IrResult> {
  const input = (globalThis as unknown as { document: Page }).document.createElement('input');
  input.type = 'file';
  input.accept = '.wav,audio/wav';
  const file = await new Promise<ArrayLike<{ name: string; arrayBuffer(): Promise<ArrayBuffer> }>[number] | undefined>(
    resolve => {
      input.addEventListener('change', () => resolve(input.files[0]));
      input.addEventListener('cancel', () => resolve(undefined));
      input.click();
    });
  if (!file) return { loaded: false, state: new Uint32Array(), truncated: false, error: '' };
  return loadIr(side, file.name.replace(/\.wav$/i, ''), new Uint8Array(await file.arrayBuffer()));
}

const fields = { left: state.irLeft, right: state.irRight };

/** Asks for a WAV and loads it into `side`, as one undo step. Resolves to what to tell the user. */
export async function load(side: IrSide): Promise<string> {
  const done = await (environment.format === 'web' ? chooseInBrowser(side) : chooseIr(side));
  if (done.loaded) fields[side].set([...done.state], { history: { label: 'Load IR' } });
  return done.error || (done.truncated ? 'Cut to its first 200 ms.' : '');
}

export const clear = (side: IrSide) => fields[side].set([], { history: { label: 'Use built-in cabinet' } });

/** Unlinking starts an empty right side from the left's response. */
export function link(linked: boolean) {
  history.transaction(linked ? 'Link cabinets' : 'Unlink cabinets', () => {
    if (!linked && !state.irRight.get().length) state.irRight.set(state.irLeft.get());
    state.irLinked.set(linked);
  });
}

/**
 * Keeps the processing's kernels up with the state as it is now, with every
 * change of it, an undo's too, and with the host's sample rate: in a browser
 * nothing else tells the controller.
 */
export function follow() {
  let rate = getHostState().sampleRate;
  let due = false;
  let following = true;
  // Once for all that a transaction changes, when it is over.
  const sync = () => {
    if (due) return;
    due = true;
    queueMicrotask(() => {
      due = false;
      if (following) syncIrs(rate);
    });
  };
  const stops = [
    ...[state.irLeft, state.irRight, state.irLinked].map(field => field.subscribe(sync)),
    // Told of every move of the transport too.
    subscribeHostState(host => {
      if (host.sampleRate === rate) return;
      rate = host.sampleRate;
      sync();
    }),
  ];
  sync();
  return () => {
    following = false;
    stops.forEach(stop => stop());
  };
}
