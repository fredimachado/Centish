import { history } from 'soundor:history';
import { environment, getHostState, subscribeHostState } from 'soundor:host';
import { chooseIr, loadIr, syncIrs, type IrResult, type IrSide } from 'soundor:native';
import { state } from 'soundor:state';
import { closeGestures } from './gestures';

// The cabinets the state holds, what the player does with them, and how each
// runtime asks for a file. Every action is one History step and writes all six
// fields, so that none is left over from what was there before.

/** An impulse response as lib/src/ir.rs packs it. */
type Response = { words: readonly number[]; id: number; name: string };
/** `trim` is in tenths of a dB. */
type Cabinet =
  | { kind: 'builtIn' }
  | { kind: 'response'; response: Response; trim: number };

type Cabinets =
  | { kind: 'linked'; left: Cabinet }
  | { kind: 'independent'; left: Cabinet; right: Cabinet }
  /** The channels of one file, at one level. */
  | { kind: 'stereo'; left: Response; right: Response; trim: number };

const builtIn: Cabinet = { kind: 'builtIn' };

const MAX_NAME = 120;
const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Null for no response, and for words that are none. Its samples are not looked
 * at: one damaged there plays as the built-in cabinet (lib/src/ir.rs), and stays
 * in the session until the player replaces it.
 */
function readResponse(words: readonly number[]): Response | null {
  const [format, , id = 0, length = 0] = words;
  const samples = 4 + Math.ceil(length / 4);
  if (format !== 1 || length > MAX_NAME || words.length <= samples) return null;
  const bytes = new Uint8Array(Uint32Array.from(words.slice(4, samples)).buffer, 0, length);
  try {
    return { words, id, name: utf8.decode(bytes) };
  } catch {
    return null;
  }
}

/** What to call the response a state field holds, or null for the built-in cabinet. */
export function irName(words: readonly number[]): string | null {
  if (!words.length) return null;
  const response = readResponse(words);
  return response ? response.name || 'Unnamed response' : 'Damaged response';
}

function cabinet(words: readonly number[], trim: number): Cabinet {
  const response = readResponse(words);
  // The processing plays a trim out of its range as 0, too.
  return response ? { kind: 'response', response, trim: trim >= -360 && trim <= 120 ? trim : 0 } : builtIn;
}

/** What the state's fields amount to, in any combination an older or damaged session has. */
function readCabinets(): Cabinets {
  const shared = state.irLeftTrim.get();
  const left = cabinet(state.irLeft.get(), shared);
  if (state.irLinked.get()) return { kind: 'linked', left };
  const stereo = state.irStereo.get();
  const right = cabinet(state.irRight.get(), stereo ? shared : state.irRightTrim.get());
  return stereo && left.kind === 'response' && right.kind === 'response'
    ? { kind: 'stereo', left: left.response, right: right.response, trim: left.trim }
    : { kind: 'independent', left, right };
}

/** What each side plays. */
function sides(value: Cabinets): Record<IrSide, Cabinet> {
  switch (value.kind) {
    case 'linked': return { left: value.left, right: value.left };
    case 'independent': return { left: value.left, right: value.right };
    case 'stereo': return {
      left: { kind: 'response', response: value.left, trim: value.trim },
      right: { kind: 'response', response: value.right, trim: value.trim },
    };
  }
}

/** Run inside a History transaction. */
function writeCabinets(value: Cabinets): void {
  const { left } = sides(value);
  const right = value.kind === 'linked' ? builtIn : sides(value).right;
  const words = (side: Cabinet) => side.kind === 'response' ? [...side.response.words] : [];
  const trim = (side: Cabinet) => side.kind === 'response' ? side.trim : 0;
  state.irLeft.set(words(left));
  state.irRight.set(words(right));
  state.irLeftTrim.set(trim(left));
  state.irRightTrim.set(value.kind === 'stereo' ? 0 : trim(right));
  state.irLinked.set(value.kind === 'linked');
  state.irStereo.set(value.kind === 'stereo');
}

/** These cabinets with another one on `side`: on both while they are linked. */
function replace(side: IrSide, next: Cabinet): Cabinets {
  const value = readCabinets();
  return value.kind === 'linked'
    ? { kind: 'linked', left: next }
    : { kind: 'independent', ...sides(value), [side]: next };
}

/** What to tell the player of each side, apart from the names. Empty for nothing. */
type Notices = Readonly<Record<IrSide, string>>;
const silence: Notices = { left: '', right: '' };
let notices = silence;
const readers = new Set<() => void>();

function tell(next: Partial<Notices>) {
  notices = { ...notices, ...next };
  readers.forEach(reader => reader());
}

export const getNotices = () => notices;
export function subscribeNotices(reader: () => void) {
  readers.add(reader);
  return () => { readers.delete(reader); };
}

/** One request for a file, as it was made: only the object itself is the request. */
type Owner = { side: IrSide; linked: boolean };
type Import =
  | { kind: 'idle' }
  | { kind: 'desktopBusy'; owner: Owner }
  | { kind: 'webChoosing'; owner: Owner }
  | { kind: 'webLoading'; owner: Owner };

const idle: Import = { kind: 'idle' };
/** The one request whose file may still land. */
let loading: Import = idle;
/** The last request made, whether or not its file may still land. */
let latest: Owner | undefined;
/** Requests of this editor that are not over. */
const unanswered = new Set<Owner>();

/** Replaces what is said of the sides `owner` is about. */
const say = ({ side, linked }: Owner, text: string) => tell({ ...(linked && silence), [side]: text });

function invalidateLoad(): void {
  loading = idle;
}

const look = () => [
  state.irLeft.get(), state.irRight.get(), state.irLeftTrim.get(), state.irRightTrim.get(),
  state.irLinked.get(), state.irStereo.get(),
  // Another object after each restore, of the same session as well.
  state.lastRestore(),
];
/** The cabinets as this module last saw or left them. */
let seen: readonly unknown[] = [];

const same = (a: unknown, b: unknown) => a === b
  || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));

/**
 * Takes in a change of the cabinets that is not one of the actions here: an
 * undo, a redo or a restore. The VST3 tells a field's subscribers of a change
 * only later, so whatever depends on it looks for itself instead of waiting.
 */
function reconcile() {
  const now = look();
  if (now.every((value, i) => same(value, seen[i]))) return;
  seen = now;
  invalidateLoad();
  tell(silence);
}

const owns = (owner: Owner) => {
  reconcile();
  return loading.kind !== 'idle' && loading.owner === owner;
};

function commit(label: string, value: Cabinets) {
  closeGestures(() => {
    // Before the fields' subscribers hear of it.
    invalidateLoad();
    history.transaction(label, () => writeCabinets(value));
    seen = look();
  });
}

/** What a browser has and the plugin's runtime does not. */
interface Page {
  createElement(tag: 'input'): {
    type: string; accept: string; click(): void;
    readonly files: ArrayLike<{ name: string; arrayBuffer(): Promise<ArrayBuffer> }>;
    addEventListener(type: 'change' | 'cancel', listener: () => void): void;
  };
}

const nothing: IrResult = {
  loaded: false, state: new Uint32Array(), right: new Uint32Array(), stereo: false,
  trim: 0, truncated: false, clamped: false, error: '',
};

async function chooseInBrowser(owner: Owner): Promise<IrResult> {
  loading = { kind: 'webChoosing', owner };
  const input = (globalThis as unknown as { document: Page }).document.createElement('input');
  input.type = 'file';
  input.accept = '.wav,audio/wav';
  const file = await new Promise<ArrayLike<{ name: string; arrayBuffer(): Promise<ArrayBuffer> }>[number] | undefined>(
    resolve => {
      input.addEventListener('change', () => resolve(input.files[0]));
      input.addEventListener('cancel', () => resolve(undefined));
      input.click();
    });
  if (!file) return nothing;
  if (owns(owner)) loading = { kind: 'webLoading', owner };
  return loadIr(owner.side, owner.linked, file.name.replace(/\.wav$/i, ''), new Uint8Array(await file.arrayBuffer()));
}

function chooseOnDesktop(owner: Owner): Promise<IrResult> {
  loading = { kind: 'desktopBusy', owner };
  return chooseIr(owner.side, owner.linked);
}

/** The cabinets with a loaded file in them. */
function withFile({ side, linked }: Owner, { state: first, right, stereo, trim }: IrResult): Cabinets {
  const read = (words: Uint32Array) => {
    const response = readResponse(Array.from(words));
    if (!response) throw new Error('This is not a packed response');
    return response;
  };
  return linked && stereo
    ? { kind: 'stereo', left: read(first), right: read(right), trim }
    : replace(side, { kind: 'response', response: read(first), trim });
}

/** What the player may not expect of a file that was loaded. */
const remarks = ({ linked }: Owner, { truncated, stereo, clamped, trim }: IrResult) => [
  truncated && 'Cut to its first 200 ms.',
  stereo && !linked && 'Left channel only: sides not linked.',
  clamped && (trim > 0
    ? 'Turned up fully: may still be quieter than the built-in.'
    : 'Turned down fully: may still be louder than the built-in.'),
].filter(Boolean).join(' ');

/** Says why a file the player chose is not loaded, without a word over what a newer request has to say. */
function discard(owner: Owner, result: IrResult) {
  if (owner === latest) {
    const why = result.loaded ? 'The file was not loaded: the cabinets changed meanwhile.' : result.error;
    if (why) tell({ [owner.side]: why });
  } else if (result.loaded && !notices[owner.side]) {
    tell({ [owner.side]: 'The earlier file was not loaded: you asked for another one.' });
  }
}

/** Ends a request: its file lands if it still may, and what it has to say is said. */
function accept(owner: Owner, result: IrResult): void {
  // The editor that asked has closed.
  if (!unanswered.has(owner)) return;
  if (!owns(owner)) {
    discard(owner, result);
  } else if (!result.loaded) {
    invalidateLoad();
    if (result.error) say(owner, result.error);
  } else {
    closeGestures(() => {
      // An ending gesture has subscribers, too.
      if (!owns(owner)) {
        discard(owner, result);
        return;
      }
      commit('Load IR', withFile(owner, result));
      say(owner, remarks(owner, result));
    });
  }
}

/**
 * Asks for a WAV and loads it into `side`, or into both while they are linked.
 * Of several requests, only the last can load anything, and only into the
 * cabinets it was made for. Never rejects: the notices tell what went wrong.
 */
export async function load(side: IrSide): Promise<void> {
  reconcile();
  const owner: Owner = { side, linked: state.irLinked.get() };
  latest = owner;
  unanswered.add(owner);
  say(owner, '');
  try {
    accept(owner, await (environment.format === 'web' ? chooseInBrowser(owner) : chooseOnDesktop(owner)));
  } catch (error) {
    console.warn('Centish: an impulse response could not be loaded', error);
    accept(owner, { ...nothing, error: 'The file could not be loaded.' });
  } finally {
    unanswered.delete(owner);
  }
}

export function clear(side: IrSide): void {
  const owner: Owner = { side, linked: state.irLinked.get() };
  commit('Use built-in cabinet', replace(side, builtIn));
  say(owner, '');
}

/** Both sides keep what the left one plays. */
export function link(linked: boolean): void {
  const value = readCabinets();
  const { left } = sides(value);
  if (linked) commit('Link cabinets', { kind: 'linked', left });
  else if (value.kind === 'linked') commit('Unlink cabinets', { kind: 'independent', left, right: left });
  tell(silence);
}

/** Run inside Reset's History transaction. */
export function resetCabinets(): void {
  invalidateLoad();
  writeCabinets({ kind: 'linked', left: builtIn });
  tell(silence);
}

/**
 * Keeps the processing's kernels up with the state as it is now, with every
 * change of it, an undo's too, and with the host's sample rate: in a browser
 * nothing else tells the controller. For as long, a load that a change of the
 * cabinets overtakes is dropped, and every load once the editor closes.
 */
export function follow(): () => void {
  let rate = getHostState().sampleRate;
  let due = false;
  let following = true;
  seen = look();
  // Once for all that a transaction changes, when it is over.
  const sync = () => {
    if (due) return;
    due = true;
    queueMicrotask(() => {
      due = false;
      if (following) syncIrs(rate);
    });
  };
  // When the change is over: an action here is then what was last seen.
  const changed = () => queueMicrotask(() => { if (following) reconcile(); });
  const stops = [
    ...[state.irLeft, state.irRight, state.irLinked].map(field => field.subscribe(sync)),
    ...[state.irLeft, state.irRight].map(field => field.subscribe(changed)),
    ...[state.irLeftTrim, state.irRightTrim].map(field => field.subscribe(changed)),
    ...[state.irLinked, state.irStereo].map(field => field.subscribe(changed)),
    state.onRestored(changed),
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
    invalidateLoad();
    unanswered.clear();
    notices = silence;
    stops.forEach(stop => stop());
  };
}
