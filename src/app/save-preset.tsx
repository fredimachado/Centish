import { Button, TextField } from '@soundor/components';
import { Modal, StyleSheet, Text, View } from '@soundor/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { presets, type Preset, type PresetRef } from 'soundor:presets';
import type { UiNode } from 'soundor:ui';

const ink = '#222926';

// Soundor's file name for a preset name: the name without the characters
// file systems refuse. Two names with the same file name, letter case aside,
// are one preset to Soundor: saving the second would number it ("Warm 2").
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
function fileId(name: string) {
  let id = [...name].map(c => (/[<>:"/\\|?*]/.test(c) || c.charCodeAt(0) < 32 ? '-' : c)).join('')
    .trim().replace(/[. ]+$/, '');
  if (id.length > 100) id = id.slice(0, 100).trim();
  if (id === '' || id.startsWith('.')) id = `Preset${id}`;
  return RESERVED.test(id) ? `${id}-` : id;
}

/** The user preset a save under `name` would replace, if there is one. Factory presets are never replaced. */
export function userPresetNamed(name: string, list: readonly Preset[] = presets.list()): Preset | undefined {
  if (name.trim() === '') return undefined;
  const id = fileId(name.trim()).toLowerCase();
  return list.find(preset => preset.ref.source === 'user' && preset.ref.id.toLowerCase() === id);
}

/**
 * Saves the panel as the user preset `name`: the one of that name gets the
 * current values, else a new one is made. Either way it is selected. Not an
 * undo step: Undo never touches preset files.
 */
export function savePreset(name: string): Promise<PresetRef> {
  const existing = userPresetNamed(name);
  return existing ? presets.overwrite(existing.ref) : presets.save({ name: name.trim() });
}

const usePresetList = () => useSyncExternalStore(presets.subscribe, presets.list);

/** The Save preset dialog, open while mounted; `onClose` after a save or a cancel. */
export function SaveDialog({ name: initial, onClose }: { name: string; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<UiNode>(null);
  const existing = userPresetNamed(name, usePresetList());
  const canSave = name.trim() !== '' && !saving;

  // The name selected, so typing replaces it.
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const cancel = () => {
    if (!saving) onClose();
  };
  const save = () => {
    if (!canSave) return;
    setSaving(true);
    setError(undefined);
    savePreset(name).then(onClose, (reason: unknown) => {
      setSaving(false);
      setError(`Not saved: ${reason instanceof Error ? reason.message : String(reason)}`);
    });
  };

  return (
    <Modal onRequestClose={cancel} dismissOnBackdropPress accessibilityLabel="Save preset"
      backdropStyle={styles.backdrop}>
      <View style={styles.centre}>
        <View style={styles.card}>
          <Text style={styles.title} accessibilityRole="header">Save preset</Text>
          <TextField ref={input} label="Name" placeholder="Preset name" value={name} width={DIALOG_WIDTH - 2 * PADDING}
            onChange={text => { setName(text); setError(undefined); }} onSubmit={save}
            description={existing ? `Replaces your preset “${existing.name}”.` : 'Saves a new preset under User.'}
            error={error} />
          <View style={styles.buttons}>
            <Button size="sm" onPress={cancel} disabled={saving}>Cancel</Button>
            <Button size="sm" variant="accent" onPress={save} disabled={!canSave} loading={saving}
              styles={{ root: { minWidth: 72 } }}>
              Save
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const DIALOG_WIDTH = 340;
const PADDING = 20;

const styles = StyleSheet.create({
  backdrop: { backgroundColor: 'rgba(23, 28, 26, 0.45)' },
  // Presses beside the card reach the backdrop, which cancels.
  centre: { flex: 1, alignItems: 'center', justifyContent: 'center', pointerEvents: 'box-none' },
  card: { width: DIALOG_WIDTH, padding: PADDING, gap: 14, borderRadius: 6, backgroundColor: '#eaece4',
    borderWidth: 1, borderColor: '#9eae86', boxShadow: [{ offsetY: 6, blur: 24, color: 'rgba(23, 28, 26, 0.35)' }] },
  title: { fontSize: 14, fontWeight: 'bold', color: ink },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
});
