import { Button, Fader, Knob, SegmentedControl, Slider } from '@soundor/components';
import { ThemeProvider } from '@soundor/components/theme';
import { Image, Pressable, StyleSheet, Text, View, useParameter, useStateValue } from '@soundor/react';
import type { IrSide } from 'soundor:native';
import type { Parameter } from 'soundor:parameters';
import { state } from 'soundor:state';
import type { UiNode } from 'soundor:ui';
import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { parameters as p, closeGestures } from './gestures';
import * as ir from './ir';
import rack from '../../assets/rack.svg';
import dial from '../../assets/dial.svg';
import lever from '../../assets/lever.svg';
import center from '../../assets/lever-center.svg';
import cabinet from '../../assets/cab.svg';

const knobs = [p.volume, p.master, p.treble, p.bass, p.mid, p.leadDrive, p.leadMaster];
const bands = [p.eq80, p.eq240, p.eq750, p.eq2200, p.eq6600];
const ivory = '#fffdf5';
const red = '#ff795e';
const clear = '#00000000';

// The Soundor knob still owns the full hit area, gestures, focus and readout.
// Draw the physical cap below it and the white pointer above it.
const dialTheme = {
  size: { knobLg: 98 },
  color: { control: clear, controlRim: clear, track: clear, trackFill: clear, accent: clear, border: clear },
} as const;

function Dial({ parameter }: { parameter: typeof knobs[number] }) {
  const value = useParameter(parameter);
  return <View style={s.dial}>
    <Text style={s.label}>{parameter.info.label.toUpperCase()}</Text>
    <View style={s.face}>
      {Array.from({ length: 11 }, (_, n) => {
        const angle = (n - 5) * 27 * Math.PI / 180;
        return <Text key={n} accessible={false} style={[s.tick, {
          left: 39 + 39 * Math.sin(angle), top: 42 - 39 * Math.cos(angle),
        }]}>{n % 2 ? '·' : n}</Text>;
      })}
      <Image source={dial} style={s.cap} />
      <Knob parameter={parameter} size="lg" showLabel={false} resetOnHome
        accessibilityLabel={parameter.info.label} styles={{ value: { fontSize: 15, marginTop: 6 } }} />
      <View style={[s.pointer, { transform: [{ rotate: `${value * 27 - 135}deg` }] }]}>
        <View style={s.mark} />
      </View>
    </View>
  </View>;
}

function Switch({ parameter, children }: {
  parameter: Parameter<boolean>; children: (on: boolean) => ReactNode;
}) {
  const checked = useParameter(parameter);
  return <Pressable accessibilityRole="togglebutton" accessibilityLabel={parameter.info.label}
    accessibilityState={{ checked }}
    onPress={() => closeGestures(() => parameter.set(!parameter.get(), { history: true }))}
    style={({ pressed, hovered, focusVisible }) => [s.button, {
      opacity: pressed ? 0.75 : 1, backgroundColor: hovered ? '#ffffff10' : clear,
      outlineWidth: focusVisible ? 2 : 0, outlineColor: ivory,
    }]}>
    {children(checked)}
  </Pressable>;
}

function Lever({ up }: { up: boolean | null }) {
  return <Image source={up === null ? center : lever}
    style={{ width: 46, height: 72, transform: [{ rotate: up === false ? '180deg' : '0deg' }] }} />;
}

function PanelSwitch({ parameter }: { parameter: Parameter<boolean> }) {
  const channel = parameter === p.lead;
  return <Switch parameter={parameter}>{on => <View style={s.switch}>
    <Text style={s.label}>{channel ? 'CHANNEL' : parameter.info.label.toUpperCase()}</Text>
    <Lever up={on} />
    <View style={s.row}>
      <View style={[s.lamp, on && s.lit]} />
      <Text style={s.label}>{channel ? (on ? 'LEAD' : 'RHYTHM') : (on ? 'ON' : 'OFF')}</Text>
    </View>
  </View>}</Switch>;
}

function EqMode() {
  const mode = useParameter(p.eq);
  return <View style={s.switch}>
    <Pressable accessibilityRole="button" accessibilityLabel="Cycle EQ mode"
      onPress={() => closeGestures(() => p.eq.set(mode === 'in' ? 'out' : mode === 'out' ? 'auto' : 'in', { history: true }))}
      style={({ focusVisible, hovered }) => [s.button, { width: 78, outlineWidth: focusVisible ? 2 : 0,
        outlineColor: ivory, backgroundColor: hovered ? '#ffffff10' : clear }]}>
      <Text style={s.label}>EQ</Text>
      <Lever up={mode === 'out' ? null : mode === 'in'} />
    </Pressable>
    <SegmentedControl style={{ alignSelf: 'center' }} parameter={p.eq} size="sm"
      styles={{ root: { padding: 1 }, segment: { minWidth: 34, height: 20, paddingHorizontal: 5 } }} />
  </View>;
}

function GraphicEq() {
  return <View style={s.eq}>
    <Text style={s.caption}>GRAPHIC EQ   /   ±10 dB</Text>
    <View style={s.faders}>
      {[0, 1, 2, 3, 4].map(i => <View key={i} style={[s.rule, { top: 38 + 49 * i, height: i === 2 ? 2 : 1 }]} />)}
      <ThemeProvider theme={{ color: { track: '#070707', trackFill: clear, control: '#181819', controlRim: '#050505' } }}>
        {bands.map(parameter => <Fader key={parameter.info.id} parameter={parameter}
          size="sm" length={230} origin={0} label={parameter.info.label.replace('EQ ', '')}
          accessibilityLabel={parameter.info.label} styles={{
            label: s.label, value: { fontSize: 13, color: ivory },
            track: { width: 8, left: 21 },
            thumb: { width: 33, left: 8.5, height: 20, marginTop: 7, borderRadius: 3,
              borderColor: '#464647', borderBottomWidth: 2 },
          }} />)}
      </ThemeProvider>
    </View>
    <Text style={s.label}>Hz</Text>
  </View>;
}

export function Rack() {
  return <View style={s.rack}>
    <Image source={rack} style={[s.ear, { left: 0 }]} />
    <Image source={rack} style={[s.ear, { right: 0 }]} />
    <View style={s.edge} />
    <View style={s.bank}>
      <View style={s.dials}>
        <ThemeProvider theme={dialTheme}>
          {knobs.map(parameter => <Dial key={parameter.info.id} parameter={parameter} />)}
        </ThemeProvider>
      </View>
      <View style={s.divider} />
      <View style={s.switches}>
        {[p.rhythmBright, p.lead, p.leadFat, p.leadBright].map(parameter =>
          <PanelSwitch key={parameter.info.id} parameter={parameter} />)}
        <EqMode />
      </View>
    </View>
    <GraphicEq />
  </View>;
}

/** Before the control in `node` takes a cancelled press for a release. */
function cancelOnPointerCancel(node: UiNode | null) {
  node?.addEventListener('pointercancel', ir.cancelTrim, true);
  return () => node?.removeEventListener('pointercancel', ir.cancelTrim, true);
}

/** The prototype's plain controls for the impulse responses: no design yet. */
function Responses() {
  const left = useStateValue(state.irLeft);
  const right = useStateValue(state.irRight);
  const linked = useStateValue(state.irLinked);
  const [side, setSide] = useState<IrSide>('left');
  const notices = useSyncExternalStore(ir.subscribe, ir.getNotices);
  // Its end comes before that of the controls in here, which would record a
  // trim still being changed.
  useLayoutEffect(ir.follow, []);
  const shown = linked ? 'left' : side;
  const level = useSyncExternalStore(ir.subscribe, () => ir.getTrim(shown));
  const name = ir.irName(shown === 'left' ? left : right) ?? 'Built-in cabinet';
  // Of a side that was linked meanwhile, too.
  const notice = linked ? `${notices.left} ${notices.right}`.trim() : notices[side];
  return <View style={s.responses}>
    {!linked && <Button size="sm" accessibilityLabel={`Cabinet side: ${shown}`}
      onPress={() => setSide(shown === 'left' ? 'right' : 'left')}>{shown === 'left' ? 'L' : 'R'}</Button>}
    <Text numberOfLines={notice ? 4 : 1} accessibilityLabel="Impulse response"
      style={[s.response, notice !== '' && s.notice]}>{notice || name}</Text>
    <View style={s.actions}>
      <View style={s.row}>
        <Button size="sm" accessibilityLabel="Load IR" onPress={() => void ir.load(shown)}>Load</Button>
        <Button size="sm" accessibilityLabel="Use built-in cabinet" onPress={() => ir.clear(shown)}>Built-in</Button>
        <Button size="sm" accessibilityLabel={linked ? 'Unlink cabinets' : 'Link cabinets'}
          onPress={() => ir.link(!linked)}>{linked ? 'L=R' : 'L/R'}</Button>
      </View>
      {level && <View ref={cancelOnPointerCancel}>
        <Slider size="sm" parameter={level} accessibilityLabel="IR level"
          styles={{ root: s.level, control: { flex: 1 } }} />
      </View>}
    </View>
  </View>;
}

export function CabinetStrip() {
  return <View style={s.strip}>
    <Text style={s.title}>STUDIO PREAMP</Text>
    <View style={s.separator} />
    <Responses />
    <Image source={cabinet} style={{ width: 43, height: 38 }} />
    <Switch parameter={p.cab}>{on => <View style={s.cab}>
      <View style={[s.bezel, on ? s.latched : s.released]}>
        <View style={[s.lens, on && s.lit]}>{on && <View style={s.highlight} />}</View>
      </View>
      <View style={{ gap: 2 }}>
        <Text style={s.label}>CAB</Text>
        <Text style={[s.label, { color: on ? red : '#b1b8bc' }]}>{on ? 'ON' : 'OFF'}</Text>
      </View>
    </View>}</Switch>
    <View style={s.separator} />
    <Text style={s.caption}>OVERSAMPLING</Text>
    <SegmentedControl style={{ alignSelf: 'center' }} parameter={p.oversampling} size="sm"
      styles={{ segment: { minWidth: 44, paddingHorizontal: 8 } }} />
  </View>;
}

const s = StyleSheet.create({
  rack: { height: 383, flexDirection: 'row', alignItems: 'center', borderTopLeftRadius: 8,
    borderTopRightRadius: 8, backgroundColor: '#19191a', position: 'relative' },
  edge: { position: 'absolute', top: 0, left: 38, right: 38, height: 6, backgroundColor: '#272829',
    borderTopWidth: 2, borderColor: '#404142', pointerEvents: 'none' },
  ear: { position: 'absolute', width: 38, height: 383, pointerEvents: 'none' },
  bank: { marginLeft: 57, width: 756, height: 383 },
  dials: { flexDirection: 'row', height: 207, paddingTop: 39 },
  dial: { width: 108, alignItems: 'center', gap: 7 },
  face: { position: 'relative', width: 98 },
  cap: { position: 'absolute', top: 16, left: 16, width: 66, height: 66, pointerEvents: 'none' },
  pointer: { position: 'absolute', top: 18, left: 18, width: 62, height: 62, alignItems: 'center', pointerEvents: 'none' },
  mark: { height: 26, width: 4, borderRadius: 2, backgroundColor: ivory },
  tick: { position: 'absolute', width: 20, textAlign: 'center', fontWeight: 'bold', color: ivory, fontSize: 11, pointerEvents: 'none' },
  label: { fontSize: 12, color: ivory, fontWeight: 'bold', letterSpacing: 0.4 },
  divider: { height: 1, marginHorizontal: 12, backgroundColor: '#787773' },
  switches: { height: 166, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' },
  switch: { width: 138, height: 122, alignItems: 'center', gap: 7 },
  button: { borderRadius: 6, cursor: 'pointer', alignItems: 'center', gap: 7 },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  lamp: { width: 13, height: 13, borderRadius: 7, backgroundColor: '#4e211a', borderWidth: 2, borderColor: '#070606' },
  lit: { backgroundColor: red, boxShadow: [{ blur: 9, color: '#ff4426' }, { inset: true, offsetY: -3, blur: 4, color: '#82220999' }] },
  eq: { width: 273, height: 312, marginLeft: 13, alignItems: 'center', justifyContent: 'center', borderWidth: 2,
    borderRadius: 6, borderColor: '#dad7c9' },
  faders: { flexDirection: 'row', position: 'relative' },
  rule: { position: 'absolute', width: 250, backgroundColor: '#d2d0c6', pointerEvents: 'none' },
  strip: { height: 65, paddingHorizontal: 22, gap: 20, flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#20252a', borderBottomLeftRadius: 8, borderBottomRightRadius: 8 },
  title: { fontSize: 31, fontWeight: 900, fontStyle: 'italic', color: ivory, letterSpacing: -0.8 },
  separator: { width: 1, height: 19, backgroundColor: '#555c60' },
  caption: { fontSize: 12, fontWeight: 'bold', letterSpacing: 1.7, color: '#e1e0d9' },
  responses: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  response: { flex: 1, fontSize: 12, color: '#e1e0d9' },
  notice: { fontSize: 11 },
  actions: { gap: 5 },
  level: { flexDirection: 'row', alignItems: 'center' },
  cab: { width: 94, height: 46, flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 9 },
  bezel: { width: 36, height: 36, borderRadius: 18, borderWidth: 3, borderColor: '#090a0c', alignItems: 'center', justifyContent: 'center' },
  released: { backgroundColor: '#36393c', boxShadow: [{ offsetY: 2, blur: 4, color: '#000b' }, { inset: true, offsetY: 1, blur: 1, color: '#fff5' }] },
  latched: { backgroundColor: '#212529', boxShadow: [{ offsetY: 1, blur: 1, color: '#fff4' }, { inset: true, offsetY: 2, blur: 5, color: '#000b' }] },
  lens: { width: 11, height: 11, borderRadius: 6, backgroundColor: '#493633' },
  highlight: { width: 4, height: 3, borderRadius: 2, backgroundColor: '#fff9', marginLeft: 2, marginTop: 2 },
});
