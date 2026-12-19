import { launch } from '@soundor/driver/vst3';
const plugin = await launch({ plugin: '.soundor/debug/vst3/Centish.vst3', sampleRate: 48000 });
try {
  await plugin.getByRole('adjustable', {name:'Volume'}).waitFor();
  await plugin.screenshot({path: '.soundor/editor.png'});
} finally {
  await plugin.close();
}
