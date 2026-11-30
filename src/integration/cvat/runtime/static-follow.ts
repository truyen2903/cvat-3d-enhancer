/**
 * Follow mode (cách A): notices that the user just edited exactly one static-group member on the
 * current frame, so Meow can move the rest of the group after it.
 *
 * Undo / redo detection: page-bridge wraps the job's `actions.undo/redo` (`trackUndoRedo`) and
 * passes a counter; a box change with an unchanged counter is a user edit. cvat-core caps its
 * history at 32 entries, so history lengths alone stop growing; they are only the fallback when
 * the wrapper cannot be installed (redo empty now, and either one new undo entry with an empty or
 * ≥ 2-long redo stack before, or an unchanged length at the cap). Changes while Meow itself writes
 * (`busy`), while disabled or across frame / job changes only refresh the baseline.
 */
import type { CvatObjectStateLike } from './pre-render-enhancer';

/** cvat-core `annotations-history.ts` MAX_HISTORY_LENGTH. */
export const CVAT_HISTORY_CAP = 32;
/** Any L/W/H change above this (m) is a resize, never a move. */
const SIZE_EPSILON = 1e-3;

const UNDO_REDO_HOOK = Symbol.for('meowUndoRedoHook');

interface JobActionsLike {
  undo?: (...args: unknown[]) => unknown;
  redo?: (...args: unknown[]) => unknown;
  [UNDO_REDO_HOOK]?: { onCall: () => void };
}

/**
 * Wraps `job.actions.undo/redo` once (like the `annotations.put` wrapper for filters) so every
 * undo / redo — keyboard, toolbar or API — calls `onCall` before cvat-ui re-fetches. A second call
 * only swaps the callback. Returns false when the actions cannot be wrapped.
 */
export function trackUndoRedo(
  job: { actions?: unknown } | null | undefined,
  onCall: () => void
): boolean {
  const actions = job?.actions as JobActionsLike | undefined;
  if (!actions || typeof actions !== 'object') return false;
  const existing = actions[UNDO_REDO_HOOK];
  if (existing) {
    existing.onCall = onCall;
    return true;
  }
  const hook = { onCall };
  const wrap = (name: 'undo' | 'redo'): boolean => {
    const original = actions[name];
    if (typeof original !== 'function') return false;
    const wrapped = (...args: unknown[]): unknown => {
      try {
        hook.onCall();
      } catch {
        // never break CVAT's own undo / redo
      }
      return original.apply(actions, args);
    };
    try {
      return Reflect.set(actions, name, wrapped);
    } catch {
      return false;
    }
  };
  if (!wrap('undo') || !wrap('redo')) return false;
  try {
    Reflect.set(actions, UNDO_REDO_HOOK, hook);
  } catch {
    return false;
  }
  return true;
}

export interface FollowSnapshot {
  readonly frame: number | null;
  readonly jobId: string | null;
  /** Redux `annotation.annotations.states` of the current frame. */
  readonly states: readonly CvatObjectStateLike[];
  /** Lengths of Redux `annotation.annotations.history.undo` / `.redo`. */
  readonly undo: number;
  readonly redo: number;
  /** Undo / redo calls counted by `trackUndoRedo`; null / absent when not tracked. */
  readonly undoRedoSerial?: number | null;
  /** clientIDs of the static group (this page load). */
  readonly members: ReadonlySet<number>;
  readonly enabled: boolean;
  readonly busy: boolean;
}

export type FollowEvent =
  { kind: 'follow'; anchor: number } | { kind: 'resized'; id: number } | null;

const EPSILON = 1e-6;

function sameSize(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 6; i < 9; i += 1) if (Math.abs(a[i]! - b[i]!) > SIZE_EPSILON) return false;
  return true;
}

function sameBox(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < 9; i += 1) if (Math.abs(a[i]! - b[i]!) > EPSILON) return false;
  return true;
}

export class FollowWatcher {
  private frame: number | null = null;
  private jobId: string | null = null;
  private undo = 0;
  private redo = 0;
  private undoRedoSerial: number | null = null;
  private boxes = new Map<number, number[]>();

  public reset(): void {
    this.frame = null;
    this.jobId = null;
    this.undo = 0;
    this.redo = 0;
    this.undoRedoSerial = null;
    this.boxes = new Map();
  }

  public observe(s: FollowSnapshot): FollowEvent {
    const sameContext = s.frame === this.frame && s.jobId === this.jobId;
    const serial = typeof s.undoRedoSerial === 'number' ? s.undoRedoSerial : null;
    const isNewAction =
      sameContext &&
      (serial !== null
        ? serial === this.undoRedoSerial
        : s.redo === 0 &&
          ((s.undo === this.undo + 1 && (this.redo === 0 || this.redo >= 2)) ||
            (s.undo === this.undo && s.undo >= CVAT_HISTORY_CAP && this.redo === 0)));
    const watch = s.enabled && !s.busy && s.members.size > 0;
    this.frame = s.frame;
    this.jobId = s.jobId;
    this.undo = s.undo;
    this.redo = s.redo;
    this.undoRedoSerial = serial;
    if (s.members.size === 0) {
      this.boxes = new Map();
      return null;
    }

    const next = new Map<number, number[]>();
    const changed: number[] = [];
    for (const state of s.states) {
      const id = state.clientID;
      const points = state.points;
      if (typeof id !== 'number' || !s.members.has(id) || !Array.isArray(points)) continue;
      if (points.length < 9) continue;
      const box = points.slice(0, 9);
      next.set(id, box);
      const before = this.boxes.get(id);
      if (before && !sameBox(before, box)) changed.push(id);
    }
    const previous = this.boxes;
    this.boxes = next;

    if (!watch || !isNewAction || changed.length !== 1) return null;
    const id = changed[0]!;
    return sameSize(previous.get(id)!, next.get(id)!)
      ? { kind: 'follow', anchor: id }
      : { kind: 'resized', id };
  }
}
