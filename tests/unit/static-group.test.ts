import { describe, expect, it } from 'vitest';
import type { CvatObjectStateLike } from '../../src/integration/cvat/runtime/pre-render-enhancer';
import {
  planGroupAdd,
  planGroupAlign,
  planGroupCreate,
  planGroupRemove,
  remapMembers,
} from '../../src/integration/cvat/runtime/static-group';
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

const at = (t: SceneTransform, box: number[]) => applyTransform(t, box)!.slice(0, 9);
const ROT90: SceneTransform = { theta: Math.PI / 2, tx: 3, ty: -1, tz: 0.2 };
const A = [10, 0, 0, 0, 0, 0, 4, 2, 1.5];
const P = [20, 5, 1, 0.02, 0.01, 0.3, 3, 1, 1];
const Y = [-6, 12, 0.5, 0, 0, 2.0, 2, 1, 1.2];
const flippedAt = (box: number[]) => at({ ...ROT90, theta: ROT90.theta + Math.PI }, box);

describe('create / remove', () => {
  it('creates members from inside cuboid tracks only', () => {
    const { members, skipped } = planGroupCreate(
      [
        track(1, A, { serverID: 501 }),
        track(2, P, { objectType: 'shape' }),
        track(3, P, { outside: true }),
      ],
      7
    );
    expect(members).toEqual([{ clientID: 1, serverID: 501, label: 'car', refFrame: 7, box: A }]);
    expect(skipped).toBe(2);
  });

  it('removes only the given ids', () => {
    const { members } = planGroupCreate([track(1, A), track(2, P)], 0);
    const out = planGroupRemove(members, [2, 99]);
    expect(out.removed).toBe(1);
    expect(out.members.map((m) => m.clientID)).toEqual([1]);
  });
});

describe('add', () => {
  it('adds through an anchor in group coordinates and updates existing members', () => {
    const { members } = planGroupCreate([track(1, A), track(2, P)], 2);
    const result = planGroupAdd(
      members,
      track(1, at(ROT90, A)),
      [track(3, at(ROT90, Y)), track(2, at(ROT90, P))],
      5,
      [],
      false
    );
    if ('error' in result) throw new Error(result.error);
    expect([result.added, result.updated]).toEqual([1, 1]);
    const y = result.members.find((m) => m.clientID === 3)!;
    y.box.forEach((v, i) => expect(v).toBeCloseTo(Y[i]!));
    expect(y.refFrame).toBe(5);
    expect(result.theta).toBeCloseTo(Math.PI / 2);
  });

  it('refuses unknown, resized, relabelled or flipped anchors', () => {
    const { members } = planGroupCreate([track(1, A)], 2);
    expect(planGroupAdd(members, track(9, A), [], 5, [], false)).toEqual({
      error: 'anchor-not-in-group',
    });
    const big = [...A];
    big[6] = 4.8;
    expect(planGroupAdd(members, track(1, big), [], 5, [], false)).toEqual({
      error: 'anchor-size',
    });
    expect(
      planGroupAdd(members, track(1, A, { label: { name: 'truck' } }), [], 5, [], false)
    ).toEqual({ error: 'anchor-mismatch' });
    const anchor = track(1, at(ROT90, A));
    const y = [track(3, at(ROT90, Y))];
    expect(planGroupAdd(members, anchor, y, 5, [flippedAt(A)], false)).toEqual({
      error: 'anchor-flip',
    });
    expect('members' in planGroupAdd(members, anchor, y, 5, [flippedAt(A)], true)).toBe(true);
  });
});

describe('align', () => {
  it('moves every other member and keeps rz continuous', () => {
    const { members } = planGroupCreate([track(1, A), track(2, P)], 2);
    const pNow = at(ROT90, P);
    const near = [...pNow];
    near[5] = pNow[5]! - 2 * Math.PI;
    const result = planGroupAlign(
      members,
      track(1, at(ROT90, A)),
      null,
      [track(2, near)],
      [],
      false
    );
    if ('error' in result) throw new Error(result.error);
    expect(result.anchorWrite).toBeNull();
    const written = result.writes[0]!.points!;
    written.slice(0, 5).forEach((v, i) => expect(v).toBeCloseTo(pNow[i]!));
    expect(written[5]).toBeCloseTo(near[5]!);
    expect(written.slice(9)).toEqual([0, 0, 0]);
  });

  it('round-trips a group built over three frames', () => {
    const SHIFT: SceneTransform = { theta: -0.4, tx: -2, ty: 6, tz: -0.1 };
    const { members } = planGroupCreate([track(1, A), track(2, P)], 2);
    const add = planGroupAdd(
      members,
      track(1, at(ROT90, A)),
      [track(3, at(ROT90, Y))],
      5,
      [],
      false
    );
    if ('error' in add) throw new Error(add.error);
    const result = planGroupAlign(
      add.members,
      track(2, at(SHIFT, P)),
      null,
      [track(1, at(SHIFT, A)), track(3, [0, 0, 0, 0, 0, 0, 2, 1, 1.2])],
      [],
      false
    );
    if ('error' in result) throw new Error(result.error);
    const y = result.writes.find((w) => w.state.clientID === 3)!.points!;
    at(SHIFT, Y).forEach((v, i) => expect(y[i]).toBeCloseTo(v));
  });

  it('uses new anchor points when given and writes the anchor too', () => {
    const { members } = planGroupCreate([track(1, A), track(2, P)], 2);
    const anchorState = track(1, A); // CVAT still has the old box
    const result = planGroupAlign(members, anchorState, at(ROT90, A), [track(2, P)], [], false);
    if ('error' in result) throw new Error(result.error);
    expect(result.anchorWrite!.state).toBe(anchorState);
    at(ROT90, A).forEach((v, i) => expect(result.anchorWrite!.points![i]).toBeCloseTo(v));
    at(ROT90, P).forEach((v, i) => expect(result.writes[0]!.points![i]).toBeCloseTo(v));
  });

  it('refuses a flipped anchor only when every neighbour disagrees, unless allowed', () => {
    const { members } = planGroupCreate([track(1, A), track(2, P)], 2);
    const anchor = track(1, at(ROT90, A));
    const states = [track(2, at(ROT90, P))];
    const ok = at({ ...ROT90, theta: ROT90.theta + 0.02 }, A);
    expect(planGroupAlign(members, anchor, null, states, [flippedAt(A)], false)).toEqual({
      error: 'anchor-flip',
    });
    expect(
      'writes' in planGroupAlign(members, anchor, null, states, [flippedAt(A), ok], false)
    ).toBe(true);
    expect('writes' in planGroupAlign(members, anchor, null, states, [flippedAt(A)], true)).toBe(
      true
    );
  });

  it('never writes onto another identity or label and counts missing members', () => {
    const { members } = planGroupCreate(
      [track(1, A, { serverID: 10 }), track(2, P, { serverID: 20 }), track(3, Y, { serverID: 30 })],
      2
    );
    const result = planGroupAlign(
      members,
      track(5, at(ROT90, A), { serverID: 10 }),
      null,
      [
        track(2, at(ROT90, P), { serverID: 99 }),
        track(9, at(ROT90, Y), { serverID: 30, label: { name: 'truck' } }),
      ],
      [],
      false
    );
    if ('error' in result) throw new Error(result.error);
    expect(result.writes).toHaveLength(0);
    expect(result.mismatched).toBe(1);
    expect(result.missing).toBe(1);
  });
});

describe('remapMembers', () => {
  it('rebinds clientIDs by serverID and fills serverIDs saved since', () => {
    const { members } = planGroupCreate([track(1, A, { serverID: 501 }), track(2, P)], 2);
    const after = [track(7, A, { serverID: 501 }), track(2, P, { serverID: 777 })];
    const { members: next, changed } = remapMembers(members, after);
    expect(changed).toBe(true);
    expect(next.map((m) => [m.clientID, m.serverID])).toEqual([
      [7, 501],
      [2, 777],
    ]);
    expect(remapMembers(next, after).changed).toBe(false);
  });
});
