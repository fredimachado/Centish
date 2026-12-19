import { Button, Knob, LevelMeter, Toggle } from '@soundor/components';
import { ThemeProvider } from '@soundor/components/theme';
import { StyleSheet, Text, View, useNativeStream } from '@soundor/react';
import { history } from 'soundor:history';
import { streams } from 'soundor:native';
import { parameters as p } from 'soundor:parameters';

const dials = [p.input, p.gain, p.bass, p.mid, p.treble, p.presence, p.output];

function reset() {
  history.transaction('Reset amp', () => {
    for (const dial of dials) dial.set(dial.info.default);
    p.double.set(false);
    p.bypass.set(false);
    p.cab.set(true);
  });
}

function Meter({ input }: { input: boolean }) {
  const value = useNativeStream(input ? streams.inputPeak : streams.outputPeak);
  return (
    <View style={styles.level}>
      <Text style={styles.legend}>{input ? 'IN' : 'OUT'}</Text>
      <LevelMeter
        label={input ? 'Input peak' : 'Output peak'} value={value}
        length={294} size="lg" orientation="horizontal" max={0}
        ticks={[-60, -48, -36, -24, -12, -6, 0]} fallRate={0}
        styles={{ label: { fontSize: 10, color: '#bdc4bb' } }}
      />
    </View>
  );
}

export function App() {
  return (
    <ThemeProvider theme={{
      color: { track: '#c9cebf', trackFill: '#444d45', coralStrong: '#c14c2e',
        control: '#222926', controlRim: '#404842', textSecondary: '#485047' },
      components: { Toggle: { root: { alignSelf: 'center', width: 98 } }, Knob: { label: { fontSize: 14 }, value: { fontSize: 13, color: '#485047' } } },
    }}>
      <View style={styles.root}>
        <View style={styles.header}>
          <View style={styles.logo}>
            {[12, 23, 34, 18, 28, 13].map(height =>
              <View key={height} style={{ width: 4, height, borderRadius: 2, backgroundColor: '#bd4b2e' }} />
            )}
          </View>
          <Text style={styles.name}>CENTISH</Text>
          <Text style={styles.subtitle}>STUDIO AMP</Text>
          <View style={{ flex: 1 }} />
          <Button onPress={reset} variant="ghost">Reset</Button>
          <Toggle parameter={p.bypass} color="coral" />
          <Toggle parameter={p.cab} color="lime" />
          <Toggle parameter={p.double} color="lime" />
        </View>
        <View style={styles.controls}>
          {dials.map(dial => (
            <View key={dial.info.id} style={styles.dial}>
              <Knob parameter={dial} size="lg" resetOnHome
                color={dial === p.gain ? 'coral' : 'neutral'} />
            </View>
          ))}
        </View>
        <View style={styles.meters}>
          <Meter input />
          <Meter input={false} />
        </View>
      </View>
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#eaece4' },
  header: { height: 76, paddingHorizontal: 28, alignItems: 'center', flexDirection: 'row',
    backgroundColor: '#dce0d4', gap: 12, borderBottomWidth: 1, borderColor: '#c5ccba' },
  logo: { flexDirection: 'row', gap: 2, alignItems: 'center' },
  name: { fontSize: 26, fontWeight: 'bold', color: '#222926', letterSpacing: 1.7 },
  subtitle: { fontSize: 11, fontWeight: 'bold', letterSpacing: 2, color: '#545b51', marginTop: 4 },
  controls: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18 },
  dial: { flex: 1, alignItems: 'center' },
  meters: { height: 64, paddingHorizontal: 32, backgroundColor: '#222926',
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  level: { flexDirection: 'row', gap: 12 },
  legend: { fontWeight: 'bold', letterSpacing: 1.3, fontSize: 11, color: '#eaece4', width: 32 },
});
