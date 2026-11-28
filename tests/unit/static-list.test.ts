import { describe, expect, it } from 'vitest';
import type { CvatObjectStateLike } from '../../src/integration/cvat/runtime/pre-render-enhancer';
import {
  planAlign,
  planCreate,
  planRemove,
  planUpsert,
} from '../../src/integration/cvat/runtime/static-list';
import {
  applyTransform,
  type SceneTransform,
} from '../../src/integration/cvat/runtime/static-anchor';

const track = (id: number, points: number[], extra: Partial<CvatObjectStateLike> = {}) =>
  ({
    clientID: id,
    objectType: 'track',
    shapeType: 'cuboid',
    points: [...points, 0, 0, 0],
    label: { name: 'car' },
    ...extra,
  }) as CvatObjectStateLike;

/** Moves a list-frame box into frame "f" by a known scene transform. */
const at = (t: SceneTransform, box: number[]) => applyTransform(t, box)!.slice(0, 9);
const ROT90: SceneTransform = { theta: Math.PI / 2, tx: 3, ty: -1, tz: 0.2 };
const A = [10, 0, 0, 0, 0, 0, 4, 2, 1.5];
const P = [20, 5, 1, 0.02, 0.01, 0.3, 3, 1, 1];
const Y = [-6, 12, 0.5, 0, 0, 2.0, 2, 1, 1.2];

describe('planCreate / planRemove', () => {
  it('creates entries from tracks only', () => {
    const { entries, skippedNotTrack } = planCreate(
      [track(1, A), track(2, P, { objectType: 'shape' }), track(3, P, { outside: true })],
      7,
      100
    );
    expect(entries).toEqual([
      { clientID: 1, label: 'car', clearFrame: 7, box: A, via: null, hops: 0, savedAt: 100 },
    ]);
    expect(skippedNotTrack).toBe(2);
  });

  it('removes only the given ids', () => {
    const { entries } = planCreate([track(1, A), track(2, P)], 0, 0);
    const out = planRemove(entries, [2, 99]);
    expect(out.removed).toBe(1);
    expect(out.list.map((e) => e.clientID)).toEqual([1]);
  });
});

describe('planUpsert', () => {
  it('adds through an anchor in list coordinates and updates existing entries', () => {
    const { entries } = planCreate([track(1, A), track(2, P)], 2, 0);
    // at frame 5 the scene moved by ROT90; Y is new, P re-labelled at its true pose
    const result = planUpsert(
      entries,
      track(1, at(ROT90, A)),
      [track(3, at(ROT90, Y)), track(2, at(ROT90, P))],
      5,
      50
    );
    if ('error' in result) throw new Error(result.error);
    expect(result.added).toBe(1);
    expect(result.updated).toBe(1);
    const y = result.list.find((e) => e.clientID === 3)!;
    y.box.forEach((v, i) => expect(v).toBeCloseTo(Y[i]!));
    expect(y).toMatchObject({ clearFrame: 5, via: 1, hops: 1, savedAt: 50 });
    expect(result.list.find((e) => e.clientID === 2)!.clearFrame).toBe(5);
  });

  it('refuses an anchor that is not in the list or changed size', () => {
    const { entries } = planCreate([track(1, A)], 2, 0);
    expect(planUpsert(entries, track(9, A), [], 5, 0)).toEqual({ error: 'anchor-not-in-list' });
    const big = [...A];
    big[6] = 4.8;
    expect(planUpsert(entries, track(1, big), [], 5, 0)).toEqual({ error: 'anchor-size' });
  });
});

describe('planAlign', () => {
  it('moves every other entry by the anchor transform and keeps rz continuous', () => {
    const { entries } = planCreate([track(1, A), track(2, P)], 2, 0);
    const pNow = at(ROT90, P);
    const near = [...pNow];
    near[5] = pNow[5]! - 2 * Math.PI; // CVAT stored the same heading as a negative angle
    const states = new Map([[2, track(2, near)]]);
    const result = planAlign(entries, track(1, at(ROT90, A)), states, []);
    if ('error' in result) throw new Error(result.error);
    expect(result.theta).toBeCloseTo(Math.PI / 2);
    const written = result.writes[0]!.points!;
    written.slice(0, 5).forEach((v, i) => expect(v).toBeCloseTo(pNow[i]!));
    expect(written[5]).toBeCloseTo(near[5]!);
    expect(written.slice(9)).toEqual([0, 0, 0]);
    expect(result.missing).toBe(0);
  });

  it('round-trips a list built over three frames', () => {
    const SHIFT: SceneTransform = { theta: -0.4, tx: -2, ty: 6, tz: -0.1 };
    const { entries } = planCreate([track(1, A), track(2, P)], 2, 0);
    const up = planUpsert(entries, track(1, at(ROT90, A)), [track(3, at(ROT90, Y))], 5, 0);
    if ('error' in up) throw new Error(up.error);
    // frame 8: only P is clearly visible and used as the anchor
    const yNow = at(SHIFT, Y);
    const result = planAlign(
      up.list,
      track(2, at(SHIFT, P)),
      new Map([
        [1, track(1, at(SHIFT, A))],
        [3, track(3, [0, 0, 0, 0, 0, 0, 2, 1, 1.2])],
      ]),
      []
    );
    if ('error' in result) throw new Error(result.error);
    const y = result.writes.find((w) => w.state.clientID === 3)!.points!;
    yNow.forEach((v, i) => expect(y[i]).toBeCloseTo(v));
  });

  it('refuses a flipped anchor only when every neighbour disagrees', () => {
    const { entries } = planCreate([track(1, A), track(2, P)], 2, 0);
    const anchor = track(1, at(ROT90, A));
    const states = new Map([[2, track(2, at(ROT90, P))]]);
    const flipped = at({ ...ROT90, theta: ROT90.theta + Math.PI }, A);
    const ok = at({ ...ROT90, theta: ROT90.theta + 0.02 }, A);
    expect(planAlign(entries, anchor, states, [flipped])).toEqual({ error: 'anchor-flip' });
    expect(planAlign(entries, anchor, states, [flipped, flipped])).toEqual({
      error: 'anchor-flip',
    });
    expect('writes' in planAlign(entries, anchor, states, [flipped, ok])).toBe(true);
  });

  it('counts entries missing or outside on this frame and flags near-square anchors', () => {
    const square = [10, 0, 0, 0, 0, 0, 2, 1.9, 1.5];
    const { entries } = planCreate([track(1, square), track(2, P), track(3, Y)], 2, 0);
    const result = planAlign(
      entries,
      track(1, square),
      new Map([[3, track(3, Y, { outside: true })]]),
      []
    );
    if ('error' in result) throw new Error(result.error);
    expect(result.writes).toHaveLength(0);
    expect(result.missing).toBe(2);
    expect(result.nearSquare).toBe(true);
  });
});
