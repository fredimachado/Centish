// Run the packaged host against the packaged amp without opening a real device.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { launchHost } from '@soundor/vst3-host';

const host = await launchHost({
  plugin: resolve('release/Centish.vst3'),
  executable: resolve('release/host/soundor-vst3-host.exe'),
  sampleRate: 48000, blockSize: 128,
  env: { SDL_AUDIO_DRIVER: 'dummy' },
});
try {
  const { latencySamples, buses } = await host.getInfo();
  assert.equal(latencySamples, 0);
  assert.equal(buses.audioInputs[0].channels, 1);
  assert.equal(buses.audioOutputs[0].channels, 2);
  const file = process.argv[2];
  const source = file ? { file: resolve(file) } : { input: 'oscillator' };
  const status = await host.startAudio({ ...source, muted: true });
  assert.equal(status.running, true);
  assert.equal(status.input, file ? 'file' : 'oscillator');
  await host.setTransport({ playing: true });
  const deadline = Date.now() + 8000;
  while ((await host.getTransport()).samplePosition < 96000) {
    assert.ok(Date.now() < deadline, 'Transport stalled');
    await new Promise(done => setTimeout(done, 25));
  }
  const live = await host.getAudio();
  assert.equal(live.error, null);
  assert.equal(live.inputError, null);
  await host.stopAudio();

  for (const channels of [1, 2]) {
    await host.configure({ inputs: [{channels}], outputs: [{channels}] });
    const x = Float32Array.from({length: 4096}, (_,i) => Math.sin(i * 0.025) * 0.15);
    const result = await host.process({ inputs: [Array(channels).fill(x)] });
    const outputs = result.outputs[0];
    assert.equal(outputs.length, channels);
    assert.ok(outputs[0].some(s => Math.abs(s) > 0.01));
    if (channels === 2) assert.deepEqual(outputs[0], outputs[1]);
  }
  console.log('Packaged host playback and bus layouts passed.');
} finally {
  await host.close();
}
