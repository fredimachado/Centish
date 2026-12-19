/** The audio devices the player chose, kept in this browser. */

type Kind = 'input' | 'output';

const keys: Record<Kind, string> = { input: 'centish.input-device', output: 'centish.output-device' };

interface Saved {
  id: string;
  label: string;
}

export function savedDevice(kind: Kind): Saved | undefined {
  try {
    const text = localStorage.getItem(keys[kind]);
    return text ? (JSON.parse(text) as Saved) : undefined;
  } catch {
    return undefined;
  }
}

export function saveDevice(kind: Kind, device: Saved | undefined): void {
  try {
    if (device?.id) localStorage.setItem(keys[kind], JSON.stringify(device));
    else localStorage.removeItem(keys[kind]);
  } catch {
    // Private browsing: the choice lasts until the page closes.
  }
}

/** The saved device in a list: by id, or by name when the browser has changed its ids. */
export function findSaved(kind: Kind, list: MediaDeviceInfo[]): MediaDeviceInfo | undefined {
  const saved = savedDevice(kind);
  if (!saved) return undefined;
  return list.find((device) => device.deviceId === saved.id) ?? (saved.label ? list.find((device) => device.label === saved.label) : undefined);
}

const channelKey = 'centish.input-channel';

/** Fired on the window when the player picks another input channel. */
export const channelChanged = 'centish-input-channel';

/** The input channel the amp listens to, counting from 0; undefined mixes every channel. */
export function savedChannel(): number | undefined {
  try {
    const value = localStorage.getItem(channelKey);
    return value === null || value === 'mix' ? undefined : Number(value);
  } catch {
    return undefined;
  }
}

export function saveChannel(channel: number | undefined): void {
  try {
    localStorage.setItem(channelKey, channel === undefined ? 'mix' : String(channel));
  } catch {
    // Private browsing: the choice lasts until the page closes.
  }
  window.dispatchEvent(new Event(channelChanged));
}

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

/** Whether this browser can send an audio context to a chosen output. */
export const canChooseOutput = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;

/** Sends the amp's sound to the output the player chose, if they chose one. */
export async function applyOutput(context: BaseAudioContext): Promise<void> {
  const sink = context as SinkContext;
  if (!savedDevice('output') || typeof sink.setSinkId !== 'function') return;
  try {
    const device = findSaved('output', (await listDevices()).outputs);
    if (device) await sink.setSinkId(device.deviceId);
  } catch (error) {
    // The device is gone: the default output keeps playing.
    console.warn('Centish could not use the chosen output', error);
  }
}

export interface Devices {
  inputs: MediaDeviceInfo[];
  outputs: MediaDeviceInfo[];
  /** The browser hides device names until the page has had microphone access. */
  named: boolean;
}

export async function listDevices(): Promise<Devices> {
  const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
  const inputs = all.filter((device) => device.kind === 'audioinput');
  const outputs = all.filter((device) => device.kind === 'audiooutput');
  return { inputs, outputs, named: [...inputs, ...outputs].some((device) => device.label !== '') };
}

/** Asks for the microphone once so the browser shows the devices' names. */
export async function revealDeviceNames(): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  stream.getTracks().forEach((track) => track.stop());
}
