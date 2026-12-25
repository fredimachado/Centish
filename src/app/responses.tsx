import { Button, SegmentedControl, Slider, Toggle } from '@soundor/components';
import { defaultTheme, ThemeProvider, useTheme } from '@soundor/components/theme';
import { StyleSheet, Text, View, useParameter, useStateValue } from '@soundor/react';
import {
  useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject,
} from 'react';
import type { IrSide } from 'soundor:native';
import { state } from 'soundor:state';
import { announce, focusedNode, type UiNode } from 'soundor:ui';
import { parameters as p } from './gestures';
import * as ir from './ir';

// The free middle of the strip under the rack: which cabinet each side plays, at
// what level, and, on a small line of its own, whatever there is to say of it.

/** Milliseconds a change has to last to be spoken: a loaded file's fade is over by then. */
const SETTLED = 500;

/** Letters of a status that may take more than three lines, as an error of the system in it does. */
const LONG = 110;

const sideNames = { left: 'L', right: 'R' } as const;
const spokenNames = { left: 'Left', right: 'Right' } as const;
const opposite = { left: 'right', right: 'left' } as const;

function describe(playback: ir.Playback, loaded: boolean) {
  switch (playback.kind) {
    // The built-in cabinet is what there is until something else is known.
    case 'unconfirmed': return loaded && 'Waiting for audio.';
    case 'pending': return `The ${playback.playing ? 'last one' : 'built-in'} still plays.`;
    case 'fading': return 'Fading in.';
    case 'damaged': return 'Damaged, the built-in plays.';
    case 'ready': return false;
  }
}

/**
 * What is worth saying of the cabinets, of the side shown before the other one:
 * as it is written, and as it is spoken. `about` is whether it is of a side's own
 * response, and not just of where that is heard.
 */
function useStatus(shown: IrSide, cabinets: ir.Cabinets, loaded: Readonly<Record<IrSide, boolean>>) {
  const notices = useSyncExternalStore(ir.subscribe, ir.getNotices);
  const awaited = useSyncExternalStore(ir.subscribe, ir.getAwaited);
  const heard = useSyncExternalStore(ir.subscribe, ir.getPlayback);
  const cab = useParameter(p.cab);
  const double = useParameter(p.double);
  const linked = cabinets.kind === 'linked';

  const playback = (side: IrSide) => {
    const of = (voice: IrSide) => ir.playbackFor(voice, cabinets, heard);
    const said = of(side);
    const audible = cab && (side === 'left' || double);
    if (!audible) return said.kind === 'damaged' && 'Damaged.';
    // Of linked cabinets, both voices play the left one's.
    const other = linked && double && said.kind === 'ready' ? of('right') : said;
    return describe(other, loaded[side]);
  };
  const about = (side: IrSide) => [
    // Of a side that was linked meanwhile, too.
    linked ? notices.left || notices.right : notices[side],
    awaited?.side === side && 'Waiting for the file…',
    playback(side),
  ].filter(Boolean).join(' ');
  const sides: readonly IrSide[] = linked ? ['left'] : [shown, opposite[shown]];
  const side = sides.find(side => about(side) !== '');
  const line = (names: Readonly<Record<IrSide, string>>) => [
    side && (linked ? about(side) : `${names[side]}: ${about(side)}`),
    cabinets.kind === 'stereo' && 'Stereo, one level.',
    !cab ? 'Not heard: CAB is off.' : !linked && !double && `${names.right} not heard: Double is off.`,
  ].filter(Boolean).join(' ');
  return { line: line(sideNames), spoken: line(spokenNames), about: side !== undefined };
}

/** Speaks a new name with its status, or a new status alone, once it has lasted. */
function useAnnouncements(name: string, status: string) {
  const said = useRef({ name, status });
  useEffect(() => {
    if (said.current.name === name && said.current.status === status) return;
    const timer = setTimeout(() => {
      announce(said.current.name === name ? status : [`${name}.`, status].filter(Boolean).join(' '));
      said.current = { name, status };
    }, SETTLED);
    return () => clearTimeout(timer);
  }, [name, status]);
}

/** Controls that are not always there. With the focus in them, it goes to `heir` when they go. */
function Passing({ heir, children }: { heir: RefObject<UiNode | null>; children: ReactNode }) {
  const box = useRef<UiNode>(null);
  // This ends before the nodes are gone.
  useLayoutEffect(() => {
    const node = box.current;
    return () => { if (node?.contains(focusedNode())) heir.current?.focus(); };
  }, [heir]);
  return <View ref={box}>{children}</View>;
}

/**
 * A name on one line, its middle left out where it is too long: names of one
 * pack often differ at the end alone. A Text would drop the words that do not fit
 * without a trace, and draw a long word over what is beside it.
 */
function Name({ children: name, label }: { children: string; label: string }) {
  const box = useRef<UiNode>(null);
  const ruler = useRef<UiNode>(null);
  const [fitted, setFitted] = useState({ name, text: name });
  useLayoutEffect(() => {
    const letters = Array.from(name);
    const cut = (kept: number) => kept === letters.length ? name
      : `${letters.slice(0, Math.ceil(kept / 2)).join('')}…${letters.slice(letters.length - Math.floor(kept / 2)).join('')}`;
    // Tells of the room there is now and of each change of it, and of another font
    // in the ruler: a browser's bundled one may come long after the name is there.
    const watch = new ResizeObserver(() => {
      const room = box.current!.getBoundingClientRect().width;
      const resting = ruler.current!.text;
      const fits = (text: string) => {
        ruler.current!.text = text;
        return ruler.current!.getBoundingClientRect().width <= room;
      };
      let [least, most] = [0, letters.length];
      while (least < most) {
        const kept = Math.ceil((least + most) / 2);
        if (fits(cut(kept))) least = kept;
        else most = kept - 1;
      }
      ruler.current!.text = resting;
      setFitted({ name, text: cut(least) });
    });
    watch.observe(box.current!);
    watch.observe(ruler.current!);
    return () => watch.disconnect();
  }, [name]);
  return <View ref={box} style={s.nameBox}>
    <Text accessibilityLabel={label} style={s.name}>{fitted.name === name ? fitted.text : name}</Text>
    {/* The ruler rests on a text of its own: whoever looks for the name finds it once. */}
    <View style={s.rulerBox}><Text ref={ruler} accessible={false} style={s.name}>{`${name}…`}</Text></View>
  </View>;
}

/** Before the control in `node` takes a cancelled press for a release. */
function cancelOnPointerCancel(node: UiNode | null) {
  node?.addEventListener('pointercancel', ir.cancelTrim, true);
  return () => node?.removeEventListener('pointercancel', ir.cancelTrim, true);
}

export function Responses() {
  const left = useStateValue(state.irLeft);
  const right = useStateValue(state.irRight);
  const linked = useStateValue(state.irLinked);
  const stereo = useStateValue(state.irStereo);
  const [side, setSide] = useState<IrSide>('left');
  const load = useRef<UiNode>(null);
  const { color } = useTheme();
  // Its end comes before that of the controls in here, which would record a
  // trim still being changed.
  useLayoutEffect(ir.follow, []);
  const shown = linked ? 'left' : side;
  const level = useSyncExternalStore(ir.subscribe, () => ir.getTrim(shown));
  const names = { left: ir.irName(left), right: ir.irName(right) };
  const name = names[shown] ?? 'Built-in cabinet';
  const { line, spoken, about } = useStatus(shown, ir.readCabinets(), { left: left.length > 0, right: right.length > 0 });
  const whose = linked ? 'Both cabinets' : `${spokenNames[shown]} cabinet`;
  useAnnouncements(`${whose}: ${name}`, spoken);
  return <View style={s.responses}>
    <View style={s.texts}>
      <View style={s.first}>
        {linked ? <Text accessible={false} style={s.both}>L+R</Text> : <Passing heir={load}>
          <SegmentedControl<IrSide> label="Cabinet side" size="sm" value={side} onChange={setSide}
            options={(['left', 'right'] as const).map(value => ({
              value, label: sideNames[value], hint: `${spokenNames[value]} cabinet: ${names[value] ?? 'Built-in cabinet'}`,
            }))}
            styles={{ root: s.sides, segment: s.side }} />
        </Passing>}
        <Name label={`${whose}: ${name}`}>{name}</Name>
      </View>
      {line !== '' && <Text accessibilityLabel={`Cabinet status: ${spoken}`}
        style={[s.status, about && s.about, line.length > LONG && s.small]}>{line}</Text>}
    </View>
    <View style={s.controls}>
      <View style={s.row}>
        {names[shown] !== null && <Passing heir={load}>
          <Button size="sm" accessibilityLabel="Use built-in cabinet" accessibilityHint={whose}
            styles={{ root: s.button }} onPress={() => ir.clear(shown)}>Built-in</Button>
        </Passing>}
        <Button ref={load} size="sm" accessibilityHint={whose}
          styles={{ root: s.button }} onPress={() => void ir.load(shown)}>Load IR</Button>
      </View>
      <View style={s.row}>
        {level && <Passing heir={load}>
          <View ref={cancelOnPointerCancel}>
            <ThemeProvider theme={{ color: { track: '#070707', trackFill: '#00000000', control: '#181819', controlRim: '#464647' } }}>
              <Slider size="sm" parameter={level} label="" accessibilityLabel="IR level"
                accessibilityHint={`${linked || stereo ? 'Both cabinets' : whose}. Delete for 0 dB.`}
                styles={{ root: s.level, value: s.value, control: s.slider, thumb: s.thumb }} />
            </ThemeProvider>
          </View>
        </Passing>}
        <Toggle size="sm" value={linked} label="Link L/R" accessibilityLabel="Link cabinets" onChange={ir.link}
          styles={{ indicator: s.noLamp,
            // As a chosen segment looks: linked is what they are to begin with.
            root: { ...s.button, ...linked && { backgroundColor: color.selected, borderColor: color.border } },
            label: { ...s.link, ...linked && { color: color.selectedForeground } } }} />
      </View>
    </View>
  </View>;
}

/** What has to fit is in the bundled font: a system's own may be far wider than that of Windows, as on Linux. */
const fontFamily = defaultTheme.font.sans;

const s = StyleSheet.create({
  responses: { flex: 1, height: 65, marginHorizontal: -6, flexDirection: 'row', alignItems: 'center', gap: 10 },
  texts: { flex: 1 },
  first: { height: 20, flexDirection: 'row', alignItems: 'center', gap: 8 },
  sides: { padding: 1 },
  side: { height: 16, minWidth: 23, paddingHorizontal: 0 },
  both: { fontFamily, fontSize: 11, fontWeight: 'bold', letterSpacing: 0.4, color: '#b1b8bc' },
  nameBox: { flex: 1, alignItems: 'flex-start', overflow: 'hidden' },
  name: { fontFamily, fontSize: 13, lineHeight: 18, fontWeight: 'bold', color: '#fffdf5' },
  rulerBox: { position: 'absolute', width: 10000, alignItems: 'flex-start', opacity: 0 },
  status: { marginTop: 2, fontFamily, fontSize: 11, lineHeight: 13, color: '#b1b8bc' },
  // Four lines of it fit, where the ordinary size has room for three.
  small: { marginTop: 0, fontSize: 10, lineHeight: 11 },
  about: { color: '#e1e0d9' },
  controls: { gap: 5, alignItems: 'flex-end' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  button: { width: 56, height: 22, minWidth: 0, paddingHorizontal: 0 },
  noLamp: { display: 'none' },
  link: { fontSize: 10, letterSpacing: 0 },
  level: { width: 56, gap: 0 },
  value: { fontSize: 10 },
  // The ring of the focus would cover the value, at its usual distance.
  slider: { height: 11, outlineOffset: 0 },
  thumb: { height: 10 },
});
