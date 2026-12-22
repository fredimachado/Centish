import { Button, Knob, LevelMeter, SegmentedControl, Select, ResizeGrip, Toggle } from '@soundor/components';
import { ThemeProvider } from '@soundor/components/theme';
import { Image, StyleSheet, Text, View, useNativeStream, useParameter } from '@soundor/react';
import { useEffect, useState, type JSX } from 'react';
import { streams } from 'soundor:native';
import { root, type KeyboardEvent } from 'soundor:ui';

import mark from '../../assets/centish-mark.svg';
import { parameters as p } from './gestures';
import { InputEqPanel } from './input-eq-panel';
import { copyInput, inputSides, type InputSide } from './input-sides';
import { Rack, CabinetStrip } from './rack';
import { onHistoryKey } from './shortcuts';
import { Toolbar } from './toolbar';

const dark = {
  color: {
    text: '#f2f0e6', textSecondary: '#d4d6d5', textMuted: '#bcc3c7', textDisabled: '#929ba0',
    surface: '#262b30', surfaceInset: '#171a1f', surfaceElevated: '#24292e', divider: '#494f54',
    danger: '#ff927c', borderStrong: '#889496',
    border: '#51575b', track: '#495156', trackFill: '#eeeeea', controlRim: '#666e70',
    accent: '#f6f3e7', coralSoft: '#ff8068', limeSoft: '#ffd076', limeForeground: '#231709',
    coral: '#ff7356', coralStrong: '#ff7356', lime: '#ffca64', limeStrong: '#ffca64',
  },
} as const;

function Meter({ input }: { input: boolean }) {
  const value = useNativeStream(input ? streams.inputPeak : streams.outputPeak);
  return (
    <View style={styles.level}>
      <Text style={styles.legend}>{input ? 'IN' : 'OUT'}</Text>
      <LevelMeter
        label={input ? 'Input peak' : 'Output peak'} value={value}
        length={108} size="lg" orientation="horizontal" max={0}
        ticks={[-60, -36, -18, 0]} fallRate={0}
        styles={{ label: { fontSize: 10, color: '#bdc4bb' } }}
      />
    </View>
  );
}

function GateLight() {
  const threshold = useParameter(p.gate);
  const gain = useNativeStream(streams.gateGain);
  const enabled = threshold !== p.gate.info.min;
  const lit = enabled && gain !== undefined && gain > 0.5;
  const label = !enabled ? 'Gate off' : lit ? 'Gate open' : 'Gate closed';
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={[styles.gateLight, lit && styles.gateLightLit]}
    />
  );
}

function Trim({ parameter }: { parameter: typeof p.input | typeof p.gate | typeof p.output }) {
  return (
    <View style={styles.trim}>
      <Knob parameter={parameter} size="sm" resetOnHome
        styles={{ label: { fontSize: 12 }, value: { fontSize: 12 } }} />
      {parameter === p.gate && <GateLight />}
    </View>
  );
}

function InputSideControls({ side, double, onChange }: {
  readonly side: InputSide;
  readonly double: boolean;
  readonly onChange: (side: InputSide) => void;
}): JSX.Element {
  return (
    <>
      <SegmentedControl<InputSide> label="Input side" value={side} onChange={onChange} size="sm" fill
        style={styles.inputSideSelector} options={[
          { value: 'left', label: 'L', hint: 'Edit Left input' },
          { value: 'right', label: 'R', hint: double ? 'Edit Right input' : 'Edit Right input. Heard when Double is on.' },
        ]} />
      <Button size="sm" accessibilityLabel="Copy L to R" onPress={() => copyInput('left')}
        styles={{ root: styles.inputCopyButton }}>L → R</Button>
      <Button size="sm" accessibilityLabel="Copy R to L" onPress={() => copyInput('right')}
        styles={{ root: styles.inputCopyButton }}>R → L</Button>

    </>
  );
}

function InputPanel() {
  const [side, setSide] = useState<InputSide>('left');
  const double = useParameter(p.double);
  const input = inputSides[side];
  const inactive = side === 'right' && !double;
  return <View style={styles.tools}>
    <View style={styles.trims}>
      <View style={styles.row}>
        <Trim parameter={p.input} />
        <Trim parameter={p.gate} />
        <Trim parameter={p.output} />
      </View>
      <View style={styles.row}>
        <Toggle style={{ alignSelf: 'center' }} parameter={p.double} color="lime" />
        <Knob parameter={p.spread} size="sm" resetOnHome />
      </View>
    </View>
    <View style={styles.selector}>
      <InputSideControls side={side} double={double} onChange={setSide} />
    </View>
    <View style={styles.rule} />
    <View key={side} style={[styles.boost, inactive && { opacity: 0.8 }]}>
      <Toggle style={{ alignSelf: 'center' }} parameter={input.inputBoost} label="Boost" accessibilityLabel={input.inputBoost.info.label}
        color={inactive ? 'neutral' : 'lime'} />
      <Select parameter={input.boostType} label="Boost Type" accessibilityLabel={input.boostType.info.label}
        width={137} style={{ alignSelf: 'center' }} />
      <Knob parameter={input.boostLevel} label="Level" accessibilityLabel={input.boostLevel.info.label} size="sm" resetOnHome />
    </View>
    <InputEqPanel key={'eq-' + side} side={side} inactive={inactive} />
    <View style={styles.note}>
      {!double && <Text style={styles.sideNote}>Right input is inactive until Double is on.</Text>}
    </View>
  </View>;
}

export function App() {
  // On the view's root, so the keys reach it with nothing focused as well.
  useEffect(() => {
    const listener = (event: Event) => onHistoryKey(event as KeyboardEvent);
    root.addEventListener('keydown', listener);
    return () => root.removeEventListener('keydown', listener);
  }, []);
  return (
    <ThemeProvider theme={dark}>
      <View style={styles.root}>
        <View style={styles.header}>
          <View style={styles.row}>
            <Image source={mark} style={styles.logo} />
            <Text style={styles.name}>CENTISH</Text>
            <View style={styles.slash} />
          </View>
          <Toolbar />
          <Meter input />
          <Meter input={false} />
          <Toggle style={{ alignSelf: 'center' }} parameter={p.bypass} color="coral" />
        </View>
        <Rack />
        <CabinetStrip />
        <InputPanel />
        <ResizeGrip />
      </View>
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#101316', paddingHorizontal: 20 },
  header: { height: 76, alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  logo: { width: 38, height: 46 },
  name: { fontSize: 30, fontWeight: 900, fontStyle: 'italic', color: '#fffdf5', letterSpacing: -1 },
  slash: { width: 5, height: 25, marginLeft: -5, backgroundColor: '#d77941', transform: [{ rotate: '13deg' }] },
  level: { flexDirection: 'row', gap: 6 },
  legend: { fontWeight: 'bold', letterSpacing: 1, fontSize: 12, color: '#eaece4' },
  tools: { height: 216, marginTop: 14, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#202529', borderRadius: 7, position: 'relative' },
  trims: { width: 245, gap: 12 },
  trim: { width: 72, alignItems: 'center', position: 'relative' },
  gateLight: { position: 'absolute', top: 2, right: 6, width: 8, height: 8, borderRadius: 4,
    pointerEvents: 'none', backgroundColor: '#353a3e' },
  gateLightLit: { backgroundColor: '#92d141' },
  rule: { width: 1, height: 174, backgroundColor: '#51575b' },
  boost: { width: 158, alignItems: 'center', gap: 13 },
  selector: { position: 'absolute', right: 12, top: 10, width: 260, flexDirection: 'row',
    justifyContent: 'center', gap: 9, alignItems: 'center', zIndex: 1 },
  inputSideSelector: { width: 96, alignSelf: 'center' },
  inputCopyButton: { width: 63, paddingHorizontal: 4 },
  note: { position: 'absolute', right: 374, bottom: 7, width: 260, height: 15, alignItems: 'center' },
  sideNote: { color: '#c6c9cd', fontSize: 11 },
});
