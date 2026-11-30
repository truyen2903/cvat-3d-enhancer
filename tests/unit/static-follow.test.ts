import { describe, expect, it, vi } from 'vitest';
import type { CvatObjectStateLike } from '../../src/integration/cvat/runtime/pre-render-enhancer';
import {
  FollowWatcher,
  trackUndoRedo,
  type FollowSnapshot,
} from '../../src/integration/cvat/runtime/static-follow';

const box = (x: number, l = 4) => [x, 0, 0, 0, 0, 0, l, 2, 1.5];
const st = (id: number, points: number[]) => ({ clientID: id, points }) as CvatObjectStateLike;

function snap(over: Partial<FollowSnapshot> = {}): FollowSnapshot {
  return {
    frame: 5,
    jobId: '7',
    states: [st(1, box(0)), st(2, box(10)), st(3, box(20))],
    undo: 3,
    redo: 0,
    members: new Set([1, 2]),
    enabled: true,
    busy: false,
    ...over,
  };
}

describe('FollowWatcher', () => {
  it('fires for one member moved by a new user action', () => {
    const w = new FollowWatcher();
    expect(w.observe(snap())).toBeNull(); // baseline
    expect(
      w.observe(snap({ undo: 4, states: [st(1, box(0.5)), st(2, box(10)), st(3, box(20))] }))
    ).toEqual({
      kind: 'follow',
      anchor: 1,
    });
  });

  it('ignores undo, redo and the ambiguous redo-to-empty case', () => {
    const w = new FollowWatcher();
    w.observe(snap({ undo: 4 }));
    const moved = [st(1, box(0.5)), st(2, box(10))];
    expect(w.observe(snap({ undo: 3, redo: 1, states: moved }))).toBeNull(); // Ctrl+Z
    expect(
      w.observe(snap({ undo: 4, redo: 0, states: [st(1, box(0)), st(2, box(10))] }))
    ).toBeNull(); // redo to empty
    w.observe(snap({ undo: 4, redo: 2 }));
    expect(w.observe(snap({ undo: 5, redo: 1, states: moved }))).toBeNull(); // redo
  });

  it('ignores several members changed at once and non-members', () => {
    const w = new FollowWatcher();
    w.observe(snap());
    expect(
      w.observe(snap({ undo: 4, states: [st(1, box(1)), st(2, box(11)), st(3, box(20))] }))
    ).toBeNull();
    expect(
      w.observe(snap({ undo: 5, states: [st(1, box(1)), st(2, box(11)), st(3, box(25))] }))
    ).toBeNull();
  });

  it('reports a resize instead of following', () => {
    const w = new FollowWatcher();
    w.observe(snap());
    expect(w.observe(snap({ undo: 4, states: [st(1, box(0, 5)), st(2, box(10))] }))).toEqual({
      kind: 'resized',
      id: 1,
    });
  });

  it('re-baselines on frame or job change, while busy and while disabled', () => {
    const w = new FollowWatcher();
    w.observe(snap());
    const moved = [st(1, box(0.5)), st(2, box(10))];
    expect(w.observe(snap({ frame: 6, undo: 4, states: moved }))).toBeNull();
    expect(
      w.observe(snap({ frame: 6, undo: 5, states: [st(1, box(0.9)), st(2, box(10))] }))
    ).toEqual({
      kind: 'follow',
      anchor: 1,
    });
    expect(w.observe(snap({ frame: 6, jobId: '8', undo: 6, states: moved }))).toBeNull();
    expect(
      w.observe(
        snap({ frame: 6, jobId: '8', busy: true, undo: 7, states: [st(1, box(2)), st(2, box(10))] })
      )
    ).toBeNull();
    expect(
      w.observe(
        snap({
          frame: 6,
          jobId: '8',
          enabled: false,
          undo: 8,
          states: [st(1, box(3)), st(2, box(10))],
        })
      )
    ).toBeNull();
    // the busy / disabled changes became the baseline, so nothing fires for them later
    expect(
      w.observe(snap({ frame: 6, jobId: '8', undo: 8, states: [st(1, box(3)), st(2, box(10))] }))
    ).toBeNull();
  });

  it('does not scan states when there is no group', () => {
    const w = new FollowWatcher();
    const states = [st(1, box(0))];
    const spy = vi.spyOn(states, 'find');
    const forEach = vi.spyOn(states, 'forEach');
    expect(w.observe(snap({ members: new Set(), states }))).toBeNull();
    expect(w.observe(snap({ members: new Set(), undo: 9, states }))).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(forEach).not.toHaveBeenCalled();
  });
});

describe('FollowWatcher with tracked undo / redo', () => {
  const tracked = (over: Partial<FollowSnapshot> = {}) => snap({ undoRedoSerial: 0, ...over });

  it('keeps following at the 32-entry history cap', () => {
    const w = new FollowWatcher();
    w.observe(tracked({ undo: 32 }));
    expect(w.observe(tracked({ undo: 32, states: [st(1, box(0.5)), st(2, box(10))] }))).toEqual({
      kind: 'follow',
      anchor: 1,
    });
  });

  it('never follows a change made by undo or redo', () => {
    const w = new FollowWatcher();
    w.observe(tracked({ undo: 32 }));
    const moved = [st(1, box(0.5)), st(2, box(10))];
    expect(w.observe(tracked({ undo: 31, redo: 1, undoRedoSerial: 1, states: moved }))).toBeNull();
    expect(
      w.observe(
        tracked({ undo: 32, redo: 0, undoRedoSerial: 2, states: [st(1, box(0)), st(2, box(10))] })
      )
    ).toBeNull();
  });

  it('follows the first drag after two Ctrl+Z', () => {
    const w = new FollowWatcher();
    w.observe(tracked({ undo: 30, redo: 2, undoRedoSerial: 2 }));
    expect(
      w.observe(
        tracked({ undo: 31, redo: 0, undoRedoSerial: 2, states: [st(1, box(0.5)), st(2, box(10))] })
      )
    ).toEqual({ kind: 'follow', anchor: 1 });
  });

  it('treats any size change as a resize, even within 10 %', () => {
    const w = new FollowWatcher();
    w.observe(tracked());
    expect(
      w.observe(tracked({ undo: 4, states: [st(1, box(0.1, 4.05)), st(2, box(10))] }))
    ).toEqual({ kind: 'resized', id: 1 });
  });
});

describe('FollowWatcher without undo / redo tracking (history fallback)', () => {
  it('follows redo n → 0 with n ≥ 2 and a new entry at the cap, not redo 1 → 0', () => {
    const w = new FollowWatcher();
    const moved = (x: number) => [st(1, box(x)), st(2, box(10))];
    w.observe(snap({ undo: 30, redo: 2 }));
    expect(w.observe(snap({ undo: 31, redo: 0, states: moved(0.5) }))).toEqual({
      kind: 'follow',
      anchor: 1,
    });
    w.observe(snap({ undo: 32, redo: 0, states: moved(0.5) }));
    expect(w.observe(snap({ undo: 32, redo: 0, states: moved(0.9) }))).toEqual({
      kind: 'follow',
      anchor: 1,
    });
    w.observe(snap({ undo: 31, redo: 1, states: moved(0.5) }));
    expect(w.observe(snap({ undo: 32, redo: 0, states: moved(0.9) }))).toBeNull();
  });
});

describe('trackUndoRedo', () => {
  it('wraps the job actions once and counts every undo / redo call', async () => {
    const undo = vi.fn(async () => 'u');
    const redo = vi.fn(async () => 'r');
    const job = { actions: { undo, redo } };
    const calls: string[] = [];
    expect(trackUndoRedo(job, () => calls.push('x'))).toBe(true);
    // already wrapped: no double wrapping, the latest callback wins
    expect(trackUndoRedo(job, () => calls.push('y'))).toBe(true);
    await expect(job.actions.undo()).resolves.toBe('u');
    await job.actions.redo();
    expect(calls).toEqual(['y', 'y']);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(trackUndoRedo(null, () => undefined)).toBe(false);
    expect(trackUndoRedo({ actions: Object.freeze({ undo, redo }) }, () => undefined)).toBe(false);
  });
});
