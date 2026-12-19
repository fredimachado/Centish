// Render the *packaged plugin* at the clip's original sample rate.
// Usage: node tools/render.mjs <DI.flac> [destination]
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchHost } from '@soundor/vst3-host';

const [, , source, dest = 'previews'] = process.argv;
if (!source) throw new Error('Supply a mono or dual-mono DI file.');
mkdirSync(dest, {recursive: true});
const rate = Number(execFileSync('ffprobe', ['-v','error','-select_streams','a:0',
  '-show_entries','stream=sample_rate','-of','csv=p=0',source]).toString().trim());
const bytes = execFileSync('ffmpeg',['-v','error','-i',source,'-ac','1','-f','f32le','-'],
  {maxBuffer: 64 * 1024 * 1024});
const di = new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length / 4);
const plugin = resolve('.soundor/dist/vst3/Centish.vst3');

for (const double of [false, true]) {
  const host = await launchHost({plugin, sampleRate:rate, blockSize:128});
  try {
    if (double) await host.parameter('Double').set(1);
    const [left, right] = (await host.process({inputs:[[di]]})).outputs[0];
    if (!right || left.length !== di.length || !left.some(x => Math.abs(x) > 0.001))
      throw new Error('Empty or incomplete render');
    const output = new Float32Array(di.length * (double ? 2 : 1));
    for (let i = 0; i < left.length; ++i) {
      if (!Number.isFinite(left[i] + right[i])) throw new Error('Non-finite samples');
      if (double) {
        output[2*i] = left[i];
        output[2*i+1] = right[i];
      } else {
        if (left[i] !== right[i]) throw new Error('Default is not mono');
        output[i] = left[i];
      }
    }
    const path = join(dest, double ? 'Double.wav' : 'Mono.wav');
    execFileSync('ffmpeg',['-y','-v','error','-f','f32le','-ac',double?'2':'1',
      '-ar',String(rate),'-i','-','-c:a','pcm_s24le',path],{input:Buffer.from(output.buffer)});
    console.log(path, rate, left.length, await host.getLatency());
  } finally {
    await host.close();
  }
}
