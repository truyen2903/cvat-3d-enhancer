import { describe, expect, it, vi } from 'vitest';
import type { CvatObjectStateLike } from '../../src/integration/cvat/runtime/pre-render-enhancer';
import {
  FollowWatcher,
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
