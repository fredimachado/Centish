/**
 * The Devices panel: which input and output the amp uses, and a latency meter.
 * It is plain DOM beside the host's own page, so it works under any host UI.
 */
import { openChannelMeter, renderChannelChoice, type ChannelMeter } from './channels';
import { canChooseOutput, findSaved, listDevices, revealDeviceNames, saveChannel, saveDevice, savedChannel } from './devices';
import { measureLoopback, measureSoftwareLoop, type LatencyResult } from './latency';

const styles = `
.centish-devices-button { position: fixed; right: 12px; bottom: 2px; z-index: 2147483000; font: 600 12px system-ui, sans-serif;
  color: #e8ecef; background: #1c2227; border: 1px solid #3a444c; border-radius: 8px; padding: 3px 10px; cursor: pointer; }
.centish-devices-button:hover { background: #262e34; }
.centish-devices { font: 14px/1.45 system-ui, sans-serif; color: #e8ecef; background: #14181c; border: 1px solid #3a444c;
  border-radius: 12px; padding: 20px 22px; width: min(460px, calc(100vw - 32px)); }
.centish-devices::backdrop { background: rgb(0 0 0 / 0.6); }
.centish-devices h2 { margin: 0 0 4px; font-size: 17px; }
.centish-devices h3 { margin: 18px 0 6px; font-size: 13px; letter-spacing: 0.06em; text-transform: uppercase; color: #9aa7b0; }
.centish-devices p { margin: 4px 0 10px; color: #b4bfc7; }
.centish-devices label { display: block; margin: 10px 0 4px; font-weight: 600; }
.centish-devices select { width: 100%; padding: 7px 8px; color: inherit; background: #1c2227; border: 1px solid #3a444c; border-radius: 6px; font: inherit; }
.centish-devices button { font: inherit; font-weight: 600; color: #14181c; background: #8fd16a; border: 0; border-radius: 6px; padding: 8px 14px; cursor: pointer; }
.centish-devices button.secondary { color: #e8ecef; background: #262e34; border: 1px solid #3a444c; }
.centish-devices button:disabled { opacity: 0.5; cursor: default; }
.centish-devices .channels { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; align-items: center; margin-top: 8px; }
.centish-devices meter { width: 100%; height: 10px; }
.centish-devices .row { display: flex; gap: 8px; margin-top: 12px; }
.centish-devices output { display: block; margin-top: 10px; min-height: 1.45em; }
`;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function describe(result: LatencyResult): string {
  if (result.heard === 0) {
    return 'No click came back. Cable an interface output to one of its inputs (or hold a microphone to the speaker), raise the level, and try again.';
  }
  const range = result.minMs === result.maxMs ? '' : ` (${result.minMs}–${result.maxMs} ms)`;
  return `Round trip ${result.medianMs} ms${range}, ${result.heard} of ${result.sent} clicks heard.`;
}

function build(): void {
  document.head.append(element('style', { textContent: styles }));

  const input = element('select', { id: 'centish-input-device' });
  const output = element('select', { id: 'centish-output-device' });
  const channel = element('select', { id: 'centish-input-channel' });
  const channelList = element('div', { className: 'channels' });
  const channelNote = element('p', { id: 'centish-channel-note' });
  const names = element('button', { type: 'button', className: 'secondary', textContent: 'Show device names' });
  const status = element('output', { id: 'centish-latency-status', ariaLive: 'polite' });
  const measure = element('button', { type: 'button', textContent: 'Measure latency' });
  const close = element('button', { type: 'button', className: 'secondary', textContent: 'Close' });

  const fill = async () => {
    const devices = await listDevices();
    const options = (select: HTMLSelectElement, list: MediaDeviceInfo[], kind: 'input' | 'output') => {
      const saved = findSaved(kind, list);
      select.replaceChildren(
        element('option', { value: '', textContent: 'Browser default' }),
        ...list
          .filter((device) => device.deviceId !== 'default' && device.deviceId !== 'communications')
          .map((device, index) =>
            element('option', { value: device.deviceId, textContent: device.label || `${kind === 'input' ? 'Input' : 'Output'} ${index + 1}` }),
          ),
      );
      select.value = saved?.deviceId ?? '';
    };
    options(input, devices.inputs, 'input');
    options(output, devices.outputs, 'output');
    names.hidden = devices.named;
  };

  const remember = (kind: 'input' | 'output', select: HTMLSelectElement) =>
    saveDevice(kind, select.value ? { id: select.value, label: select.selectedOptions[0]?.textContent ?? '' } : undefined);
  let meter: ChannelMeter | undefined;
  let frame = 0;
  // Opening a device takes a while: whatever was asked for since is what counts.
  let asked = 0;
  const stopMeter = () => {
    asked += 1;
    cancelAnimationFrame(frame);
    meter?.stop();
    meter = undefined;
  };
  // Shows each channel's level, so the player can see which input carries the guitar.
  const startMeter = async () => {
    stopMeter();
    const mine = asked;
    channelList.replaceChildren();
    channelNote.textContent = 'Play your guitar and pick the channel that moves.';
    let current: ChannelMeter;
    try {
      current = await openChannelMeter(input.value || undefined);
      if (mine !== asked || !dialog.open) {
        current.stop();
        return;
      }
      meter = current;
    } catch {
      if (mine !== asked) return;
      channel.replaceChildren(element('option', { value: 'mix', textContent: 'All channels mixed' }));
      channelNote.textContent = 'Allow the microphone to see the interface’s channels.';
      return;
    }
    const saved = savedChannel();
    channel.replaceChildren(
      element('option', { value: 'mix', textContent: 'All channels mixed' }),
      ...Array.from({ length: current.channels }, (_, index) => element('option', { value: String(index), textContent: `Channel ${index + 1}` })),
    );
    channel.value = saved !== undefined && saved < current.channels ? String(saved) : 'mix';
    const bars = Array.from({ length: current.channels }, (_, index) => {
      const bar = element('meter', { min: -60, max: 0, value: -60, ariaLabel: `Channel ${index + 1} level` });
      channelList.append(element('span', { textContent: String(index + 1) }), bar);
      return bar;
    });
    const draw = () => {
      meter?.levels().forEach((level, index) => {
        bars[index]!.value = level > 0 ? Math.max(-60, 20 * Math.log10(level)) : -60;
      });
      frame = requestAnimationFrame(draw);
    };
    draw();
  };
  channel.addEventListener('change', () => saveChannel(channel.value === 'mix' ? undefined : Number(channel.value)));
  input.addEventListener('change', () => {
    remember('input', input);
    if (dialog.open) void startMeter();
  });
  output.addEventListener('change', () => remember('output', output));
  names.addEventListener('click', async () => {
    try {
      await revealDeviceNames();
    } catch {
      status.textContent = 'The browser did not allow microphone access, so it hides the devices’ names.';
    }
    await fill();
  });
  measure.addEventListener('click', async () => {
    measure.disabled = true;
    status.textContent = 'Measuring… keep the volume low.';
    try {
      const result = await measureLoopback({
        inputDeviceId: input.value || undefined,
        outputDeviceId: output.value || undefined,
      });
      status.textContent = describe(result);
    } catch (error) {
      status.textContent = `The measurement could not run: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      measure.disabled = false;
    }
  });

  const outputNote = canChooseOutput ? '' : ' This browser cannot choose an output: it plays through the system’s default.';
  const dialog = element(
    'dialog',
    { className: 'centish-devices', ariaLabel: 'Devices and latency' },
    element('h2', { textContent: 'Devices and latency' }),
    element('p', { textContent: 'Choose the interface the amp listens to and plays through. The choice is kept in this browser and used by the “Guitar · low latency” input.' }),
    element('label', { htmlFor: input.id, textContent: 'Input device' }),
    input,
    element('label', { htmlFor: output.id, textContent: 'Output device' }),
    output,
    element('p', { textContent: outputNote.trim() }),
    element('label', { htmlFor: channel.id, textContent: 'Input channel' }),
    channel,
    channelNote,
    channelList,
    element('div', { className: 'row' }, names),
    element('h3', { textContent: 'Latency meter' }),
    element('p', { textContent: 'Cable an output of your interface to one of its inputs (turn the volume down), or hold a microphone near the speaker. Centish sends short clicks and times how long they take to come back: the browser’s whole round trip, in milliseconds.' }),
    element('div', { className: 'row' }, measure, close),
    status,
  );
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', stopMeter);

  const open = element('button', { type: 'button', className: 'centish-devices-button', textContent: 'Devices' });
  open.title = 'Choose the audio interface and measure latency';
  open.addEventListener('click', async () => {
    dialog.showModal();
    await fill();
    await startMeter();
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    if (dialog.open) void fill();
  });
  document.body.append(open, dialog);
}

let installed = false;

/** Adds the Devices button to the page, once. */
export function installPanel(): void {
  if (installed) return;
  installed = true;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build, { once: true });
  else build();
  // The meter's own check, for the browser tests: a software loop of known delay.
  if (navigator.webdriver) {
    Object.assign(globalThis, { centishMeasureLoop: measureSoftwareLoop, centishRenderChannel: renderChannelChoice });
  }
}
