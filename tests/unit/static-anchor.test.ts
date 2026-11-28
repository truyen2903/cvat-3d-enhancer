import { describe, expect, it } from 'vitest';
import {
  anchorErrorAt1Deg,
  anchorTransform,
  applyTransform,
  boxHeading,
  checkAnchorSize,
  isNearSquare,
  wrapPi,
} from '../../src/integration/cvat/runtime/static-anchor';
import {
  axisAngleMatrix,
  eulerXYZToMatrix,
  multiplyMat3,
} from '../../src/integration/cvat/runtime/ortho-cuboid-editor';

const DEG = Math.PI / 180;
const B_FLAT = [10, 0, 0, 0, 0, 0, 4, 2, 1.5];
const B_TILT = [10, 3, 1, 0.05, 0.03, 0.7, 4, 2, 1.5];

describe('scene transforms', () => {
  it('identity for an unmoved anchor', () => {
    const t = anchorTransform(B_FLAT, B_FLAT)!;
    for (const v of [t.theta, t.tx, t.ty, t.tz]) expect(v).toBeCloseTo(0);
  });

  it('round-trips the anchor itself, flat and tilted', () => {
    for (const from of [B_FLAT, B_TILT]) {
      const R = multiplyMat3(
        axisAngleMatrix([0, 0, 1], 1.1),
        eulerXYZToMatrix(from[3]!, from[4]!, from[5]!)
      );
      const moved = applyTransform({ theta: 1.1, tx: 1, ty: 2, tz: 0.4 }, from)!;
      const t = anchorTransform(from, moved)!;
      expect(t.theta).toBeCloseTo(1.1);
      const back = applyTransform(t, from)!;
      back.slice(0, 9).forEach((v, i) => expect(v).toBeCloseTo(moved[i]!));
      const M = eulerXYZToMatrix(moved[3]!, moved[4]!, moved[5]!);
      M.forEach((v, i) => expect(v).toBeCloseTo(R[i]!, 9));
    }
  });

  it('flat 90° rotates offset, heading and shifts z', () => {
    const t = anchorTransform(B_FLAT, [0, 0, 0.5, 0, 0, Math.PI / 2, 4, 2, 1.5])!;
    const out = applyTransform(t, [20, 0, 1, 0, 0, 0.3, 3, 1, 1])!;
    [0, 10, 1.5, 0, 0, 0.3 + Math.PI / 2, 3, 1, 1].forEach((v, i) => expect(out[i]).toBeCloseTo(v));
  });

  it('tilt follows the scene rotation (R′ = Rz(θ)·R)', () => {
    const box = [5, 5, 0, 3 * DEG, 2 * DEG, 0.3, 3, 1, 1];
    const t = { theta: Math.PI / 2, tx: 0, ty: 0, tz: 0 };
    const out = applyTransform(t, box)!;
    const expected = multiplyMat3(
      axisAngleMatrix([0, 0, 1], Math.PI / 2),
      eulerXYZToMatrix(box[3]!, box[4]!, box[5]!)
    );
    const got = eulerXYZToMatrix(out[3]!, out[4]!, out[5]!);
    got.forEach((v, i) => expect(Math.abs(v - expected[i]!)).toBeLessThan(1e-9));
    expect(out[0]).toBeCloseTo(-5);
    expect(out[1]).toBeCloseTo(5);
  });

  it('takes the short way across the seam', () => {
    const t = anchorTransform([0, 0, 0, 0, 0, 6.2, 4, 2, 1], [0, 0, 0, 0, 0, 0.1, 4, 2, 1])!;
    expect(t.theta).toBeCloseTo(0.1 - 6.2 + 2 * Math.PI);
  });

  it('keeps rz continuous with the near box', () => {
    const t = { theta: -0.1, tx: 0, ty: 0, tz: 0 };
    const out = applyTransform(t, [0, 0, 0, 0, 0, 0, 1, 1, 1], [0, 0, 0, 0, 0, -0.1, 9, 9, 9, 7])!;
    expect(out[5]).toBeCloseTo(-0.1);
    expect(out.slice(6)).toEqual([1, 1, 1, 7]);
    const far = applyTransform(t, [0, 0, 0, 0, 0, 0, 1, 1, 1])!;
    expect(far[5]).toBeCloseTo(2 * Math.PI - 0.1);
  });

  it('rejects invalid boxes', () => {
    expect(anchorTransform(B_FLAT.slice(0, 8), B_FLAT)).toBeNull();
    expect(anchorTransform(B_FLAT, [NaN, ...B_FLAT.slice(1)])).toBeNull();
    expect(
      applyTransform({ theta: 0, tx: 0, ty: 0, tz: 0 }, [0, 0, 0, 0, 0, 0, 1, 0, 1])
    ).toBeNull();
  });
});

describe('anchor checks', () => {
  it('size tolerance and near-square boxes', () => {
    const size = (k: number) => [0, 0, 0, 0, 0, 0, 4 * k, 2, 1.5];
    expect(checkAnchorSize(size(1), size(1.09))).toBe(true);
    expect(checkAnchorSize(size(1), size(1.11))).toBe(false);
    expect(isNearSquare([0, 0, 0, 0, 0, 0, 2, 1.9, 1])).toBe(true);
    expect(isNearSquare([0, 0, 0, 0, 0, 0, 4, 2, 1])).toBe(false);
  });

  it('heading uses the projected front axis and wrapPi stays in [−π, π)', () => {
    expect(boxHeading([0, 0, 0, 0, 0, 1.2, 1, 1, 1])).toBeCloseTo(1.2);
    expect(wrapPi(Math.PI)).toBeCloseTo(-Math.PI);
    expect(wrapPi(-Math.PI)).toBeCloseTo(-Math.PI);
    expect(wrapPi(3 * Math.PI + 0.1)).toBeCloseTo(-Math.PI + 0.1);
  });

  it('estimates the lever-arm error for a 1° yaw error', () => {
    expect(
      anchorErrorAt1Deg([0, 0, 0, 0, 0, 0, 1, 1, 1], [30, 0, 0, 0, 0, 0, 1, 1, 1])
    ).toBeCloseTo(0.5236, 3);
  });
});
