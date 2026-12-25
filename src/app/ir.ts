import { parsers, type RangeParameter } from '@soundor/components';
import { history } from 'soundor:history';
import { environment, getHostState, subscribeHostState } from 'soundor:host';
import { chooseIr, loadIr, previewIrTrim, streams, syncIrs, type IrResult, type IrSide } from 'soundor:native';
import { state } from 'soundor:state';
import { closeGestures, track } from './gestures';

// The cabinets the state holds, what the player does with them, and how each
// runtime asks for a file. Every action is one History step and writes all six
// fields, so that none is left over from what was there before.

/** An impulse response as lib/src/ir.rs packs it. */
export type Response = { words: readonly number[]; id: number; name: string };
/** `trim` is in tenths of a dB. */
export type Cabinet =
  | { kind: 'builtIn' }
  | { kind: 'response'; response: Response; trim: number };

export type Cabinets =
  | { kind: 'linked'; left: Cabinet }
  | { kind: 'independent'; left: Cabinet; right: Cabinet }
  /** The channels of one file, at one level. */
  | { kind: 'stereo'; left: Response; right: Response; trim: number };

const builtIn: Cabinet = { kind: 'builtIn' };

const MAX_NAME = 120;
/** The trims there are, in tenths of a dB: the processing plays any other as 0. */
const MIN_TRIM = -360;
const MAX_TRIM = 120;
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
  return response ? { kind: 'response', response, trim: trim >= MIN_TRIM && trim <= MAX_TRIM ? trim : 0 } : builtIn;
}

/** What the state's fields amount to, in any combination an older or damaged session has. */
export function readCabinets(): Cabinets {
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

/** What is heard of a side, next to what the state holds for it. */
export type Playback =
  /** The processing has said nothing of these cabinets yet. */
  | { kind: 'unconfirmed' }
  /** Another cabinet is still heard: the response with the id `playing`, or the built-in one for 0. */
  | { kind: 'pending'; playing: number }
  | { kind: 'fading'; destination: number }
  | { kind: 'ready' }
  /** The built-in cabinet plays in place of a damaged response. */
  | { kind: 'damaged' };

/** The flags of `irPlayback`, as soundor.config.ts has them. */
const FADING = 1;
const DAMAGED = 4;

/** `playback` is what `irPlayback` said of these cabinets, or undefined while it has not. */
export function playbackFor(side: IrSide, cabinets: Cabinets, playback: Uint32Array | undefined): Playback {
  if (playback?.length !== 4) return { kind: 'unconfirmed' };
  const [playing, flags] = side === 'left' ? [playback[0]!, playback[2]!] : [playback[1]!, playback[3]!];
  const cabinet = sides(cabinets)[side];
  // The damaged one's own id is never heard: the built-in cabinet's is.
  const damaged = (flags & DAMAGED) !== 0;
  const wanted = damaged || cabinet.kind === 'builtIn' ? 0 : cabinet.response.id;
  if (playing !== wanted) return { kind: 'pending', playing };
  if (damaged) return { kind: 'damaged' };
  return flags & FADING ? { kind: 'fading', destination: playing } : { kind: 'ready' };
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
const wakeReaders = () => readers.forEach(reader => reader());

function tell(next: Partial<Notices>) {
  notices = { ...notices, ...next };
  wakeReaders();
}

export const getNotices = () => notices;
/**
 * Tells of what is here and not in the state: the notices, a file being waited
 * for, what is heard, and a trim being changed.
 */
export function subscribe(reader: () => void) {
  readers.add(reader);
  return () => { readers.delete(reader); };
}

/** One request for a file, as it was made: only the object itself is the request. */
export type Owner = { side: IrSide; linked: boolean };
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

function setLoading(next: Import): void {
  if (loading === next) return;
  loading = next;
  wakeReaders();
}
const invalidateLoad = () => setLoading(idle);

/** The request whose file is waited for. That a browser's dialog is open is not known to be true. */
export const getAwaited = () => loading.kind === 'desktopBusy' || loading.kind === 'webLoading' ? loading.owner : null;

const look = () => [
  // What each side plays, before the rest.
  state.irLeft.get(), state.irRight.get(), state.irLinked.get(),
  state.irStereo.get(), state.irLeftTrim.get(), state.irRightTrim.get(),
  // Another object after each restore, of the same session as well.
  state.lastRestore(),
];
/** The cabinets as this module last saw or left them. */
let seen: readonly unknown[] = [];
/** Set when a field has told of a change that is not in `seen` yet. */
let unseen = false;
/** Another one whenever a side plays another response than before. */
let generation = 0;

const same = (a: unknown, b: unknown) => a === b
  || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));

function see(now: readonly unknown[]) {
  if (now.slice(0, 3).some((value, i) => !same(value, seen[i]))) generation += 1;
  seen = now;
  unseen = false;
}

/**
 * Takes in a change of the cabinets that is not one of the actions here: an
 * undo, a redo or a restore. The VST3 tells a field's subscribers of a change
 * only later, so whatever depends on it looks for itself instead of waiting.
 */
function reconcile() {
  const now = look();
  const changed = now.some((value, i) => !same(value, seen[i]));
  see(now);
  if (!changed) return;
  cancelTrim();
  checkReleased();
  invalidateLoad();
  tell(silence);
}

// What the processing says it plays is about the responses it had then. Kept
// with their generation, it is no word about another one: not about one of the
// same id either, as a damaged copy of a response has. The processing says it
// at every frame, and in the VST3 a read of a response compares all of it with
// the last one read: a report that says the same again reads none.

let heard: { playback: Uint32Array; generation: number } | undefined;

/** What `irPlayback` last said, if it was of the responses there are now. The same object until it says something else. */
export const getPlayback = () => heard?.generation === generation ? heard.playback : undefined;

function hear(playback: Uint32Array | undefined) {
  if (!playback) return;
  // Told of in this very frame: the report is about the responses there are now.
  if (unseen) reconcile();
  const before = getPlayback();
  if (before && before.length === playback.length && before.every((value, i) => value === playback[i])) return;
  heard = { playback, generation };
  wakeReaders();
}

const owns = (owner: Owner) => {
  reconcile();
  return loading.kind !== 'idle' && loading.owner === owner;
};

/** One step of the player's: whatever `write` changes of the cabinets. */
function record(label: string, write: () => void) {
  // Before the fields' subscribers hear of it.
  invalidateLoad();
  history.transaction(label, write);
  see(look());
}

/** `value` makes them of what is there once every open gesture is recorded, a trim's too. */
const commit = (label: string, value: () => Cabinets) =>
  closeGestures(() => {
    const next = value();
    record(label, () => writeCabinets(next));
    checkReleased();
  });

// A trim being changed is heard through previewIrTrim alone: the state, which
// carries every sample of the responses each time, is written once, at the end.

type TrimGesture =
  | { kind: 'idle' }
  /** Trims in tenths of a dB, and the cabinets as they were when it began. */
  | { kind: 'editing'; side: IrSide; initial: number; current: number; cabinets: Cabinets };
type TrimEdit = Extract<TrimGesture, { kind: 'editing' }>;

const resting: TrimGesture = { kind: 'idle' };
let trimming: TrimGesture = resting;
/** Milliseconds between two calls that keep a preview up: the processing drops it after 300 ms of audio. */
const RENEWAL = 100;
/** Set from the first move of a gesture to its end. */
let renewal: ReturnType<typeof setInterval> | undefined;

/** Whether a trim is not what the state says, which History does not know of yet. */
export const trimChanged = () => trimming.kind === 'editing' && trimming.current !== trimming.initial;

function preview({ side, current, cabinets }: TrimEdit) {
  const { left, right } = sides(cabinets);
  const id = (cabinet: Cabinet) => cabinet.kind === 'response' ? cabinet.response.id : 0;
  const mask = cabinets.kind !== 'independent' ? 3 : side === 'left' ? 1 : 2;
  try {
    previewIrTrim(mask, id(left), id(right), current);
  } catch (error) {
    console.warn('Centish: a level could not be previewed', error);
    cancelTrim();
  }
}

/**
 * The last trim that was previewed and then recorded. Such a preview is not
 * withdrawn: the two go to the processing on ways of their own, and the preview
 * could be gone before the trim is there. It says the same as the session until
 * its time is over.
 */
let released: { side: IrSide; id: number; trim: number } | undefined;

/**
 * Withdraws that preview once its response has another trim, as after an undo: it
 * would be heard in place of that. Of anything else, as another response or an
 * unlink, the processing ends it by itself.
 */
function checkReleased() {
  if (!released) return;
  const now = sides(readCabinets())[released.side];
  if (now.kind === 'response' && now.response.id === released.id && now.trim !== released.trim) withdraw();
}

/** Set while a control ends its gesture by itself. */
let lettingGo = false;

/** Ends the gesture without a word to the processing. Returns whether that has a preview to end. */
function leaveTrim({ side }: TrimEdit): boolean {
  const previewed = renewal !== undefined;
  clearInterval(renewal);
  renewal = undefined;
  trimming = resting;
  // Ended by anyone else, the control may still be held, and has to begin again
  // with another parameter. One that let go keeps its own: it may begin the next
  // gesture in the same event, before it could be given another.
  if (!lettingGo) trims = { ...trims, [side]: trimOf(side) };
  return previewed;
}

function withdraw() {
  released = undefined;
  try {
    previewIrTrim(0, 0, 0, 0);
  } catch (error) {
    // It ends by itself.
    console.warn('Centish: a level preview could not be ended', error);
  }
}

function beginTrim(side: IrSide): void {
  finishTrim();
  const cabinets = readCabinets();
  const target = sides(cabinets)[side];
  if (target.kind === 'builtIn') return;
  trimming = { kind: 'editing', side, initial: target.trim, current: target.trim, cabinets };
}

function moveTrim(tenths: number): void {
  // The cabinets may have changed without a word to anyone here yet.
  reconcile();
  if (trimming.kind === 'idle') return;
  const mine = trimming;
  mine.current = tenths;
  renewal ??= setInterval(() => {
    reconcile();
    if (trimming === mine) preview(mine);
  }, RENEWAL);
  preview(mine);
  wakeReaders();
}

/** Records the trim as one step, if it is another. */
function finishTrim(): void {
  reconcile();
  if (trimming.kind === 'idle') return;
  const mine = trimming;
  const { side, initial, current, cabinets } = mine;
  const target = sides(cabinets)[side];
  // Heard for as long as the write takes: the longest responses' may take the VST3 0.1 s.
  if (renewal !== undefined && current !== initial) preview(mine);
  if (trimming !== mine) return;
  const previewed = leaveTrim(trimming);
  let recorded = false;
  try {
    if (current !== initial) {
      // Of what is left of a stereo pair, the left field is the right side's, too.
      const own = side === 'right' && cabinets.kind === 'independent' && !state.irStereo.get();
      record('Change IR level', () => (own ? state.irRightTrim : state.irLeftTrim).set(current));
      recorded = true;
      say({ side, linked: cabinets.kind !== 'independent' }, '');
    }
  } finally {
    if (previewed && recorded && target.kind === 'response') {
      released = { side, id: target.response.id, trim: current };
    } else if (previewed) {
      withdraw();
    }
    wakeReaders();
  }
}

/** Back to the trim the state holds. */
export function cancelTrim(): void {
  if (trimming.kind === 'idle') return;
  if (leaveTrim(trimming)) withdraw();
  wakeReaders();
}

/**
 * A side's trim in dB, as a control takes it. Once anything but the control has
 * ended a gesture of it, there is another one (`trims`), and a control still held
 * to this one, as by a drag that Undo ended, moves nothing.
 */
function trimOf(side: IrSide): RangeParameter {
  const min = MIN_TRIM / 10;
  const max = MAX_TRIM / 10;
  const get = () => {
    if (trimming.kind === 'editing' && trimming.side === side) return trimming.current / 10;
    const cabinet = sides(readCabinets())[side];
    return cabinet.kind === 'response' ? cabinet.trim / 10 : 0;
  };
  const tracked: RangeParameter = track({
    // 0 is the response as it was recorded.
    info: { label: 'Level', min, max, step: 0.1, default: 0 },
    get,
    subscribe(listener) {
      const tell = () => listener(get());
      const stops = [state.irLeftTrim, state.irRightTrim].map(field => field.subscribe(tell));
      stops.push(subscribe(tell));
      return () => stops.forEach(stop => stop());
    },
    beginGesture() { if (trims[side] === parameter) beginTrim(side); },
    set(value) { if (trims[side] === parameter) moveTrim(Math.round(value * 10)); },
    endGesture() { if (trims[side] === parameter) finishTrim(); },
    toNormalized: (value = get()) => (value - min) / (max - min),
    fromNormalized: value => Math.round((min + value * (max - min)) * 10) / 10,
    // As the plugin's own parameters say it.
    format: (value = get()) => `${value.toFixed(1)} dB`,
    parse: parsers.number,
  });
  const parameter: RangeParameter = {
    ...tracked,
    endGesture() {
      lettingGo = true;
      try {
        tracked.endGesture();
      } finally {
        lettingGo = false;
      }
    },
  };
  return parameter;
}
let trims: Readonly<Record<IrSide, RangeParameter>> = { left: trimOf('left'), right: trimOf('right') };

/** What sets the level of the response on `side`, or null for the built-in cabinet, which has none. */
export const getTrim = (side: IrSide) => sides(readCabinets())[side].kind === 'response' ? trims[side] : null;

/** What a browser has and the plugin's runtime does not. */
interface File { readonly name: string; readonly size: number; arrayBuffer(): Promise<ArrayBuffer> }
interface FileInput {
  type: string; accept: string; hidden: boolean;
  readonly files: ArrayLike<File> | null;
  click(): void;
  remove(): void;
  addEventListener(type: 'change' | 'cancel', listener: () => void): void;
  removeEventListener(type: 'change' | 'cancel', listener: () => void): void;
}
interface Page { createElement(tag: 'input'): FileInput; readonly body: { append(input: FileInput): void } }

type Pick =
  | { kind: 'cancelled' }
  | { kind: 'selected'; file: File }
  | { kind: 'failed'; message: string };

/** Ends the choosing of the last file window as cancelled. The window itself is the browser's to close. */
let endPick = () => {};

/**
 * Opens the browser's file window, which it allows only within the player's own
 * click: nothing may be waited for before this. Some browsers tell nothing when
 * the window is closed, so this may last until the next one is asked for.
 */
function pickWav(owner: Owner): Promise<Pick> {
  endPick();
  setLoading({ kind: 'webChoosing', owner });
  return new Promise(resolve => {
    const { document } = globalThis as unknown as { document: Page };
    const input = document.createElement('input');
    const end = (pick: Pick) => {
      input.removeEventListener('change', change);
      input.removeEventListener('cancel', cancel);
      input.remove();
      resolve(pick);
    };
    const cancel = () => end({ kind: 'cancelled' });
    const change = () => {
      const file = input.files?.[0];
      end(file ? { kind: 'selected', file } : { kind: 'cancelled' });
    };
    endPick = cancel;
    input.type = 'file';
    input.accept = '.wav,audio/wav';
    input.hidden = true;
    input.addEventListener('change', change);
    input.addEventListener('cancel', cancel);
    document.body.append(input);
    try {
      input.click();
    } catch (error) {
      console.warn('Centish: the file window did not open', error);
      end({ kind: 'failed', message: 'The browser did not open its file window.' });
    }
  });
}

const nothing: IrResult = {
  loaded: false, state: new Uint32Array(), right: new Uint32Array(), stereo: false,
  trim: 0, truncated: false, clamped: false, error: '',
};

/** As the native side's own limit, which it tells of in the same words (lib/src/ir.rs). */
const MAX_FILE = 16 * 1024 * 1024;
/** Milliseconds for reading and decoding a chosen file. */
const READING = 30_000;

async function chooseInBrowser(owner: Owner): Promise<IrResult> {
  const pick = await pickWav(owner);
  if (pick.kind === 'cancelled') return nothing;
  if (pick.kind === 'failed') return { ...nothing, error: pick.message };
  const { file } = pick;
  // Before any of it is in memory.
  if (file.size > MAX_FILE) return { ...nothing, error: 'This file is too large for an impulse response.' };
  if (owns(owner)) setLoading({ kind: 'webLoading', owner });
  const read = async () => {
    const wav = new Uint8Array(await file.arrayBuffer());
    if (wav.length !== file.size) throw new Error('The file changed while it was read');
    return timer === undefined ? nothing : loadIr(owner.side, owner.linked, file.name.replace(/\.wav$/i, ''), wav);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<IrResult>(resolve => {
    timer = setTimeout(() => {
      timer = undefined;
      resolve({ ...nothing, error: 'The file took too long to load.' });
    }, READING);
  });
  try {
    return await Promise.race([read(), late]);
  } finally {
    clearTimeout(timer);
  }
}

function chooseOnDesktop(owner: Owner): Promise<IrResult> {
  setLoading({ kind: 'desktopBusy', owner });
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
  clamped && `Level at its limit, may sound ${trim > 0 ? 'quiet' : 'loud'}.`,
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
      commit('Load IR', () => withFile(owner, result));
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
  // A trim the wheel has just changed is no change since this request.
  finishTrim();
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
  commit('Use built-in cabinet', () => replace(side, builtIn));
  say(owner, '');
}

/** Both sides keep what the left one plays. */
export function link(linked: boolean): void {
  const left = () => sides(readCabinets()).left;
  if (linked) commit('Link cabinets', () => ({ kind: 'linked', left: left() }));
  else if (state.irLinked.get()) commit('Unlink cabinets', () => ({ kind: 'independent', left: left(), right: left() }));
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
  see(look());
  heard = undefined;
  // Kept from before the editor opened, damage may be that of a response since replaced.
  const kept = streams.irPlayback.get();
  if (kept && !((kept[2]! | kept[3]!) & DAMAGED)) hear(kept);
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
  const changed = () => {
    unseen = true;
    queueMicrotask(() => { if (following) reconcile(); });
  };
  const stops = [
    ...[state.irLeft, state.irRight, state.irLinked].map(field => field.subscribe(sync)),
    ...[state.irLeft, state.irRight].map(field => field.subscribe(changed)),
    ...[state.irLeftTrim, state.irRightTrim].map(field => field.subscribe(changed)),
    ...[state.irLinked, state.irStereo].map(field => field.subscribe(changed)),
    state.onRestored(changed),
    streams.irPlayback.subscribe(hear),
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
    cancelTrim();
    invalidateLoad();
    endPick();
    unanswered.clear();
    notices = silence;
    stops.forEach(stop => stop());
  };
}
