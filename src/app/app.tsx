import { Button, Fader, Knob, LevelMeter, SegmentedControl, Select, Slider, Toggle } from '@soundor/components';
import { ThemeProvider } from '@soundor/components/theme';
import { Image, Pressable, StyleSheet, Text, View, useNativeStream, useParameter } from '@soundor/react';
import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { streams } from 'soundor:native';
import { parameters as p } from 'soundor:parameters';
import { root, type KeyboardEvent, type UiNode } from 'soundor:ui';

import mark from '../../assets/centish-mark.svg';
import { InputEqPanel } from './input-eq-panel';
import { copyInput, inputSides, type InputSide } from './input-sides';
import { AmpIcon, InputIcon, type PageIconProps } from './page-icons';
import { onHistoryKey } from './shortcuts';
import { Toolbar } from './toolbar';

type PanelPage = 'amp' | 'input';

const panelPages = [
  { value: 'amp', label: 'Amp', icon: AmpIcon },
  { value: 'input', label: 'Input', icon: InputIcon },
] as const satisfies readonly { value: PanelPage; label: string; icon: (props: PageIconProps) => JSX.Element }[];

// The preamp's front panel in signal order, between Centish's own trims.
const dials = [p.volume, p.treble, p.bass, p.mid, p.leadDrive, p.leadMaster, p.master];
const switches = [p.lead, p.rhythmBright, p.leadBright, p.leadFat];
const bands = [
  { parameter: p.eq80, label: '80' },
  { parameter: p.eq240, label: '240' },
  { parameter: p.eq750, label: '750' },
  { parameter: p.eq2200, label: '2200' },
  { parameter: p.eq6600, label: '6600' },
];

const theme = {
  color: { track: '#c9cebf', trackFill: '#444d45', coralStrong: '#c14c2e',
    control: '#222926', controlRim: '#404842', textSecondary: '#485047' },
  components: {
    Toggle: { root: { alignSelf: 'center', width: 108 } },
    Knob: { label: { fontSize: 14 }, value: { fontSize: 13, color: '#485047' } },
    Fader: { label: { fontSize: 12, color: '#222926' }, value: { fontSize: 12, color: '#485047' } },
  },
} as const;

// The meter strip is dark: the oversampling selector takes its colours.
const stripTheme = {
  color: { surface: '#171c1a', border: '#3a423d', surfaceInset: '#2c3430',
    selected: '#59635b', selectedForeground: '#f0f2ea', textSecondary: '#bdc4bb' },
} as const;

function Meter({ input }: { input: boolean }) {
  const value = useNativeStream(input ? streams.inputPeak : streams.outputPeak);
  return (
    <View style={styles.level}>
      <Text style={styles.legend}>{input ? 'IN' : 'OUT'}</Text>
      <LevelMeter
        label={input ? 'Input peak' : 'Output peak'} value={value}
        length={300} size="lg" orientation="horizontal" max={0}
        ticks={[-60, -48, -36, -24, -12, -6, 0]} fallRate={0}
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
      <Knob parameter={parameter} size="md" resetOnHome
        styles={{ label: { fontSize: 12 }, value: { fontSize: 12 } }} />
      {parameter === p.gate && <GateLight />}
    </View>
  );
}

// One framed section of the lower panel: a tinted header bar over its controls.
function Frame({ title, header, grow = false, children }: {
  readonly title: string;
  readonly header?: ReactNode;
  readonly grow?: boolean;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <View style={[styles.frame, grow && { flexGrow: 1 }]}>
      <View style={styles.frameHeader}>
        <Text style={styles.frameTitle}>{title}</Text>
        {header}
      </View>
      {children}
    </View>
  );
}

function AmpPage(): JSX.Element {
  return (
    <View style={styles.ampPage}>
      <Frame title="SWITCHES">
        <View style={styles.switchesContent}>
          {switches.map(parameter => (
            <Toggle key={parameter.info.id} parameter={parameter}
              color={parameter === p.lead ? 'coral' : 'lime'} style={styles.switch} />
          ))}
        </View>
      </Frame>
      <View style={styles.ampRule} />
      <Frame title="GRAPHIC EQ" grow>
        <View style={styles.graphicContent}>
          <View style={{ width: 216, alignItems: 'center' }}>
            <SegmentedControl parameter={p.eq} style={{ alignSelf: 'center' }} />
          </View>
          <View style={styles.faders}>
            {bands.map(({ parameter, label }) => (
              <Fader key={parameter.info.id} parameter={parameter} size="sm" length={160}
                origin={0} label={label} accessibilityLabel={parameter.info.label} />
            ))}
            <Text style={styles.hertz} accessible={false}>Hz</Text>
          </View>
        </View>
      </Frame>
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
        styles={{ root: styles.inputCopyButton }}>Copy L → R</Button>
      <Button size="sm" accessibilityLabel="Copy R to L" onPress={() => copyInput('right')}
        styles={{ root: styles.inputCopyButton }}>Copy R → L</Button>
      <View style={{ flex: 1 }} />
      {!double && <Text style={styles.sideNote}>Right input is inactive until Double is on.</Text>}
    </>
  );
}

function InputPage({ side, onSideChange }: {
  readonly side: InputSide;
  readonly onSideChange: (side: InputSide) => void;
}): JSX.Element {
  const double = useParameter(p.double);
  const input = inputSides[side];
  const inactive = side === 'right' && !double;
  return (
    <View style={styles.inputPage}>
      <Frame title="EDITING" header={<InputSideControls side={side} double={double} onChange={onSideChange} />}>
        <View style={styles.inputSections}>
          <View key={`boost-${side}`} style={[styles.boostControls, inactive && styles.inactiveControls]}>
            <Toggle parameter={input.inputBoost} label="Input Boost" accessibilityLabel={input.inputBoost.info.label}
              color={inactive ? 'neutral' : 'lime'} style={styles.switch} />
            <Select parameter={input.boostType} label="Boost Type" accessibilityLabel={input.boostType.info.label}
              width={200} style={{ alignSelf: 'center' }} />
            <Knob parameter={input.boostLevel} label="Boost Level" accessibilityLabel={input.boostLevel.info.label} size="md" resetOnHome />
          </View>
          <InputEqPanel key={`eq-${side}`} side={side} inactive={inactive} />
        </View>
      </Frame>
    </View>
  );
}

function PanelSelector({ page, onChange }: {
  readonly page: PanelPage;
  readonly onChange: (page: PanelPage) => void;
}): JSX.Element {
  const nodes = useRef<Record<PanelPage, UiNode | null>>({ amp: null, input: null });
  function select(next: PanelPage): void {
    if (next === page) return;
    onChange(next);
    nodes.current[next]?.focus();
  }
  function onKeyDown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft':
      case 'ArrowDown':
      case 'ArrowRight':
        select(page === 'amp' ? 'input' : 'amp');
        break;
      case 'Home': select('amp'); break;
      case 'End': select('input'); break;
      default: return;
    }
    event.preventDefault();
  }
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Lower panel" onKeyDown={onKeyDown} style={styles.pageSelector}>
      {panelPages.map(({ value, label, icon: Icon }) => {
        const selected = page === value;
        const color = selected ? '#f0f2ea' : '#485047';
        return (
          <Pressable key={value} ref={node => { nodes.current[value] = node; }}
            accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: selected }}
            tabStop={selected} onPress={() => select(value)}
            style={({ hovered, pressed, focusVisible }) => [
              styles.pageSegment, selected && styles.pageSelected, !selected && hovered && styles.pageHovered,
              pressed && styles.pagePressed, focusVisible && styles.pageFocused,
            ]}>
            <Icon color={color} />
            <Text accessible={false} style={[styles.pageLabel, { color }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function LowerPanel(): JSX.Element {
  const [page, setPage] = useState<PanelPage>('amp');
  const [side, setSide] = useState<InputSide>('left');
  return (
    <View style={styles.panel}>
      <View style={styles.pageRail}>
        <PanelSelector page={page} onChange={setPage} />
      </View>
      {page === 'amp' ? <AmpPage /> : <InputPage side={side} onSideChange={setSide} />}
    </View>
  );
}

export function App() {
  // On the view's root, so the keys reach it with nothing focused as well.
  useEffect(() => {
    const listener = (event: Event) => onHistoryKey(event as KeyboardEvent);
    root.addEventListener('keydown', listener);
    return () => root.removeEventListener('keydown', listener);
  }, []);
  return (
    <ThemeProvider theme={theme}>
      <View style={styles.root}>
        <View style={styles.header}>
          <Image source={mark} style={styles.logo} />
          <Text style={styles.name}>CENTISH</Text>
          <Text style={styles.subtitle}>STUDIO AMP</Text>
          <View style={{ flex: 1 }} />
          <Toggle parameter={p.bypass} color="coral" />
          <Toggle parameter={p.cab} color="lime" />
          <Toggle parameter={p.double} color="lime" />
          <Slider parameter={p.spread} size="sm" color="lime" width={152} />
        </View>
        <Toolbar />
        <View style={styles.knobs}>
          <Trim parameter={p.input} />
          <Trim parameter={p.gate} />
          <View style={styles.knobRule} />
          {dials.map(dial => (
            <View key={dial.info.id} style={styles.dial}>
              <Knob parameter={dial} size="lg" resetOnHome
                color={dial === p.leadDrive ? 'coral' : 'neutral'} />
            </View>
          ))}
          <View style={styles.knobRule} />
          <Trim parameter={p.output} />
        </View>
        <LowerPanel />
        <View style={styles.strip}>
          <Meter input />
          <Meter input={false} />
          <View style={styles.quality}>
            <Text style={styles.caption} accessible={false}>OVERSAMPLING</Text>
            <ThemeProvider theme={stripTheme}>
              <SegmentedControl parameter={p.oversampling} size="sm"
                style={{ alignSelf: 'center' }} styles={{ segment: { minWidth: 48, paddingHorizontal: 8 } }} />
            </ThemeProvider>
          </View>
        </View>
      </View>
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#eaece4' },
  header: { height: 88, paddingHorizontal: 32, alignItems: 'center', flexDirection: 'row',
    backgroundColor: '#dce0d4', gap: 16, borderBottomWidth: 1, borderColor: '#c5ccba' },
  logo: { width: 34, height: 40 },
  name: { fontSize: 26, fontWeight: 'bold', color: '#222926', letterSpacing: 1.7 },
  subtitle: { fontSize: 11, fontWeight: 'bold', letterSpacing: 2, color: '#545b51', marginTop: 4 },
  knobs: { height: 196, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 32 },
  trim: { width: 96, alignItems: 'center', position: 'relative' },
  gateLight: {
    position: 'absolute',
    top: 2,
    right: 12,
    width: 9,
    height: 9,
    borderRadius: 5,
    borderWidth: 1,
    pointerEvents: 'none',
    backgroundColor: '#c9cebf',
    borderColor: '#8d9486',
  },
  gateLightLit: {
    backgroundColor: '#92d141',
    borderColor: '#568023',
  },
  knobRule: { width: 1, height: 120, marginHorizontal: 10, backgroundColor: '#c5ccba' },
  dial: { flex: 1, alignItems: 'center' },
  panel: { flex: 1, flexDirection: 'row', alignItems: 'center',
    borderTopWidth: 1, borderColor: '#c5ccba', position: 'relative' },
  pageRail: { position: 'absolute', left: 24, top: 0, bottom: 0, justifyContent: 'center', zIndex: 1 },
  pageSelector: { width: 96, flexDirection: 'column', padding: 3, gap: 2,
    borderWidth: 1, borderColor: '#c5ccba', borderRadius: 6, backgroundColor: '#dce0d4' },
  pageSegment: { width: '100%', height: 56, alignItems: 'center', justifyContent: 'center', gap: 4,
    borderRadius: 4, cursor: 'pointer' },
  pageSelected: { backgroundColor: '#2c3430' },
  pageHovered: { backgroundColor: '#c9cebf' },
  pagePressed: { opacity: 0.8 },
  pageFocused: { outlineWidth: 2, outlineColor: '#485047', outlineOffset: 2 },
  pageLabel: { fontSize: 12, fontWeight: 'bold' },
  ampPage: { flex: 1, flexDirection: 'row', alignItems: 'stretch', marginLeft: 136, paddingRight: 24,
    gap: 32 },
  ampRule: { width: 1, height: 220, alignSelf: 'center', backgroundColor: '#c5ccba' },
  switchesContent: { flexGrow: 1, justifyContent: 'center', gap: 28, paddingHorizontal: 24, paddingVertical: 20 },
  graphicContent: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 56,
    paddingHorizontal: 24, paddingVertical: 20 },
  inputPage: { flex: 1, alignSelf: 'stretch', justifyContent: 'center', marginLeft: 136, paddingRight: 24 },
  // Each lower-panel section is framed: a tinted header bar over its controls.
  // On Input the header carries L | R and the copies, which edit Input Boost and Input EQ alike.
  // One height on both pages, so the frame stays put when the page changes.
  frame: { height: 298, borderWidth: 1, borderColor: '#c5ccba', borderRadius: 8, overflow: 'hidden' },
  frameHeader: { height: 40, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12,
    backgroundColor: '#dce0d4', borderBottomWidth: 1, borderColor: '#c5ccba' },
  frameTitle: { fontSize: 10, fontWeight: 'bold', letterSpacing: 1.3, color: '#545b51' },
  sideNote: { fontSize: 11, color: '#485047' },
  inputSideSelector: { width: 140, alignSelf: 'center' },
  inputSections: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 12, paddingVertical: 10 },
  inputCopyButton: { width: 110, paddingHorizontal: 6 },
  boostControls: { width: 232, alignItems: 'center', gap: 14 },
  inactiveControls: { opacity: 0.8 },
  switch: { width: 200, justifyContent: 'flex-start' },
  faders: { flexDirection: 'row', alignItems: 'flex-end', gap: 24 },
  hertz: { width: 20, fontSize: 11, fontWeight: 'bold', color: '#545b51', marginBottom: 1 },
  strip: { height: 76, paddingHorizontal: 40, backgroundColor: '#222926',
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  level: { flexDirection: 'row', gap: 16 },
  legend: { fontWeight: 'bold', letterSpacing: 1.3, fontSize: 11, color: '#eaece4', width: 32 },
  quality: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  caption: { fontWeight: 'bold', letterSpacing: 1.3, fontSize: 11, color: '#eaece4' },
});
