/**
 * Pure planners for Meow static lists (see docs/superpowers/specs/2026-11-28-static-list-design.md).
 * Every entry is stored in one shared "list" coordinate system (the frame the list was created on).
 * Adding at frame g goes through an anchor already in the list; aligning at frame f moves every other
 * entry by the anchor's list → f scene transform.
 */
import type { CvatObjectStateLike } from './pre-render-enhancer';
import type { StateWrite } from './cvat-annotation-write';
import type { StaticListEntry } from './static-list-store';
import {
  anchorErrorAt1Deg,
  anchorTransform,
  applyTransform,
  checkAnchorSize,
  isNearSquare,
  wrapPi,
} from './static-anchor';

/** Anchor rotation difference to an adjacent frame above which the anchor is assumed flipped. */
export const NEIGHBOR_FLIP_LIMIT = Math.PI / 2;

export type StaticListError =
  'anchor-not-in-list' | 'anchor-invalid' | 'anchor-size' | 'anchor-flip';

function boxOf(state: CvatObjectStateLike): number[] | null {
  const p = state.points;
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
    boxOf(state) !== null
  );
}

export function planCreate(
  states: readonly CvatObjectStateLike[],
  frame: number,
  now: number
): { entries: StaticListEntry[]; skippedNotTrack: number } {
  const entries: StaticListEntry[] = [];
  let skippedNotTrack = 0;
  for (const state of states) {
    if (!usable(state)) {
      skippedNotTrack += 1;
      continue;
    }
    entries.push({
      clientID: state.clientID as number,
      label: state.label?.name ?? '',
      clearFrame: frame,
      box: boxOf(state)!,
      via: null,
      hops: 0,
      savedAt: now,
    });
  }
  return { entries, skippedNotTrack };
}

export type UpsertResult =
  | { list: StaticListEntry[]; added: number; updated: number; skippedNotTrack: number }
  | { error: StaticListError };

export function planUpsert(
  list: readonly StaticListEntry[],
  anchorNow: CvatObjectStateLike,
  others: readonly CvatObjectStateLike[],
  frame: number,
  now: number
): UpsertResult {
  const anchor = list.find((e) => e.clientID === anchorNow.clientID);
  if (!anchor) return { error: 'anchor-not-in-list' };
  const anchorBox = usable(anchorNow) ? boxOf(anchorNow) : null;
  if (!anchorBox) return { error: 'anchor-invalid' };
  if (!checkAnchorSize(anchor.box, anchorBox)) return { error: 'anchor-size' };
  const toList = anchorTransform(anchorBox, anchor.box);
  if (!toList) return { error: 'anchor-invalid' };
  const next = new Map(list.map((e) => [e.clientID, e]));
  let added = 0;
  let updated = 0;
  let skippedNotTrack = 0;
  for (const state of others) {
    if (state.clientID === anchor.clientID) continue;
    const box = usable(state) ? applyTransform(toList, boxOf(state)!) : null;
    if (!box) {
      skippedNotTrack += 1;
      continue;
    }
    const id = state.clientID as number;
    if (next.has(id)) updated += 1;
    else added += 1;
    next.delete(id);
    next.set(id, {
      clientID: id,
      label: state.label?.name ?? '',
      clearFrame: frame,
      box,
      via: anchor.clientID,
      hops: anchor.hops + 1,
      savedAt: now,
    });
  }
  return { list: [...next.values()], added, updated, skippedNotTrack };
}

export function planRemove(
  list: readonly StaticListEntry[],
  ids: readonly number[]
): { list: StaticListEntry[]; removed: number } {
  const drop = new Set(ids);
  const kept = list.filter((e) => !drop.has(e.clientID));
  return { list: kept, removed: list.length - kept.length };
}

export type AlignResult =
  | {
      writes: StateWrite[];
      theta: number;
      errorAt1Deg: number;
      nearSquare: boolean;
      missing: number;
    }
  | { error: StaticListError };

/**
 * `neighborAnchors`: the anchor box on f−1 / f+1 when available. The ego vehicle barely turns
 * between adjacent frames, so if every available neighbour disagrees with frame f by more than
 * NEIGHBOR_FLIP_LIMIT the anchor at f is assumed flipped.
 */
export function planAlign(
  list: readonly StaticListEntry[],
  anchorNow: CvatObjectStateLike,
  statesNow: ReadonlyMap<number, CvatObjectStateLike>,
  neighborAnchors: readonly (readonly number[])[]
): AlignResult {
  const anchor = list.find((e) => e.clientID === anchorNow.clientID);
  if (!anchor) return { error: 'anchor-not-in-list' };
  const anchorBox = usable(anchorNow) ? boxOf(anchorNow) : null;
  if (!anchorBox) return { error: 'anchor-invalid' };
  if (!checkAnchorSize(anchor.box, anchorBox)) return { error: 'anchor-size' };
  const t = anchorTransform(anchor.box, anchorBox);
  if (!t) return { error: 'anchor-invalid' };
  const neighborThetas = neighborAnchors
    .map((box) => anchorTransform(anchor.box, box)?.theta)
    .filter((v): v is number => typeof v === 'number');
  if (
    neighborThetas.length > 0 &&
    neighborThetas.every((theta) => Math.abs(wrapPi(t.theta - theta)) > NEIGHBOR_FLIP_LIMIT)
  )
    return { error: 'anchor-flip' };

  const writes: StateWrite[] = [];
  let missing = 0;
  let errorAt1Deg = 0;
  for (const entry of list) {
    if (entry.clientID === anchor.clientID) continue;
    const state = statesNow.get(entry.clientID);
    const next =
      state && usable(state) ? applyTransform(t, entry.box, state.points ?? undefined) : null;
    if (!state || !next) {
      missing += 1;
      continue;
    }
    writes.push({ state, points: next });
    errorAt1Deg = Math.max(errorAt1Deg, anchorErrorAt1Deg(anchor.box, entry.box));
  }
  return { writes, theta: t.theta, errorAt1Deg, nearSquare: isNearSquare(anchorBox), missing };
}
