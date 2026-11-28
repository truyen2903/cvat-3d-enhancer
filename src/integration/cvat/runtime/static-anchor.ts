/**
 * Scene transforms for ego-frame LiDAR jobs. Static objects all move by the same rigid motion
 * between frames; Meow estimates it from one anchor box as a rotation θ about the world z axis
 * plus a translation (yaw-only: vehicle pitch / roll between frames is not compensated).
 *
 * Applying T = (θ, t) to a cuboid `[x, y, z, rx, ry, rz, L, W, H, …]`:
 *   c′ = Rz(θ)·c + t
 *   R′ = Rz(θ)·R(rx, ry, rz)   (Euler XYZ as THREE / CVAT), back to Euler with matrixToEulerXYZ
 * so tilted boxes keep their tilt relative to the scene. θ comes from the anchor's front axis
 * projected on the xy plane, which equals the world-z rotation even for a tilted anchor.
 */
import { wrapYaw } from './track-editing';
import {
  axisAngleMatrix,
  eulerXYZToMatrix,
  matrixToEulerXYZ,
  multiplyMat3,
} from './ortho-cuboid-editor';

/** Relative change of any anchor dimension above which the anchor is refused. */
export const ANCHOR_SIZE_TOLERANCE = 0.1;
/** |L − W| / max(L, W) below which a 90° heading convention change cannot be detected. */
export const NEAR_SQUARE_RATIO = 0.1;

const ONE_DEGREE = Math.PI / 180;
const Z_AXIS: [number, number, number] = [0, 0, 1];

export interface SceneTransform {
  readonly theta: number;
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
}

/** Angle in [−π, π). */
export function wrapPi(radians: number): number {
  return wrapYaw(radians + Math.PI) - Math.PI;
}

function validBox(points: readonly number[]): boolean {
  if (points.length < 9) return false;
  for (let i = 0; i < 9; i += 1) if (!Number.isFinite(points[i])) return false;
  return points[6]! > 0 && points[7]! > 0 && points[8]! > 0;
}

/** Heading of the box front (local x) axis projected on the world xy plane. */
export function boxHeading(points: readonly number[]): number {
  const m = eulerXYZToMatrix(points[3] ?? 0, points[4] ?? 0, points[5] ?? 0);
  return Math.atan2(m[3], m[0]);
}

/** Transform that maps the anchor box `from` onto `to`; null on invalid boxes. */
export function anchorTransform(
  from: readonly number[],
  to: readonly number[]
): SceneTransform | null {
  if (!validBox(from) || !validBox(to)) return null;
  const theta = wrapPi(boxHeading(to) - boxHeading(from));
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  return {
    theta,
    tx: to[0]! - (cos * from[0]! - sin * from[1]!),
    ty: to[1]! - (sin * from[0]! + cos * from[1]!),
    tz: to[2]! - from[2]!,
  };
}

/**
 * Box moved by `t`. L/W/H come from `box`; the tail `points[9…]` from `near ?? box`. With `near`,
 * rz is expressed closest to `near[5]` so neighbouring keyframes never jump by 2π.
 */
export function applyTransform(
  t: SceneTransform,
  box: readonly number[],
  near?: readonly number[]
): number[] | null {
  if (!validBox(box) || ![t.theta, t.tx, t.ty, t.tz].every(Number.isFinite)) return null;
  const cos = Math.cos(t.theta);
  const sin = Math.sin(t.theta);
  const rotation = multiplyMat3(
    axisAngleMatrix(Z_AXIS, t.theta),
    eulerXYZToMatrix(box[3]!, box[4]!, box[5]!)
  );
  const [rx, ry, rz] = matrixToEulerXYZ(rotation);
  const base = near && near.length >= 9 ? near : box;
  const next = [...base];
  next[0] = cos * box[0]! - sin * box[1]! + t.tx;
  next[1] = sin * box[0]! + cos * box[1]! + t.ty;
  next[2] = box[2]! + t.tz;
  next[3] = rx;
  next[4] = ry;
  const current = near?.[5];
  next[5] =
    typeof current === 'number' && Number.isFinite(current)
      ? current + wrapPi(rz - current)
      : wrapYaw(rz);
  next[6] = box[6]!;
  next[7] = box[7]!;
  next[8] = box[8]!;
  return next;
}

/** True when no anchor dimension changed by more than ANCHOR_SIZE_TOLERANCE. */
export function checkAnchorSize(ref: readonly number[], now: readonly number[]): boolean {
  for (let i = 6; i < 9; i += 1) {
    const r = ref[i]!;
    if (!(r > 0) || !Number.isFinite(now[i]) || Math.abs(now[i]! - r) / r > ANCHOR_SIZE_TOLERANCE)
      return false;
  }
  return true;
}

export function isNearSquare(box: readonly number[]): boolean {
  const l = box[6]!;
  const w = box[7]!;
  return Math.abs(l - w) / Math.max(l, w) < NEAR_SQUARE_RATIO;
}

/** Position error at the target (m) if the anchor yaw is off by 1°. */
export function anchorErrorAt1Deg(
  anchorRef: readonly number[],
  targetRef: readonly number[]
): number {
  return (
    Math.hypot(targetRef[0]! - anchorRef[0]!, targetRef[1]! - anchorRef[1]!) * Math.sin(ONE_DEGREE)
  );
}
