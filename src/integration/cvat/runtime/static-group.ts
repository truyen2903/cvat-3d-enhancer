/**
 * Pure planners for Meow static groups (docs/superpowers/specs/2026-11-30-static-follow-design.md).
 * Members are stored in one shared "group" coordinate system (the frame the group was created on).
 * Adding at frame g maps through an anchor already in the group; aligning at frame f moves every
 * other member by the anchor's group → f scene transform (see static-anchor.ts).
 *
 * Identity: cvat-core clientIDs are numbered per page load, so members keep the server id too and
 * are re-bound with `remapMembers`. Labels must agree before anything is written.
 */
import type { CvatObjectStateLike } from './pre-render-enhancer';
import type { StateWrite } from './cvat-annotation-write';
import {
  anchorErrorAt1Deg,
  anchorTransform,
  applyTransform,
  checkAnchorSize,
  isNearSquare,
  wrapPi,
} from './static-anchor';

export interface GroupMember {
  /** cvat-core clientID of this page load. */
  readonly clientID: number;
  /** Server id (stable across reloads); null until the object was saved. */
  readonly serverID: number | null;
  readonly label: string;
  /** Frame on which the user placed this member. */
  readonly refFrame: number;
  /** Cuboid `[x, y, z, rx, ry, rz, L, W, H]` in group coordinates. */
  readonly box: readonly number[];
}

/** Anchor rotation difference to an adjacent frame above which the anchor is assumed flipped. */
export const NEIGHBOR_FLIP_LIMIT = Math.PI / 2;

export type GroupError =
  'anchor-not-in-group' | 'anchor-invalid' | 'anchor-size' | 'anchor-flip' | 'anchor-mismatch';

function validBox(p: readonly number[] | null | undefined): number[] | null {
  if (!Array.isArray(p) || p.length < 9) return null;
  const box = p.slice(0, 9);
  return box.every(Number.isFinite) && box[6]! > 0 && box[7]! > 0 && box[8]! > 0 ? box : null;
}

function usable(state: CvatObjectStateLike): boolean {
  return (
    state.objectType === 'track' &&
    state.shapeType === 'cuboid' &&
    typeof state.clientID === 'number' &&
    !state.outside &&
    validBox(state.points) !== null
  );
}

const serverIdOf = (state: CvatObjectStateLike): number | null =>
  typeof state.serverID === 'number' && Number.isSafeInteger(state.serverID)
    ? state.serverID
    : null;

const labelOf = (state: CvatObjectStateLike): string => state.label?.name ?? '';

/** Same physical object: by serverID when both sides have one, else by this load's clientID. */
export function isMember(member: GroupMember, state: CvatObjectStateLike): boolean {
  const server = serverIdOf(state);
  if (member.serverID !== null && server !== null) return member.serverID === server;
  return member.serverID === null && member.clientID === state.clientID;
}

function sameLabel(member: GroupMember, state: CvatObjectStateLike): boolean {
  const label = labelOf(state);
  return !member.label || !label || member.label === label;
}

function findMember(
  members: readonly GroupMember[],
  state: CvatObjectStateLike
): GroupMember | undefined {
  return members.find((m) => isMember(m, state));
}

/** True when every available neighbour-frame anchor disagrees with `theta` by > the limit. */
function looksFlipped(
  groupBox: readonly number[],
  theta: number,
  neighborAnchors: readonly (readonly number[])[]
): boolean {
  const thetas = neighborAnchors
    .map((box) => anchorTransform(groupBox, box)?.theta)
    .filter((v): v is number => typeof v === 'number');
  return (
    thetas.length > 0 && thetas.every((t) => Math.abs(wrapPi(theta - t)) > NEIGHBOR_FLIP_LIMIT)
  );
}

export function remapMembers(
  members: readonly GroupMember[],
  states: readonly CvatObjectStateLike[]
): { members: GroupMember[]; changed: boolean } {
  const byServer = new Map<number, CvatObjectStateLike>();
  const byClient = new Map<number, CvatObjectStateLike>();
  for (const state of states) {
    const server = serverIdOf(state);
    if (server !== null) byServer.set(server, state);
    if (typeof state.clientID === 'number') byClient.set(state.clientID, state);
  }
  let changed = false;
  const next = members.map((member) => {
    if (member.serverID !== null) {
      const state = byServer.get(member.serverID);
      if (state && typeof state.clientID === 'number' && state.clientID !== member.clientID) {
        changed = true;
        return { ...member, clientID: state.clientID };
      }
      return member;
    }
    const state = byClient.get(member.clientID);
    const server = state ? serverIdOf(state) : null;
    if (state && server !== null && sameLabel(member, state)) {
      changed = true;
      return { ...member, serverID: server };
    }
    return member;
  });
  return { members: next, changed };
}

export function planGroupCreate(
  states: readonly CvatObjectStateLike[],
  frame: number
): { members: GroupMember[]; skipped: number } {
  const members: GroupMember[] = [];
  let skipped = 0;
  for (const state of states) {
    if (!usable(state)) {
      skipped += 1;
      continue;
    }
    members.push({
      clientID: state.clientID as number,
      serverID: serverIdOf(state),
      label: labelOf(state),
      refFrame: frame,
      box: validBox(state.points)!,
    });
  }
  return { members, skipped };
}

export function planGroupRemove(
  members: readonly GroupMember[],
  ids: readonly number[]
): { members: GroupMember[]; removed: number } {
  const drop = new Set(ids);
  const kept = members.filter((m) => !drop.has(m.clientID));
  return { members: kept, removed: members.length - kept.length };
}

interface AnchorCheck {
  readonly member: GroupMember;
  readonly box: number[];
  readonly theta: number;
}

function checkAnchor(
  members: readonly GroupMember[],
  anchorNow: CvatObjectStateLike,
  anchorPoints: readonly number[] | null,
  neighborAnchors: readonly (readonly number[])[],
  allowFlip: boolean
): AnchorCheck | { error: GroupError } {
  const member = findMember(members, anchorNow);
  if (!member) return { error: 'anchor-not-in-group' };
  if (!sameLabel(member, anchorNow)) return { error: 'anchor-mismatch' };
  const box = usable(anchorNow) ? validBox(anchorPoints ?? anchorNow.points) : null;
  if (!box) return { error: 'anchor-invalid' };
  if (!checkAnchorSize(member.box, box)) return { error: 'anchor-size' };
  const t = anchorTransform(member.box, box);
  if (!t) return { error: 'anchor-invalid' };
  if (!allowFlip && looksFlipped(member.box, t.theta, neighborAnchors))
    return { error: 'anchor-flip' };
  return { member, box, theta: t.theta };
}

export type GroupAddResult =
  | {
      members: GroupMember[];
      added: number;
      updated: number;
      skipped: number;
      theta: number;
      nearSquare: boolean;
    }
  | { error: GroupError };

export function planGroupAdd(
  members: readonly GroupMember[],
  anchorNow: CvatObjectStateLike,
  others: readonly CvatObjectStateLike[],
  frame: number,
  neighborAnchors: readonly (readonly number[])[],
  allowFlip: boolean
): GroupAddResult {
  const anchor = checkAnchor(members, anchorNow, null, neighborAnchors, allowFlip);
  if ('error' in anchor) return anchor;
  const toGroup = anchorTransform(anchor.box, anchor.member.box)!;
  const next = new Map(members.map((m) => [m.clientID, m]));
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const state of others) {
    if (isMember(anchor.member, state)) continue;
    const box = usable(state) ? applyTransform(toGroup, validBox(state.points)!) : null;
    if (!box) {
      skipped += 1;
      continue;
    }
    const id = state.clientID as number;
    const existing = findMember(members, state);
    if (existing) {
      updated += 1;
      next.delete(existing.clientID);
    } else {
      added += 1;
    }
    next.delete(id);
    next.set(id, {
      clientID: id,
      serverID: serverIdOf(state) ?? existing?.serverID ?? null,
      label: labelOf(state),
      refFrame: frame,
      box,
    });
  }
  return {
    members: [...next.values()],
    added,
    updated,
    skipped,
    theta: anchor.theta,
    nearSquare: isNearSquare(anchor.box),
  };
}

export type GroupAlignResult =
  | {
      writes: StateWrite[];
      /** Set when `anchorPoints` was given: the anchor itself must be written too. */
      anchorWrite: StateWrite | null;
      theta: number;
      errorAt1Deg: number;
      nearSquare: boolean;
      /** Members absent or outside on this frame. */
      missing: number;
      /** Members whose id now belongs to an object with another label (never written). */
      mismatched: number;
    }
  | { error: GroupError };

/**
 * `anchorPoints`: new anchor box (group move by keyboard) instead of the anchor's stored points.
 * `neighborAnchors`: the anchor box on f−1 / f+1; the ego vehicle barely turns between adjacent
 * frames, so if every neighbour disagrees by more than NEIGHBOR_FLIP_LIMIT the anchor is assumed
 * flipped unless `allowFlip`.
 */
export function planGroupAlign(
  members: readonly GroupMember[],
  anchorNow: CvatObjectStateLike,
  anchorPoints: readonly number[] | null,
  states: readonly CvatObjectStateLike[],
  neighborAnchors: readonly (readonly number[])[],
  allowFlip: boolean
): GroupAlignResult {
  const anchor = checkAnchor(members, anchorNow, anchorPoints, neighborAnchors, allowFlip);
  if ('error' in anchor) return anchor;
  const t = anchorTransform(anchor.member.box, anchor.box)!;
  const writes: StateWrite[] = [];
  let missing = 0;
  let mismatched = 0;
  let errorAt1Deg = 0;
  for (const member of members) {
    if (member === anchor.member) continue;
    const state = states.find((s) => isMember(member, s));
    if (state && !sameLabel(member, state)) {
      mismatched += 1;
      continue;
    }
    const next =
      state && usable(state) ? applyTransform(t, member.box, state.points ?? undefined) : null;
    if (!state || !next) {
      missing += 1;
      continue;
    }
    writes.push({ state, points: next });
    errorAt1Deg = Math.max(errorAt1Deg, anchorErrorAt1Deg(anchor.member.box, member.box));
  }
  const anchorWrite: StateWrite | null = anchorPoints
    ? { state: anchorNow, points: [...anchor.box] }
    : null;
  return {
    writes,
    anchorWrite,
    theta: t.theta,
    errorAt1Deg,
    nearSquare: isNearSquare(anchor.box),
    missing,
    mismatched,
  };
}
