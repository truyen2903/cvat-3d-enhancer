/**
 * Follow mode (cách A): notices that the user just edited exactly one static-group member on the
 * current frame, so Meow can move the rest of the group after it.
 *
 * A change only counts as a new user action when CVAT's undo stack grew while the redo stack was
 * and stays empty (a new action clears redo). Ctrl+Z shrinks undo, redo shrinks redo, and the
 * ambiguous "last redo" case is ignored on purpose, so undoing a follow never re-triggers it.
 * Changes while Meow itself writes (`busy`), while disabled or across frame / job changes only
 * refresh the baseline.
 */
import type { CvatObjectStateLike } from './pre-render-enhancer';
import { checkAnchorSize } from './static-anchor';

export interface FollowSnapshot {
  readonly frame: number | null;
  readonly jobId: string | null;
  /** Redux `annotation.annotations.states` of the current frame. */
  readonly states: readonly CvatObjectStateLike[];
  /** Lengths of Redux `annotation.annotations.history.undo` / `.redo`. */
  readonly undo: number;
  readonly redo: number;
  /** clientIDs of the static group (this page load). */
  readonly members: ReadonlySet<number>;
  readonly enabled: boolean;
  readonly busy: boolean;
}

export type FollowEvent =
  { kind: 'follow'; anchor: number } | { kind: 'resized'; id: number } | null;

const EPSILON = 1e-6;

function sameBox(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < 9; i += 1) if (Math.abs(a[i]! - b[i]!) > EPSILON) return false;
  return true;
}

export class FollowWatcher {
  private frame: number | null = null;
  private jobId: string | null = null;
  private undo = 0;
  private redo = 0;
  private boxes = new Map<number, number[]>();

  public reset(): void {
    this.frame = null;
    this.jobId = null;
    this.undo = 0;
    this.redo = 0;
    this.boxes = new Map();
  }

  public observe(s: FollowSnapshot): FollowEvent {
    const sameContext = s.frame === this.frame && s.jobId === this.jobId;
    const isNewAction = sameContext && s.undo > this.undo && s.redo === 0 && this.redo === 0;
    const watch = s.enabled && !s.busy && s.members.size > 0;
    this.frame = s.frame;
    this.jobId = s.jobId;
    this.undo = s.undo;
    this.redo = s.redo;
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
    return checkAnchorSize(previous.get(id)!, next.get(id)!)
      ? { kind: 'follow', anchor: id }
      : { kind: 'resized', id };
  }
}
