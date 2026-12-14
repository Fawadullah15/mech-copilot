/**
 * Pure undo/redo history for CAD editor state (sections + features).
 * Immutable snapshots; capped stack.
 */

export interface EditorHistory<T> {
  past: T[];
  present: T;
  future: T[];
  cap: number;
}

export const EDITOR_HISTORY_CAP = 50;

export function createHistory<T>(initial: T, cap: number = EDITOR_HISTORY_CAP): EditorHistory<T> {
  return { past: [], present: initial, future: [], cap: Math.max(1, cap) };
}

/** Push a new present. No-op when the value is reference-identical. */
export function pushHistory<T>(h: EditorHistory<T>, next: T): EditorHistory<T> {
  if (next === h.present) return h;
  const past = [...h.past, h.present];
  while (past.length > h.cap) past.shift();
  return { past, present: next, future: [], cap: h.cap };
}

/**
 * Replace the present without adding a history entry (used to coalesce
 * rapid keystroke edits into a single undo step).
 */
export function replacePresent<T>(h: EditorHistory<T>, next: T): EditorHistory<T> {
  if (next === h.present) return h;
  return { ...h, present: next };
}

export function undoHistory<T>(h: EditorHistory<T>): EditorHistory<T> {
  if (h.past.length === 0) return h;
  const previous = h.past[h.past.length - 1];
  return {
    past: h.past.slice(0, -1),
    present: previous,
    future: [h.present, ...h.future],
    cap: h.cap,
  };
}

export function redoHistory<T>(h: EditorHistory<T>): EditorHistory<T> {
  if (h.future.length === 0) return h;
  const [next, ...rest] = h.future;
  const past = [...h.past, h.present];
  while (past.length > h.cap) past.shift();
  return { past, present: next, future: rest, cap: h.cap };
}

export function canUndo<T>(h: EditorHistory<T>): boolean {
  return h.past.length > 0;
}

export function canRedo<T>(h: EditorHistory<T>): boolean {
  return h.future.length > 0;
}
