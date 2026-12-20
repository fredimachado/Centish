import { Knob, Plot, SegmentedControl, Toggle, formatters } from '@soundor/components';
import { useKnob } from '@soundor/components/headless';
import { StyleSheet, Text, View, useParameter } from '@soundor/react';
import { useEffect, useMemo, type JSX } from 'react';
import { inputSides, type InputSide, type SelectedInput } from './input-sides';

import { responsePoints, type InputEqValues } from './input-eq';

const PLOT_WIDTH = 328;
const PLOT_HEIGHT = 214;
const PLOT_POINTS = PLOT_WIDTH;
const FLAT_RESPONSE: readonly (readonly [number, number])[] = [[20, 0], [20000, 0]];

export interface BandParameter {
  beginGesture(options?: { history?: boolean }): void;
  set(value: number): void;
  endGesture(): void;
}

type BandGesture =
  | { readonly kind: 'idle' }
  | { readonly kind: 'frequency' }
  | { readonly kind: 'both' };

export function displayedResponsePoints(
  enabled: boolean,
  settings: InputEqValues,
  count: number,
): readonly (readonly [number, number])[] {
  return enabled ? responsePoints(settings, count) : FLAT_RESPONSE;
}

export function createBandController(frequency: BandParameter, gain: BandParameter) {
  let gesture: BandGesture = { kind: 'idle' };

  const begin = (): void => {
    if (gesture.kind !== 'idle') return;
    frequency.beginGesture({ history: true });
    gesture = { kind: 'frequency' };
    try {
      gain.beginGesture({ history: true });
      gesture = { kind: 'both' };
    } catch (error) {
      gesture = { kind: 'idle' };
      frequency.endGesture();
      throw error;
    }
  };

  const move = ([hz, db]: readonly [number, number]): void => {
    if (!Number.isFinite(hz) || !Number.isFinite(db)) return;
    const clampedHz = Math.max(20, Math.min(20000, hz));
    const clampedDb = Math.max(-12, Math.min(12, db));
    frequency.set(clampedHz);
    gain.set(clampedDb);
  };

  const end = (): void => {
    const open = gesture;
    gesture = { kind: 'idle' };
    if (open.kind === 'idle') return;
    if (open.kind === 'frequency') {
      frequency.endGesture();
      return;
    }
    try {
      frequency.endGesture();
    } finally {
      gain.endGesture();
    }
  };

  return { begin, move, end };
}

const knobStyles = {
  label: { fontSize: 11 },
  value: { fontSize: 11 },
} as const;

type InputResponse = {
  readonly enabled: boolean;
  readonly settings: InputEqValues;
  readonly points: ReturnType<typeof displayedResponsePoints>;
};

function useInputResponse(input: SelectedInput): InputResponse {
  const enabled = useParameter(input.inEq);
  const inEqType = useParameter(input.inEqType);
  const inEqFreq = useParameter(input.inEqFreq);
  const inEqQ = useParameter(input.inEqQ);
  const inEqGain = useParameter(input.inEqGain);
  const inLowCut = useParameter(input.inLowCut);
  const inHighCut = useParameter(input.inHighCut);
  const definition = useParameter(input.definition);
  return useMemo(() => {
    const settings = { inEqType, inEqFreq, inEqQ, inEqGain, inLowCut, inHighCut, definition };
    return { enabled, settings, points: displayedResponsePoints(enabled, settings, PLOT_POINTS) };
  }, [enabled, inEqType, inEqFreq, inEqQ, inEqGain, inLowCut, inHighCut, definition]);
}

export function InputEqPanel({ side, double, inactive }: {
  readonly side: InputSide;
  readonly double: boolean;
  readonly inactive: boolean;
}): JSX.Element {
  const input = inputSides[side];
  const selectedResponse = useInputResponse(input);
  const otherResponse = useInputResponse(inputSides[side === 'left' ? 'right' : 'left']);
  const { enabled, settings, points } = selectedResponse;
  const qWheel = useKnob({ parameter: input.inEqQ });

  const controller = useMemo(() => createBandController(input.inEqFreq, input.inEqGain), [input.inEqFreq, input.inEqGain]);
  useEffect(() => () => controller.end(), [controller]);

  return (
    <View style={styles.root}>
      <View style={styles.rule} />
      <View style={[styles.controls, inactive && styles.inactiveControls]}>
        <View style={styles.headerRow}>
          <Toggle parameter={input.inEq} label="Input EQ" accessibilityLabel={input.inEq.info.label} color={inactive ? 'neutral' : 'lime'} style={styles.toggle} />
        </View>
        <View style={styles.headerRow}>
          <SegmentedControl
            parameter={input.inEqType}
            size="sm"
            styles={{ segment: styles.typeSegment }}
          />
        </View>
        <View style={styles.knobRow}>
          <View style={styles.knobCell}>
            <Knob
              parameter={input.inEqFreq}
              label="Frequency"
              accessibilityLabel={input.inEqFreq.info.label}
              size="sm"
              resetOnHome
              styles={knobStyles}
            />
          </View>
          <View style={styles.knobCell}>
            <Knob
              parameter={input.inEqQ}
              label="Q"
              accessibilityLabel={input.inEqQ.info.label}
              size="sm"
              resetOnHome
              styles={knobStyles}
            />
          </View>
          <View style={styles.knobCell}>
            <Knob
              parameter={input.inEqGain}
              label="Gain"
              accessibilityLabel={input.inEqGain.info.label}
              size="sm"
              origin={0}
              resetOnHome
              styles={knobStyles}
            />
          </View>
        </View>
        <View style={styles.knobRow}>
          <View style={styles.knobCell}>
            <Knob parameter={input.inLowCut} label="Low Cut" accessibilityLabel={input.inLowCut.info.label} size="sm" resetOnHome styles={knobStyles} />
          </View>
          <View style={styles.knobCell}>
            <Knob parameter={input.inHighCut} label="High Cut" accessibilityLabel={input.inHighCut.info.label} size="sm" resetOnHome styles={knobStyles} />
          </View>
          <View style={styles.knobCell}>
            <Knob parameter={input.definition} label="Definition" accessibilityLabel={input.definition.info.label} size="sm" origin={0} resetOnHome styles={knobStyles} />
          </View>
        </View>
      </View>
      <View style={styles.plotColumn}>
        <Plot width={PLOT_WIDTH} height={PLOT_HEIGHT} accessibilityLabel={side === 'left' ? 'Input EQ response' : 'Input EQ response R'}>
          <Plot.XAxis
            domain={[20, 20000]}
            scale="log"
            ticks={[20, 100, 1000, 5000, 20000]}
            format={hz => (hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`)}
          />
          <Plot.YAxis
            domain={[-15, 15]}
            ticks={[-12, -6, 0, 6, 12]}
            format={formatters.decibels}
          />
          <Plot.Grid />
          <Plot.Line points={otherResponse.points} extend color="#485047" opacity={0.25} hideInReadout />
          <Plot.Line
            points={points}
            extend
            color={enabled && !inactive ? 'lime' : '#7f8090'}
            opacity={enabled && !inactive ? 1 : 0.65}
          />
          <Plot.Marker
            x={settings.inEqFreq}
            y={settings.inEqGain}
            color={enabled && !inactive ? 'lime' : '#9ca399'}
            accessibilityLabel={side === 'left' ? 'Input EQ band' : 'Input EQ band R'}
            describeValue={(hz, db) => `${input.inEqFreq.format(hz)}, ${input.inEqGain.format(db)}`}
            constrain={([hz, db]) => [
              Math.max(20, Math.min(20000, hz)),
              Math.max(-12, Math.min(12, db)),
            ]}
            onMoveStart={controller.begin}
            onMove={controller.move}
            onMoveEnd={controller.end}
            onWheel={qWheel.handlers.onWheel}
          />
        </Plot>
        <View style={styles.inactiveSlot}>
          {!double && <Text style={styles.inactiveText}>Right input is inactive until Double is on.</Text>}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  plotColumn: { width: PLOT_WIDTH },
  inactiveSlot: { height: 24, marginTop: 8, justifyContent: 'center' },
  inactiveText: { fontSize: 11, color: '#485047', textAlign: 'center' },
  inactiveControls: { opacity: 0.8 },
  root: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 32,
  },
  rule: {
    width: 1,
    height: 236,
    backgroundColor: '#c5ccba',
  },
  controls: {
    width: 367,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  toggle: {
    width: 102,
  },
  typeSegment: {
    paddingHorizontal: 6,
  },
  knobRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 14,
  },
  knobCell: {
    width: 113,
    alignItems: 'center',
  },
});
