import type { HistoryOptions } from 'soundor:history';
import { parameters as raw } from 'soundor:parameters';

// A knob or fader moved by the wheel or the arrow keys keeps its History
// gesture open for 250 ms after the last step, and only the control itself
// can end it early (losing focus does; a wheeled knob has none). History
// offers no way to end another control's gesture. So a one-step action
// pressed in those 250 ms would land before the knob's step, or, if it writes
// that knob, fail with "belongs to a History gesture".
//
// The controls get these parameters instead of Soundor's: each one is the
// same parameter, but the app sees its gestures open and close, and
// closeGestures() can end them before such an action.

interface Gestured {
  beginGesture(options?: HistoryOptions): void;
  endGesture(): void;
  set(value: never, options?: HistoryOptions): void;
}

interface Hold {
  readonly parameter: Gestured;
  /** Gestures the controls began and have not yet ended. */
  depth: number;
  /** How many of those are open in History: all of them, or none after closeGestures(). */
  open: number;
  options: HistoryOptions | undefined;
}

const holds = new Set<Hold>();
let closing = false;

/** A control still in its gesture edits again: History gets the gesture back. */
function reopen(hold: Hold) {
  if (closing || hold.open > 0) return;
  while (hold.open < hold.depth) {
    hold.parameter.beginGesture(hold.options);
    hold.open++;
  }
}

/** `parameter` for a control, its gestures seen here. Soundor's own are below. */
export function track<P extends Gestured>(parameter: P): P {
  const hold: Hold = { parameter, depth: 0, open: 0, options: undefined };
  const own: Partial<Record<PropertyKey, unknown>> = {
    beginGesture(options?: HistoryOptions) {
      reopen(hold);
      parameter.beginGesture(options);
      hold.depth++;
      hold.open++;
      hold.options = options;
      holds.add(hold);
    },
    endGesture() {
      if (hold.depth === 0) {
        parameter.endGesture();
        return;
      }
      hold.depth--;
      if (hold.depth === 0) holds.delete(hold);
      if (hold.open === 0) return;
      hold.open--;
      parameter.endGesture();
    },
    set(value: never, options?: HistoryOptions) {
      reopen(hold);
      parameter.set(value, options);
    },
  };
  const bound = new Map<PropertyKey, unknown>();
  return new Proxy(parameter, {
    get(target, key) {
      if (Object.hasOwn(own, key)) return own[key];
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      if (!bound.has(key)) bound.set(key, value.bind(target));
      return bound.get(key);
    },
  });
}

/** Soundor's parameters, as the editor's controls must get them. */
export const parameters = Object.freeze(Object.fromEntries(
  Object.entries(raw).map(([id, parameter]) => [id, track(parameter as Gestured)]),
)) as typeof raw;

/**
 * Ends every control's open gesture, recording its step, then runs `action`.
 * Use it around a History transaction a button starts, so that one Undo
 * takes back the action and nothing else.
 */
export function closeGestures<T>(action: () => T): T {
  if (closing) return action();
  for (const hold of holds) {
    while (hold.open > 0) {
      hold.open--;
      hold.parameter.endGesture();
    }
  }
  closing = true;
  try {
    return action();
  } finally {
    closing = false;
  }
}
