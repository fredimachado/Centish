import { history } from 'soundor:history';
import { overlayRoot, type KeyboardEvent } from 'soundor:ui';
import { closeGestures } from './gestures';

/**
 * Undo and redo from the keyboard: Ctrl+Z (Cmd+Z on macOS) undoes,
 * Ctrl+Shift+Z (Cmd+Shift+Z) and Ctrl+Y redo. A text field keeps them for
 * its own text, and a control that handled the key keeps it. While a modal
 * dialog shows, the editor behind it takes none: a press on the dialog's
 * surface leaves nothing focused, and keys then reach the editor's root.
 */
export function onHistoryKey(event: KeyboardEvent) {
  const target = event.target;
  if (event.defaultPrevented || event.altKey || target?.type === 'input') return;
  if (overlayRoot.children.some(layer => layer.accessibility.modal)) return;
  const key = event.key.toLowerCase();
  const command = event.ctrlKey || event.metaKey;
  const undo = command && key === 'z' && !event.shiftKey;
  const redo = (command && key === 'z' && event.shiftKey)
    || (event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'y');
  if (!undo && !redo) return;
  event.preventDefault();
  // A knob or fader moved by the arrow keys or the wheel keeps its edit open
  // for 250 ms after the last step; losing focus closes it, and so does
  // closeGestures() for a wheeled knob, which has no focus. So the edit just
  // made is the one undone, and Redo after it has nothing to redo.
  if (target?.focused && target.accessibility.role === 'adjustable') {
    target.blur();
    target.focus();
  }
  closeGestures(() => {
    if (!(redo ? history.canRedo() : history.canUndo())) return;
    try {
      if (redo) history.redo();
      else history.undo();
    } catch (error) {
      // A drag still holds what the step would change: the step waits for it.
      console.warn('Centish: undo or redo waits for the edit under way', error);
    }
  });
}
