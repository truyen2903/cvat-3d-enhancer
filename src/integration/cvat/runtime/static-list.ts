/**
 * Pure planners for Meow static lists (see docs/superpowers/specs/2026-11-28-static-list-design.md).
 * Every entry is stored in one shared "list" coordinate system (the frame the list was created on).
 * Adding at frame g goes through an anchor already in the list; aligning at frame f moves every other
 * entry by the anchor's list → f scene transform.
 *
 * Identity: cvat-core clientIDs are numbered per page load, so entries also keep the server id and
 * are re-bound with `remapEntries` after a reload. Labels must agree before anything is written.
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
  'anchor-not-in-list' | 'anchor-invalid' | 'anchor-size' | 'anchor-flip' | 'anchor-mismatch';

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

const serverIdOf = (state: CvatObjectStateLike): number | null =>
  typeof state.serverID === 'number' && Number.isSafeInteger(state.serverID)
    ? state.serverID
    : null;

const labelOf = (state: CvatObjectStateLike): string => state.label?.name ?? '';

/** Same physical object: by serverID when both sides have one, else by this load's clientID. */
function sameObject(entry: StaticListEntry, state: CvatObjectStateLike): boolean {
  const server = serverIdOf(state);
  if (entry.serverID !== null && server !== null) return entry.serverID === server;
  return entry.serverID === null && entry.clientID === state.clientID;
}

/** Labels must agree when both are known; guards against a reused / shifted id. */
function sameLabel(entry: StaticListEntry, state: CvatObjectStateLike): boolean {
  const label = labelOf(state);
  return !entry.label || !label || entry.label === label;
}

function findEntry(
  list: readonly StaticListEntry[],
  state: CvatObjectStateLike
): StaticListEntry | undefined {
  return list.find((e) => sameObject(e, state));
}

/** True when every available neighbour-frame anchor disagrees with `theta` by > the limit. */
function looksFlipped(
  listBox: readonly number[],
  theta: number,
  neighborAnchors: readonly (readonly number[])[]
): boolean {
  const thetas = neighborAnchors
    .map((box) => anchorTransform(listBox, box)?.theta)
    .filter((v): v is number => typeof v === 'number');
  return (
    thetas.length > 0 && thetas.every((t) => Math.abs(wrapPi(theta - t)) > NEIGHBOR_FLIP_LIMIT)
  );
}

/**
 * Re-binds entries to this page load: clientID from a matching serverID, and serverID filled in
 * for same-session entries whose object has been saved since. Unmatched entries are kept.
 */
export function remapEntries(
  list: readonly StaticListEntry[],
  states: readonly CvatObjectStateLike[]
): { list: StaticListEntry[]; changed: boolean } {
  const byServer = new Map<number, CvatObjectStateLike>();
  const byClient = new Map<number, CvatObjectStateLike>();
  for (const state of states) {
    const server = serverIdOf(state);
    if (server !== null) byServer.set(server, state);
    if (typeof state.clientID === 'number') byClient.set(state.clientID, state);
  }
  let changed = false;
  const next = list.map((entry) => {
    if (entry.serverID !== null) {
      const state = byServer.get(entry.serverID);
      if (state && typeof state.clientID === 'number' && state.clientID !== entry.clientID) {
        changed = true;
        return { ...entry, clientID: state.clientID };
      }
      return entry;
    }
    const state = byClient.get(entry.clientID);
    const server = state ? serverIdOf(state) : null;
    if (state && server !== null && sameLabel(entry, state)) {
      changed = true;
      return { ...entry, serverID: server };
    }
    return entry;
  });
  return { list: next, changed };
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
      serverID: serverIdOf(state),
      label: labelOf(state),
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
  | {
      list: StaticListEntry[];
      added: number;
      updated: number;
      skippedNotTrack: number;
      /** Scene rotation list → this frame, for the toast. */
      theta: number;
      nearSquare: boolean;
    }
  | { error: StaticListError };

export function planUpsert(
  list: readonly StaticListEntry[],
  anchorNow: CvatObjectStateLike,
  others: readonly CvatObjectStateLike[],
  frame: number,
  now: number,
  neighborAnchors: readonly (readonly number[])[] = [],
  allowFlip = false
): UpsertResult {
  const anchor = findEntry(list, anchorNow);
  if (!anchor) return { error: 'anchor-not-in-list' };
  if (!sameLabel(anchor, anchorNow)) return { error: 'anchor-mismatch' };
  const anchorBox = usable(anchorNow) ? boxOf(anchorNow) : null;
  if (!anchorBox) return { error: 'anchor-invalid' };
  if (!checkAnchorSize(anchor.box, anchorBox)) return { error: 'anchor-size' };
  const fromList = anchorTransform(anchor.box, anchorBox);
  const toList = anchorTransform(anchorBox, anchor.box);
  if (!fromList || !toList) return { error: 'anchor-invalid' };
  if (!allowFlip && looksFlipped(anchor.box, fromList.theta, neighborAnchors))
    return { error: 'anchor-flip' };

  const next = new Map(list.map((e) => [e.clientID, e]));
  let added = 0;
  let updated = 0;
  let skippedNotTrack = 0;
  for (const state of others) {
    if (sameObject(anchor, state)) continue;
    const box = usable(state) ? applyTransform(toList, boxOf(state)!) : null;
    if (!box) {
      skippedNotTrack += 1;
      continue;
    }
    const id = state.clientID as number;
    const existing = findEntry(list, state);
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
      clearFrame: frame,
      box,
      via: anchor.clientID,
      hops: anchor.hops + 1,
      savedAt: now,
    });
  }
  return {
    list: [...next.values()],
    added,
    updated,
    skippedNotTrack,
    theta: fromList.theta,
    nearSquare: isNearSquare(anchorBox),
  };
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
      /** Entries absent or outside on this frame. */
      missing: number;
      /** Entries whose id now belongs to an object with another label (never written). */
      mismatched: number;
    }
  | { error: StaticListError };

/**
 * `neighborAnchors`: the anchor box on f−1 / f+1 when available. The ego vehicle barely turns
 * between adjacent frames, so if every available neighbour disagrees with frame f by more than
 * NEIGHBOR_FLIP_LIMIT the anchor at f is assumed flipped (unless `allowFlip`).
 */
export function planAlign(
  list: readonly StaticListEntry[],
  anchorNow: CvatObjectStateLike,
  statesNow: readonly CvatObjectStateLike[],
  neighborAnchors: readonly (readonly number[])[],
  allowFlip = false
): AlignResult {
  const anchor = findEntry(list, anchorNow);
  if (!anchor) return { error: 'anchor-not-in-list' };
  if (!sameLabel(anchor, anchorNow)) return { error: 'anchor-mismatch' };
  const anchorBox = usable(anchorNow) ? boxOf(anchorNow) : null;
  if (!anchorBox) return { error: 'anchor-invalid' };
  if (!checkAnchorSize(anchor.box, anchorBox)) return { error: 'anchor-size' };
  const t = anchorTransform(anchor.box, anchorBox);
  if (!t) return { error: 'anchor-invalid' };
  if (!allowFlip && looksFlipped(anchor.box, t.theta, neighborAnchors))
    return { error: 'anchor-flip' };

  const writes: StateWrite[] = [];
  let missing = 0;
  let mismatched = 0;
  let errorAt1Deg = 0;
  for (const entry of list) {
    if (entry === anchor) continue;
    const state = statesNow.find((s) => sameObject(entry, s));
    if (state && !sameLabel(entry, state)) {
      mismatched += 1;
      continue;
    }
    const next =
      state && usable(state) ? applyTransform(t, entry.box, state.points ?? undefined) : null;
    if (!state || !next) {
      missing += 1;
      continue;
    }
    writes.push({ state, points: next });
    errorAt1Deg = Math.max(errorAt1Deg, anchorErrorAt1Deg(anchor.box, entry.box));
  }
  return {
    writes,
    theta: t.theta,
    errorAt1Deg,
    nearSquare: isNearSquare(anchorBox),
    missing,
    mismatched,
  };
}
