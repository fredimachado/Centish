import { Button, DropdownMenu, Menu, SegmentedControl, Tooltip } from '@soundor/components';
import {
  ChevronDown, ChevronLeft, ChevronRight, Copy, Redo2, Save, Undo2,
  type IconComponent, type StrokeIconProps,
} from '@soundor/icons/lucide';
import { StyleSheet, Text, View, useHistory, usePresetSelection, useStateValue } from '@soundor/react';
import { useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { history } from 'soundor:history';
import { parameters as p } from 'soundor:parameters';
import { presets, type Preset } from 'soundor:presets';
import { state, type CompareSide } from 'soundor:state';
import type { UiNode } from 'soundor:ui';

import { copyCompare, otherSide, switchCompare } from './compare';
import { closeGestures } from './gestures';
import { SaveDialog } from './save-preset';

export const TOOLBAR_HEIGHT = 48;
const MENU_WIDTH = 250;
const ink = '#222926';
const muted = '#545b51';
const icon = '#485047';
const coral = '#c14c2e';

// Every parameter, so Reset also covers the ones added later. Each one is
// only ever set to its own default.
interface Resettable { readonly info: { readonly default: unknown }; set(value: unknown): void }
const everything: readonly Resettable[] = Object.values(p);

/**
 * Every parameter back to its default, the setup's too: one undo step. The
 * defaults are the first factory preset, so that one is selected and the
 * header names what is on the panel.
 */
export function reset() {
  closeGestures(() => history.transaction('Reset amp', () => {
    const defaults = presets.list()[0];
    if (defaults) presets.load(defaults.ref);
    for (const parameter of everything) parameter.set(parameter.info.default);
  }));
}

/** Loads a preset into the setup showing: one undo step. */
export function loadPreset(preset: Preset) {
  closeGestures(() => presets.load(preset.ref, { history: { label: `Load ${preset.name}` } }));
}

/** Where the selected preset is in `list`, -1 for none or one not in it. */
function selectedIndex(list: readonly Preset[]) {
  const { selected } = presets.getSnapshot();
  return list.findIndex(preset => preset.ref.source === selected?.source && preset.ref.id === selected.id);
}

/** The previous or next preset, factory then user, wrapping; from none, the last or the first. */
export function stepPreset(delta: -1 | 1) {
  const list = presets.list();
  const index = selectedIndex(list);
  const next = index < 0 ? (delta === 1 ? 0 : list.length - 1) : (index + delta + list.length) % list.length;
  const preset = list[next];
  if (preset) loadPreset(preset);
}

/** Every preset, re-rendering when the user's change. */
const usePresetList = () => useSyncExternalStore(presets.subscribe, presets.list);

// The row under the header: the preset and its save button, A/B, undo and redo, and Reset.
export function Toolbar() {
  return (
    <View style={styles.toolbar} accessibilityRole="toolbar" accessibilityLabel="Presets and history">
      <Text style={styles.caption} accessible={false}>PRESET</Text>
      <PresetControls />
      <View style={styles.rule} />
      <Text style={styles.caption} accessible={false}>COMPARE</Text>
      <CompareControls />
      <View style={{ flex: 1 }} />
      <UndoRedo />
      <View style={styles.rule} />
      <Button onPress={reset} variant="ghost" size="sm">Reset</Button>
    </View>
  );
}

function PresetControls() {
  const { name: selectedName, modified } = usePresetSelection(presets);
  const list = usePresetList();
  const index = selectedIndex(list);
  const name = list[index]?.name ?? selectedName ?? 'Custom';
  const factory = list.filter(preset => preset.ref.source === 'factory');
  const user = list.filter(preset => preset.ref.source === 'user');
  const item = (preset: Preset) => (
    <Menu.Item key={`${preset.ref.source}:${preset.ref.id}`} checked={preset === list[index]}
      onPress={() => loadPreset(preset)}>
      {preset.name}
    </Menu.Item>
  );
  return (
    <View style={styles.group}>
      <IconButton icon={ChevronLeft} label="Previous preset" onPress={() => stepPreset(-1)} />
      <DropdownMenu>
        <DropdownMenu.Trigger>
          <Button size="sm" accessibilityLabel={`Preset menu: ${name}${modified ? ', modified' : ''}`}
            styles={{ root: { width: MENU_WIDTH, paddingHorizontal: 0 } }}>
            <View style={styles.menuFace}>
              <Text style={styles.index}>{index < 0 ? '—' : String(index + 1).padStart(2, '0')}</Text>
              <Text numberOfLines={1} style={styles.presetName}>{name}</Text>
              {modified && <View style={styles.modified} />}
              <ChevronDown size={12} color={icon} strokeWidth={1.75} />
            </View>
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content size="sm" accessibilityLabel="Presets" styles={{ root: { minWidth: MENU_WIDTH } }}>
          <Menu.Label>Factory</Menu.Label>
          {factory.map(item)}
          {user.length > 0 && <Menu.Divider />}
          {user.length > 0 && <Menu.Label>User</Menu.Label>}
          {user.map(item)}
        </DropdownMenu.Content>
      </DropdownMenu>
      <IconButton icon={ChevronRight} label="Next preset" onPress={() => stepPreset(1)} />
      <SavePreset name={index < 0 ? selectedName ?? '' : name} />
    </View>
  );
}

/** The save button, and its dialog, prefilled with `name`. */
function SavePreset({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<UiNode>(null);
  return (
    <>
      <IconButton ref={button} icon={Save} label="Save preset" onPress={() => {
        // Focused first, so the dialog gives focus back to it when it closes.
        button.current?.focus();
        setOpen(true);
      }} />
      {open && <SaveDialog name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

const SIDES = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B' },
] as const satisfies readonly { value: CompareSide; label: string }[];

function CompareControls() {
  const side = useStateValue(state.compareSide);
  const from = side.toUpperCase();
  const to = otherSide(side).toUpperCase();
  return (
    <View style={styles.group}>
      <SegmentedControl<CompareSide> size="sm" label="Compare A/B" options={SIDES} value={side}
        onChange={switchCompare}
        styles={{ root: { alignSelf: 'center', padding: 2 }, segment: { height: 20, minWidth: 30, paddingHorizontal: 0 } }} />
      <Button size="sm" variant="ghost" accessibilityLabel={`Copy ${from} to ${to}`} onPress={copyCompare}
        leading={<Copy size={12} color={icon} strokeWidth={1.75} />}>
        {`${from} → ${to}`}
      </Button>
    </View>
  );
}

function UndoRedo() {
  const status = useHistory();
  return (
    <View style={styles.group}>
      <IconButton icon={Undo2} label="Undo" tip={status.undoLabel ? `Undo: ${status.undoLabel}` : 'Undo'}
        disabled={!status.canUndo} onPress={() => closeGestures(status.undo)} />
      <IconButton icon={Redo2} label="Redo" tip={status.redoLabel ? `Redo: ${status.redoLabel}` : 'Redo'}
        disabled={!status.canRedo} onPress={() => closeGestures(status.redo)} />
    </View>
  );
}

function IconButton({ icon: Icon, label, tip = label, disabled, onPress, ref }: {
  ref?: Ref<UiNode>;
  icon: IconComponent<StrokeIconProps>;
  label: string;
  tip?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Tooltip content={tip}>
      <Button ref={ref} size="sm" variant="ghost" accessibilityLabel={label} disabled={disabled} onPress={onPress}
        leading={<Icon size={15} color={icon} strokeWidth={1.75} />}
        styles={{ root: { width: 30, paddingHorizontal: 0 } }} />
    </Tooltip>
  );
}

const styles = StyleSheet.create({
  toolbar: { height: TOOLBAR_HEIGHT, paddingHorizontal: 32, flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: '#e3e6dc', borderBottomWidth: 1, borderColor: '#c5ccba' },
  caption: { fontSize: 10, fontWeight: 'bold', letterSpacing: 1.3, color: muted },
  group: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rule: { width: 1, height: 20, marginHorizontal: 6, backgroundColor: '#c5ccba' },
  menuFace: { width: MENU_WIDTH - 20, flexDirection: 'row', alignItems: 'center', gap: 8 },
  index: { fontSize: 11, fontWeight: 'bold', color: muted, width: 16 },
  presetName: { flex: 1, fontSize: 12, fontWeight: 'bold', color: ink },
  modified: { width: 6, height: 6, borderRadius: 3, backgroundColor: coral },
});
