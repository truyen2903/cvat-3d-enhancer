/**
 * Multi-object actions on the current frame: pure planners (what to write) plus a runner that
 * executes them through CVAT's official write path. Cuboid points: [x, y, z, rx, ry, rz, L, W, H].
 */
import type { CvatObjectStateLike } from './pre-render-enhancer';
import { trackKeyframes } from './track-editing';
import {
  applyCvatFilters,
  readCvatContext,
  readFrameStates,
  readUnfilteredFrameStates,
  refreshCvatAnnotations,
  writeStatesAtFrame,
  type CvatJobLike,
  type CvatStoreLike,
  type StateWrite,
  type WriteSummary,
} from './cvat-annotation-write';
import type { MeowToastKind } from './meow-toast';
import {
  NEIGHBOR_FLIP_LIMIT,
  isMember,
  planGroupAdd,
  planGroupAlign,
  planGroupCreate,
  planGroupRemove,
  remapMembers,
  type GroupAlignResult,
  type GroupError,
  type GroupMember,
} from './static-group';
import { wrapPi } from './static-anchor';
import { CVAT_HISTORY_CAP } from './static-follow';
import { STATIC_GROUP_MAX_MEMBERS } from './static-group-store';

export type MultiActionId =
  | 'swap-geometry'
  | 'swap-attributes'
  | 'sync-source-target'
  | 'filter-add'
  | 'filter-only'
  | 'filter-restore'
  | 'hide'
  | 'show'
  | 'pin-bottom'
  | 'pin-bottom-forward'
  | FitActionId
  | 'sync-size'
  | 'sync-size-track'
  | 'add-surroundings'
  | 'set-source'
  | 'clear'
  | 'group-create'
  | 'group-add'
  | 'group-remove'
  | 'group-align';

export type FitActionId =
  | 'fit-side'
  | 'fit-front'
  | 'fit-all'
  | 'fit-side-forward'
  | 'fit-front-forward'
  | 'fit-all-forward';

/** Rotation axis and frame range of a ground-fit action, or null for any other action. */
export function fitActionOf(id: MultiActionId): { axis: FitAxis; forward: boolean } | null {
  const match = /^fit-(side|front|all)(-forward)?$/.exec(id);
  return match ? { axis: match[1] as FitAxis, forward: !!match[2] } : null;
}

export interface MultiActionDef {
  readonly id: MultiActionId;
  readonly label: string;
  readonly scope: 'pair' | 'cluster' | 'selection' | 'group';
}

export const MULTI_ACTIONS: readonly MultiActionDef[] = [
  { id: 'swap-geometry', label: 'Tráo vị trí + kích thước', scope: 'pair' },
  { id: 'swap-attributes', label: 'Tráo cả attribute', scope: 'pair' },
  { id: 'sync-source-target', label: 'Đồng bộ gốc → đích', scope: 'pair' },
  { id: 'filter-add', label: 'Thêm cụm vào filter hiện tại', scope: 'cluster' },
  { id: 'filter-only', label: 'Chỉ lọc cụm này', scope: 'cluster' },
  { id: 'filter-restore', label: 'Trả về filter trước', scope: 'cluster' },
  { id: 'hide', label: 'Ẩn cụm', scope: 'cluster' },
  { id: 'show', label: 'Hiện lại cụm', scope: 'cluster' },
  { id: 'pin-bottom', label: 'Ghim đáy theo gốc (frame này)', scope: 'cluster' },
  {
    id: 'pin-bottom-forward',
    label: 'Ghim đáy theo gốc (frame này → cuối track)',
    scope: 'cluster',
  },
  {
    id: 'fit-side',
    label: 'Fit đáy nghiêng + góc xoay Side (ry) theo gốc (frame này)',
    scope: 'cluster',
  },
  {
    id: 'fit-side-forward',
    label: 'Fit đáy nghiêng + góc xoay Side (ry) theo gốc (frame này → cuối track)',
    scope: 'cluster',
  },
  {
    id: 'fit-front',
    label: 'Fit đáy nghiêng + góc xoay Front (rx) theo gốc (frame này)',
    scope: 'cluster',
  },
  {
    id: 'fit-front-forward',
    label: 'Fit đáy nghiêng + góc xoay Front (rx) theo gốc (frame này → cuối track)',
    scope: 'cluster',
  },
  {
    id: 'fit-all',
    label: 'Fit đáy nghiêng + mọi góc xoay (rx, ry, rz) theo gốc (frame này)',
    scope: 'cluster',
  },
  {
    id: 'fit-all-forward',
    label: 'Fit đáy nghiêng + mọi góc xoay (rx, ry, rz) theo gốc (frame này → cuối track)',
    scope: 'cluster',
  },
  { id: 'sync-size', label: 'Đồng bộ kích thước theo gốc (frame này)', scope: 'cluster' },
  { id: 'sync-size-track', label: 'Đồng bộ kích thước theo gốc (mọi frame)', scope: 'cluster' },

  { id: 'add-surroundings', label: 'Thêm vật thể xung quanh', scope: 'selection' },
  { id: 'set-source', label: 'Đặt làm gốc', scope: 'selection' },
  { id: 'clear', label: 'Bỏ chọn', scope: 'selection' },
  {
    id: 'group-create',
    label: 'Ràng buộc các xe đang chọn thành nhóm đứng yên (frame này)',
    scope: 'group',
  },
  { id: 'group-add', label: 'Thêm xe đang chọn vào nhóm, qua mốc đang active', scope: 'group' },
  { id: 'group-remove', label: 'Bỏ xe đang chọn khỏi nhóm', scope: 'group' },
  {
    id: 'group-align',
    label: 'Căn cả nhóm theo xe đang active (frame này, Alt+M)',
    scope: 'group',
  },
];

/* ---------------------------------------------------------------- pure planning */

function validPoints(state: CvatObjectStateLike): number[] | null {
  const p = state.points;
  return Array.isArray(p) && p.length >= 9 && p.slice(0, 9).every(Number.isFinite) ? [...p] : null;
}

export function mutableAttributeIds(state: CvatObjectStateLike): number[] {
  return (state.label?.attributes ?? []).filter((a) => a.mutable).map((a) => a.id);
}

export function sameLabel(a: CvatObjectStateLike, b: CvatObjectStateLike): boolean {
  if (a.label?.id !== undefined && b.label?.id !== undefined) return a.label.id === b.label.id;
  return a.label?.name !== undefined && a.label.name === b.label?.name;
}

function pickMutable(from: CvatObjectStateLike, ids: readonly number[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const id of ids) {
    const value = from.attributes?.[id];
    if (typeof value === 'string') out[id] = value;
  }
  return out;
}

export interface PlanResult {
  readonly writes: StateWrite[];
  /** Attribute copy was refused because labels differ. */
  readonly attributesBlocked: boolean;
  /** Objects skipped because they have no valid cuboid points or another label. */
  readonly skipped: number;
}

export function planSwap(
  a: CvatObjectStateLike,
  b: CvatObjectStateLike,
  withAttributes: boolean
): PlanResult {
  const pa = validPoints(a);
  const pb = validPoints(b);
  if (!pa || !pb) return { writes: [], attributesBlocked: false, skipped: 1 };
  const swapped = (own: number[], other: number[]): number[] => [
    ...other.slice(0, 9),
    ...own.slice(9),
  ];
  const attributesBlocked = withAttributes && !sameLabel(a, b);
  const copyAttributes = withAttributes && !attributesBlocked;
  const ids = copyAttributes ? mutableAttributeIds(a) : [];
  return {
    writes: [
      {
        state: a,
        points: swapped(pa, pb),
        ...(copyAttributes ? { attributes: pickMutable(b, ids), occluded: !!b.occluded } : {}),
      },
      {
        state: b,
        points: swapped(pb, pa),
        ...(copyAttributes ? { attributes: pickMutable(a, ids), occluded: !!a.occluded } : {}),
      },
    ],
    attributesBlocked,
    skipped: 0,
  };
}

/** Target gets the source's L/W/H, mutable attributes and occluded; never position or yaw. */
export function planSourceSync(
  source: CvatObjectStateLike,
  target: CvatObjectStateLike
): PlanResult {
  const ps = validPoints(source);
  const pt = validPoints(target);
  if (!ps || !pt) return { writes: [], attributesBlocked: false, skipped: 1 };
  const next = [...pt];
  next[6] = ps[6]!;
  next[7] = ps[7]!;
  next[8] = ps[8]!;
  const attributesBlocked = !sameLabel(source, target);
  return {
    writes: [
      {
        state: target,
        points: next,
        occluded: !!source.occluded,
        ...(attributesBlocked
          ? {}
          : { attributes: pickMutable(source, mutableAttributeIds(source)) }),
      },
    ],
    attributesBlocked,
    skipped: 0,
  };
}

/** Each other box keeps its own H and stands on the source's bottom plane. */
export function planBottomAlign(
  source: CvatObjectStateLike,
  others: readonly CvatObjectStateLike[]
): PlanResult {
  const ps = validPoints(source);
  if (!ps) return { writes: [], attributesBlocked: false, skipped: others.length };
  const bottom = ps[2]! - ps[8]! / 2;
  const writes: StateWrite[] = [];
  let skipped = 0;
  for (const other of others) {
    const p = validPoints(other);
    if (!p) {
      skipped += 1;
      continue;
    }
    const next = [...p];
    next[2] = bottom + p[8]! / 2;
    writes.push({ state: other, points: next });
  }
  return { writes, attributesBlocked: false, skipped };
}

/** Each other box takes the source's rotation on `axis` and stands on its tilted bottom plane. */
export function planBottomFit(
  source: CvatObjectStateLike,
  others: readonly CvatObjectStateLike[],
  axis: FitAxis
): PlanResult {
  const ps = validPoints(source);
  if (!ps) return { writes: [], attributesBlocked: false, skipped: others.length };
  const writes: StateWrite[] = [];
  let skipped = 0;
  for (const other of others) {
    const p = validPoints(other);
    const next = p ? fitBottomPoints(p, ps, axis) : null;
    if (!next) {
      skipped += 1;
      continue;
    }
    writes.push({ state: other, points: next });
  }
  return { writes, attributesBlocked: false, skipped };
}

/** Same-label boxes take the source's L/W/H and keep their own bottom plane. */
export function planSizeSync(
  source: CvatObjectStateLike,
  others: readonly CvatObjectStateLike[]
): PlanResult {
  const ps = validPoints(source);
  if (!ps) return { writes: [], attributesBlocked: false, skipped: others.length };
  const writes: StateWrite[] = [];
  let skipped = 0;
  for (const other of others) {
    const p = validPoints(other);
    if (!p || !sameLabel(source, other)) {
      skipped += 1;
      continue;
    }
    const next = [...p];
    next[2] = p[2]! - p[8]! / 2 + ps[8]! / 2;
    next[6] = ps[6]!;
    next[7] = ps[7]!;
    next[8] = ps[8]!;
    writes.push({ state: other, points: next });
  }
  return { writes, attributesBlocked: false, skipped };
}

/* ---------------------------------------------------------------- multi-frame planning */

const FIT_AXIS_NAMES: Readonly<Record<FitAxis, string>> = {
  side: 'Side',
  front: 'Front',
  all: 'mọi trục',
};

/** Upper bound on frames one multi-frame action may touch (each frame is one native undo step). */
export const MAX_MULTI_FRAME_WRITES = 2000;

/**
 * Frames at which a target track must hold a keyframe so its bottom follows the source from
 * `frame` on: `frame` plus every later keyframe of either track. Between those frames both boxes
 * interpolate linearly, so `z - H/2` of the target stays on the source's bottom plane.
 */
export function forwardPinFrames(
  frame: number,
  targetKeyframes: readonly number[],
  sourceKeyframes: readonly number[]
): number[] {
  const frames = new Set<number>([frame]);
  for (const k of [...targetKeyframes, ...sourceKeyframes]) if (k > frame) frames.add(k);
  return [...frames].sort((a, b) => a - b);
}

/** Target box at one frame standing on the source's bottom plane, keeping its own H. */
export function pinBottomPoints(
  target: readonly number[],
  source: readonly number[]
): number[] | null {
  if (target.length < 9 || source.length < 9) return null;
  const next = [...target];
  next[2] = source[2]! - source[8]! / 2 + target[8]! / 2;
  return next;
}

/**
 * Which source rotations a ground fit copies. CVAT's Side view shows rotation about Y (ry), the
 * Front view rotation about X (rx); `all` also copies the yaw (rz).
 */
export type FitAxis = 'side' | 'front' | 'all';

/** Box "up" axis for Euler angles in three.js' default XYZ order: (Rx·Ry·Rz)·ẑ. */
function upAxis(rx: number, ry: number): [number, number, number] {
  return [Math.sin(ry), -Math.sin(rx) * Math.cos(ry), Math.cos(rx) * Math.cos(ry)];
}

/**
 * Target box at one frame taking the source's rotation on `axis` and standing on the source's
 * (possibly tilted) bottom plane: the target keeps x, y and its own L/W/H, and z is chosen so the
 * target's bottom-face center lies on that plane at the target's x, y. Null when the plane is
 * (nearly) vertical, where no z puts the target on it.
 */
export function fitBottomPoints(
  target: readonly number[],
  source: readonly number[],
  axis: FitAxis
): number[] | null {
  if (target.length < 9 || source.length < 9) return null;
  if (!target.slice(0, 9).every(Number.isFinite) || !source.slice(0, 9).every(Number.isFinite))
    return null;
  const next = [...target];
  if (axis === 'front' || axis === 'all') next[3] = source[3]!;
  if (axis === 'side' || axis === 'all') next[4] = source[4]!;
  if (axis === 'all') next[5] = source[5]!;
  const n = upAxis(source[3]!, source[4]!);
  if (Math.abs(n[2]) < 1e-6) return null;
  const halfSource = source[8]! / 2;
  const base = [
    source[0]! - n[0] * halfSource,
    source[1]! - n[1] * halfSource,
    source[2]! - n[2] * halfSource,
  ];
  const u = upAxis(next[3]!, next[4]!);
  const halfTarget = next[8]! / 2;
  const nDotBase = n[0] * base[0]! + n[1] * base[1]! + n[2] * base[2]!;
  const nDotUp = n[0] * u[0] + n[1] * u[1] + n[2] * u[2];
  next[2] = (nDotBase + halfTarget * nDotUp - n[0] * next[0]! - n[1] * next[1]!) / n[2];
  return next;
}

/** Target box at one frame taking the source's L/W/H while keeping its own bottom plane. */
export function syncSizePoints(
  target: readonly number[],
  size: readonly [number, number, number]
): number[] | null {
  if (target.length < 9) return null;
  const next = [...target];
  next[2] = target[2]! - target[8]! / 2 + size[2] / 2;
  next[6] = size[0];
  next[7] = size[1];
  next[8] = size[2];
  return next;
}

/* ---------------------------------------------------------------- filters (JSONLogic) */

export type JsonLogic = Record<string, unknown>;

function sortedUnique(ids: Iterable<number>): number[] {
  return [...new Set(ids)].sort((x, y) => x - y);
}

/** One `ObjectID == id` rule, exactly as CVAT's filter builder writes it. */
function objectIdRule(id: number): JsonLogic {
  return { '==': [{ var: 'objectID' }, id] };
}

/**
 * CVAT's `objectID` filter field is the object's clientID (the id shown in the sidebar). The
 * filter is an OR group of `ObjectID == id` rules: that is what CVAT's own Filter dialog produces
 * and can load back (`QbUtils.loadFromJsonLogic`), so the result shows up and stays editable in
 * CVAT's Filter UI instead of an opaque Meow-only expression.
 */
export function objectIdLogic(ids: Iterable<number>): JsonLogic {
  return { or: sortedUnique(ids).map(objectIdRule) };
}

function ruleKey(rule: unknown): string {
  return JSON.stringify(rule);
}

function parseLogic(entry: unknown): { logic: JsonLogic | null; asString: boolean } {
  if (typeof entry === 'string') {
    try {
      const parsed: unknown = JSON.parse(entry);
      if (typeof parsed === 'object' && parsed !== null)
        return { logic: parsed as JsonLogic, asString: true };
    } catch {
      // unparsable filter text is treated as absent
    }
    return { logic: null, asString: true };
  }
  return {
    logic: typeof entry === 'object' && entry !== null ? (entry as JsonLogic) : null,
    asString: false,
  };
}

function hasLogic(logic: JsonLogic | null): logic is JsonLogic {
  return logic !== null && Object.keys(logic).length > 0;
}

/**
 * `current OR ObjectID == id ...`; the optional keypoint filter (index 1) is preserved. When the
 * current filter already is an OR group the new rules are appended to it (no nesting, no
 * duplicates), so repeated "add" keeps one flat group in CVAT's Filter dialog.
 */
export function composeAddFilter(current: readonly unknown[], ids: Iterable<number>): unknown[] {
  const { logic, asString } = parseLogic(current[0]);
  const rules = objectIdLogic(ids).or as JsonLogic[];
  let merged: JsonLogic;
  if (!hasLogic(logic)) {
    merged = { or: rules };
  } else {
    const keys = Object.keys(logic);
    const existing: unknown[] =
      keys.length === 1 && keys[0] === 'or' && Array.isArray(logic.or) ? [...logic.or] : [logic];
    const seen = new Set(existing.map(ruleKey));
    for (const rule of rules) if (!seen.has(ruleKey(rule))) existing.push(rule);
    merged = { or: existing };
  }
  return [asString ? JSON.stringify(merged) : merged, ...current.slice(1)];
}

/** Replace the object filter with `ObjectID == id` rules for the selection. */
export function composeOnlyFilter(ids: Iterable<number>): unknown[] {
  return [objectIdLogic(ids)];
}

/** Small LIFO of previous filters so Meow's filter edits can be undone independently. */
export class FilterHistory {
  private readonly stack: (readonly unknown[])[] = [];
  public constructor(private readonly limit = 10) {}
  public push(filters: readonly unknown[]): void {
    this.stack.push([...filters]);
    if (this.stack.length > this.limit) this.stack.shift();
  }
  public pop(): readonly unknown[] | undefined {
    return this.stack.pop();
  }
  public get size(): number {
    return this.stack.length;
  }
  public clear(): void {
    this.stack.length = 0;
  }
}

/* ---------------------------------------------------------------- availability */

export interface ActionAvailability {
  readonly selectionSize: number;
  readonly pair: boolean;
  readonly hasSource: boolean;
  readonly filterHistorySize: number;
  /** Static group of the current job (0 when none). */
  readonly groupSize?: number;
  /** The active object is in the group. */
  readonly activeInGroup?: boolean;
  /** Selected objects (besides the active one) that are in the group. */
  readonly selectedInGroup?: number;
}

export function availableActions(ctx: ActionAvailability): MultiActionDef[] {
  return MULTI_ACTIONS.filter((def) => {
    if (def.scope === 'group') {
      const size = ctx.groupSize ?? 0;
      if (def.id === 'group-create') return size === 0 && ctx.selectionSize > 0;
      // Shown without a grouped anchor too, so the toast can explain what is missing.
      if (def.id === 'group-add') return size > 0 && ctx.selectionSize > 0;
      if (def.id === 'group-remove') return (ctx.selectedInGroup ?? 0) > 0;
      return size > 0 && !!ctx.activeInGroup;
    }
    if (def.scope === 'pair') return ctx.pair && (def.id !== 'sync-source-target' || ctx.hasSource);
    if (def.id === 'filter-restore') return ctx.filterHistorySize > 0;
    if (
      def.id === 'pin-bottom' ||
      def.id === 'pin-bottom-forward' ||
      fitActionOf(def.id) !== null ||
      def.id === 'sync-size' ||
      def.id === 'sync-size-track'
    )
      return ctx.hasSource;
    if (def.id === 'set-source') return false; // offered by the menu only when a target is under the cursor
    return ctx.selectionSize > 0;
  });
}

/** (source, target) when exactly one selected object differs from the active one. */
export function resolvePair(
  selection: readonly number[],
  activeID: number | null
): { source: number | null; first: number; second: number } | null {
  if (activeID !== null) {
    const others = selection.filter((id) => id !== activeID);
    return others.length === 1 ? { source: activeID, first: activeID, second: others[0]! } : null;
  }
  return selection.length === 2
    ? { source: null, first: selection[0]!, second: selection[1]! }
    : null;
}

/* ---------------------------------------------------------------- runner */

export interface MultiActionHost {
  getStore: () => CvatStoreLike | null;
  /** Called once after a batch finished writing and Redux was refreshed. */
  afterWrite: () => void;
  toast: (message: string, kind: MeowToastKind) => void;
  /** Static group of the current job; absent when the feature is not wired. */
  group?: {
    get: () => readonly GroupMember[];
    set: (next: readonly GroupMember[]) => void;
  };
}

const GROUP_ERROR_SHORT: Record<GroupError, string> = {
  'anchor-not-in-group': 'mốc không thuộc nhóm',
  'anchor-invalid': 'mốc không hợp lệ',
  'anchor-size': 'mốc đổi kích thước',
  'anchor-flip': 'mốc có thể bị lật',
  'anchor-mismatch': 'mốc không khớp label',
};

/** Any L/W/H change above this (m) makes a keyboard edit a resize, never a group move. */
const SIZE_EPSILON_M = 1e-3;

const degreesOf = (theta: number): number => Math.round((theta * 180) / Math.PI);

function anchorBoxIn(
  states: readonly CvatObjectStateLike[] | null,
  anchor: number
): number[] | null {
  const at = states?.find((s) => s.clientID === anchor);
  return at && !at.outside && Array.isArray(at.points) && at.points.length >= 9
    ? at.points.slice(0, 9)
    : null;
}

interface RunScope {
  readonly frame: number;
  readonly job: CvatJobLike;
}

const ABORTED = 'Đã đổi frame; hủy thao tác, chưa ghi.';

const FOLLOW_MARKER = Symbol.for('meowFollowCreatedObjects');

type PutFn = (states: unknown[]) => Promise<unknown> | unknown;

export class MultiObjectRunner {
  public readonly filterHistory = new FilterHistory();
  private busy = false;
  private scope: RunScope | null = null;
  /** JSON of the CVAT filter Meow applied last; new objects follow it while it is still active. */
  private managedFilterKey: string | null = null;

  public constructor(private readonly host: MultiActionHost) {}

  /** Incremented after every Meow write to CVAT annotations (follow mode ignores those changes). */
  public writeSerial = 0;

  /** Settles when the running action finishes (used to queue keyboard group moves). */
  private running: Promise<void> = Promise.resolve();

  public get isBusy(): boolean {
    return this.busy;
  }

  /** True while the frame and job captured at the start of the action are still current. */
  private isCurrent(): boolean {
    const scope = this.scope;
    if (!scope) return false;
    const ctx = readCvatContext(this.host.getStore());
    return ctx.frame === scope.frame && ctx.job === scope.job;
  }

  private async resolveStates(
    ids: readonly number[]
  ): Promise<{ states: Map<number, CvatObjectStateLike>; missing: number } | null> {
    const scope = this.scope!;
    const ctx = readCvatContext(this.host.getStore());
    const wanted = new Set(ids);
    const states = new Map<number, CvatObjectStateLike>();
    const take = (list: readonly CvatObjectStateLike[]): void => {
      for (const state of list) {
        if (
          typeof state.clientID === 'number' &&
          wanted.has(state.clientID) &&
          !states.has(state.clientID) &&
          (state.frame === undefined || state.frame === scope.frame)
        )
          states.set(state.clientID, state);
      }
    };
    take(ctx.states);
    if (states.size < wanted.size) {
      const all = await readUnfilteredFrameStates(this.host.getStore());
      if (!this.isCurrent()) return null;
      take(all ?? []);
    }
    return { states, missing: wanted.size - states.size };
  }

  private async commit(
    writes: readonly StateWrite[],
    strict: boolean
  ): Promise<WriteSummary | null> {
    const scope = this.scope!;
    if (!this.isCurrent()) {
      this.host.toast(ABORTED, 'error');
      return null;
    }
    const ctx = readCvatContext(this.host.getStore());
    const summary = await writeStatesAtFrame(writes, scope.frame, {
      job: scope.job,
      lastFrame: ctx.lastFrame,
      strict,
    });
    if (summary.written > 0 || summary.pinnedNeighbors > 0) {
      this.writeSerial += 1;
      const refreshed = await refreshCvatAnnotations(
        this.host.getStore(),
        { frame: scope.frame, job: scope.job },
        ctx.groundTruthShown ? 'update' : 'fetch'
      );
      this.host.afterWrite();
      if (refreshed === 'failed')
        this.host.toast('Đã ghi. Đổi frame để làm mới giao diện.', 'info');
    }
    return summary;
  }

  /** `partial`: some requested targets were refused, so never show the result as a plain success. */
  private report(
    summary: WriteSummary,
    doneText: string,
    extra: string[] = [],
    partial = false
  ): void {
    const notes = [...extra];
    if (summary.skippedLocked) notes.push(`${summary.skippedLocked} object bị khóa`);
    if (summary.skippedOutside) notes.push(`${summary.skippedOutside} object outside`);
    if (summary.failed) notes.push(`${summary.failed} lỗi ghi`);
    if (summary.historyMode === 'per-object' && summary.undoSteps > 1)
      notes.push(`CVAT không gộp undo: Ctrl+Z ${summary.undoSteps} lần`);
    if (summary.refused) {
      this.host.toast(
        `Đã hủy, chưa ghi gì (${notes.join(', ') || 'object không ghi được'})`,
        'error'
      );
      return;
    }
    const text = notes.length ? `${doneText} (${notes.join(', ')})` : doneText;
    this.host.toast(
      text,
      summary.written > 0 && summary.failed === 0 && !partial ? 'success' : 'error'
    );
  }

  /**
   * Objects created while a Meow ID filter is active would be hidden by it right away. Wrap the
   * job's `annotations.put` (cvat-core resolves it to the new clientIDs; cvat-ui then runs
   * `fetchAnnotationsAsync`) and append those IDs to the filter before CVAT re-fetches, so the
   * new object stays visible. Stops following as soon as the filter was changed by anyone else.
   */
  private followCreatedObjects(job: CvatJobLike): void {
    const annotations = job.annotations as
      (NonNullable<CvatJobLike['annotations']> & { [FOLLOW_MARKER]?: true }) | undefined;
    const original = annotations?.put;
    if (!annotations || typeof original !== 'function' || annotations[FOLLOW_MARKER]) return;
    const wrapped: PutFn = async (states: unknown[]) => {
      const ids = await original.call(annotations, states);
      try {
        this.addCreatedToFilter(ids);
      } catch {
        // Never break CVAT's own object creation.
      }
      return ids;
    };
    try {
      if (Reflect.set(annotations, 'put', wrapped)) Reflect.set(annotations, FOLLOW_MARKER, true);
    } catch {
      // Frozen / read-only annotations API: new objects simply are not added to the filter.
    }
  }

  /** Synchronous on purpose: CVAT fetches right after `put` resolves, with the updated filter. */
  public addCreatedToFilter(ids: unknown): number[] {
    if (this.managedFilterKey === null || !Array.isArray(ids)) return [];
    const created = ids.filter((id): id is number => Number.isInteger(id));
    if (!created.length) return [];
    const store = this.host.getStore();
    if (!store) return [];
    const ctx = readCvatContext(store);
    if (JSON.stringify(ctx.filters) !== this.managedFilterKey || ctx.groundTruthShown) {
      this.managedFilterKey = null;
      return [];
    }
    const next = composeAddFilter(ctx.filters, created);
    store.dispatch({ type: 'CHANGE_ANNOTATIONS_FILTERS', payload: { filters: [...next] } });
    this.managedFilterKey = JSON.stringify(next);
    this.host.toast(`Đã thêm object mới #${created.join(', #')} vào filter`, 'info');
    return created;
  }

  /** Executes one action; returns false when it did not apply. Never throws. */
  public async run(
    id: MultiActionId,
    selection: readonly number[],
    activeID: number | null
  ): Promise<boolean> {
    // Editing Meow's own group never touches CVAT annotations, so Review may do it.
    const isWrite = !id.startsWith('filter') && (!id.startsWith('group-') || id === 'group-align');
    return this.scoped(isWrite, false, () => this.dispatch(id, selection, activeID));
  }

  /** Busy guard, Review gate and frame/job scope shared by every public action. Never throws. */
  private scoped<T>(isWrite: boolean, fallback: T, fn: () => Promise<T>): Promise<T> {
    if (this.busy) return Promise.resolve(fallback);
    this.busy = true;
    const task = this.scopedTask(isWrite, fallback, fn);
    this.running = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  private async scopedTask<T>(isWrite: boolean, fallback: T, fn: () => Promise<T>): Promise<T> {
    try {
      const ctx = readCvatContext(this.host.getStore());
      if (isWrite && ctx.workspace === 'Review') {
        this.host.toast('Không sửa được object trong workspace Review', 'error');
        return fallback;
      }
      if (ctx.frame === null || !ctx.job) {
        this.host.toast('Không đọc được frame hiện tại', 'error');
        return fallback;
      }
      this.scope = { frame: ctx.frame, job: ctx.job };
      return await fn();
    } catch (error: unknown) {
      this.host.toast(error instanceof Error ? error.message : 'Thao tác thất bại', 'error');
      return fallback;
    } finally {
      this.scope = null;
      this.busy = false;
    }
  }

  private async dispatch(
    id: MultiActionId,
    selection: readonly number[],
    activeID: number | null
  ): Promise<boolean> {
    switch (id) {
      case 'swap-geometry':
      case 'swap-attributes':
      case 'sync-source-target':
        return this.runPair(id, selection, activeID);
      case 'filter-add':
      case 'filter-only':
      case 'filter-restore':
        return this.runFilter(id, selection);
      case 'hide':
      case 'show':
        return this.runHidden(id === 'hide', selection);
      case 'pin-bottom':
      case 'sync-size':
      case 'fit-side':
      case 'fit-front':
      case 'fit-all':
        return this.runCluster(id, selection, activeID);
      case 'group-create':
      case 'group-add':
      case 'group-remove':
      case 'group-align':
        return this.runGroup(id, selection, activeID);
      case 'pin-bottom-forward':
      case 'sync-size-track':
      case 'fit-side-forward':
      case 'fit-front-forward':
      case 'fit-all-forward':
        return this.runClusterFrames(id, selection, activeID);
      default:
        return false;
    }
  }

  private async runPair(
    id: 'swap-geometry' | 'swap-attributes' | 'sync-source-target',
    selection: readonly number[],
    activeID: number | null
  ): Promise<boolean> {
    const pair = resolvePair(selection, activeID);
    if (!pair) {
      this.host.toast('Chọn 1 gốc và 1 đích bằng Shift+click.', 'error');
      return false;
    }
    if (id === 'sync-source-target' && pair.source === null) {
      this.host.toast('Hãy chọn object gốc bằng click thường trước', 'error');
      return false;
    }
    const resolved = await this.resolveStates([pair.first, pair.second]);
    if (!resolved) {
      this.host.toast(ABORTED, 'error');
      return false;
    }
    const { states, missing } = resolved;
    const first = states.get(pair.first);
    const second = states.get(pair.second);
    if (missing > 0 || !first || !second) {
      this.host.toast('Không tìm thấy object trên frame hiện tại', 'error');
      return false;
    }
    const plan =
      id === 'sync-source-target'
        ? planSourceSync(first, second)
        : planSwap(first, second, id === 'swap-attributes');
    if (!plan.writes.length) {
      this.host.toast('Object không có hộp 3D hợp lệ', 'error');
      return false;
    }
    // A swap must be all-or-nothing: writing only one side would duplicate geometry.
    const summary = await this.commit(plan.writes, true);
    if (!summary) return false;
    const notes = plan.attributesBlocked
      ? [
          'khác label nên không chép attribute, chỉ ' +
            (id === 'swap-attributes' ? 'tráo hình học' : 'đồng bộ kích thước'),
        ]
      : [];
    this.report(
      summary,
      id === 'sync-source-target' ? 'Đã đồng bộ gốc → đích' : 'Đã tráo 2 object',
      notes
    );
    return summary.written > 0;
  }

  private async runCluster(
    id: 'pin-bottom' | 'sync-size' | 'fit-side' | 'fit-front' | 'fit-all',
    selection: readonly number[],
    activeID: number | null
  ): Promise<boolean> {
    if (activeID === null) {
      this.host.toast('Chọn object gốc bằng click hoặc Đặt làm gốc.', 'error');
      return false;
    }
    const others = selection.filter((x) => x !== activeID);
    const resolved = await this.resolveStates([activeID, ...others]);
    if (!resolved) {
      this.host.toast(ABORTED, 'error');
      return false;
    }
    const { states, missing } = resolved;
    const source = states.get(activeID);
    if (!source) {
      this.host.toast('Không tìm thấy object gốc trên frame hiện tại', 'error');
      return false;
    }
    const targets = others.map((x) => states.get(x)).filter((s): s is CvatObjectStateLike => !!s);
    const fit = fitActionOf(id);
    const plan = fit
      ? planBottomFit(source, targets, fit.axis)
      : id === 'pin-bottom'
        ? planBottomAlign(source, targets)
        : planSizeSync(source, targets);
    if (!plan.writes.length) {
      this.host.toast(
        plan.skipped ? `Không có object phù hợp (bỏ qua ${plan.skipped})` : 'Chưa chọn object đích',
        'error'
      );
      return false;
    }
    const summary = await this.commit(plan.writes, false);
    if (!summary) return false;
    const notes: string[] = [];
    if (plan.skipped)
      notes.push(
        `bỏ qua ${plan.skipped} ${id === 'sync-size' ? 'object khác label' : fit ? 'object lỗi hoặc đáy gốc dựng đứng' : 'object lỗi'}`
      );
    if (missing) notes.push(`${missing} object không có trên frame`);
    this.report(
      summary,
      `${fit ? `Đã fit đáy (${FIT_AXIS_NAMES[fit.axis]})` : id === 'pin-bottom' ? 'Đã ghim đáy' : 'Đã đồng bộ kích thước'} ${summary.written} object`,
      notes
    );
    return summary.written > 0;
  }

  /**
   * Cluster edits over many frames. Each frame is written through the same official path
   * (`saveStates`), so every written frame is one native undo step; the toast says how many.
   * - `sync-size-track`: every keyframe of each same-label target track takes the source's L/W/H
   *   (from the current frame) and keeps its own bottom. Only existing keyframes are written, so
   *   interpolated frames follow without new keyframes. Shapes are written on this frame only.
   * - `pin-bottom-forward`: from this frame to the end, each target stands on the source's bottom
   *   at this frame and at every later keyframe of either track (see `forwardPinFrames`); frame
   *   f-1 is pinned first when interpolated so earlier frames do not move.
   */
  private async runClusterFrames(
    id:
      | 'pin-bottom-forward'
      | 'sync-size-track'
      | 'fit-side-forward'
      | 'fit-front-forward'
      | 'fit-all-forward',
    selection: readonly number[],
    activeID: number | null
  ): Promise<boolean> {
    if (activeID === null) {
      this.host.toast('Chọn object gốc bằng click hoặc Đặt làm gốc.', 'error');
      return false;
    }
    const scope = this.scope!;
    const others = selection.filter((x) => x !== activeID);
    const resolved = await this.resolveStates([activeID, ...others]);
    if (!resolved) {
      this.host.toast(ABORTED, 'error');
      return false;
    }
    const source = resolved.states.get(activeID);
    const sourcePoints = source?.points;
    if (!source || !sourcePoints || sourcePoints.length < 9 || source.outside) {
      this.host.toast('Object gốc không có hộp 3D hợp lệ trên frame hiện tại', 'error');
      return false;
    }
    const keyframesOf = (state: CvatObjectStateLike): number[] | null => {
      if (state.objectType !== 'track') return null;
      try {
        return trackKeyframes(state);
      } catch {
        return null;
      }
    };
    const sourceKeyframes = keyframesOf(source) ?? [];
    const fit = fitActionOf(id);
    const size: [number, number, number] = [sourcePoints[6]!, sourcePoints[7]!, sourcePoints[8]!];

    // frame -> clientIDs to write there, plus f-1 pins for the forward pin
    const plan = new Map<number, Set<number>>();
    const pinPrevious = new Set<number>();
    const add = (frame: number, clientID: number): void => {
      if (frame < 0 || (scope.job.stopFrame !== undefined && frame > scope.job.stopFrame)) return;
      let ids = plan.get(frame);
      if (!ids) plan.set(frame, (ids = new Set()));
      ids.add(clientID);
    };
    let skippedLabel = 0;
    let onlyThisFrame = 0;
    for (const otherID of others) {
      const target = resolved.states.get(otherID);
      if (!target) continue;
      if (id === 'sync-size-track' && !sameLabel(source, target)) {
        skippedLabel += 1;
        continue;
      }
      const keyframes = keyframesOf(target);
      if (!keyframes) {
        add(scope.frame, otherID);
        if (target.objectType === 'track') onlyThisFrame += 1;
        continue;
      }
      if (id === 'sync-size-track') {
        add(scope.frame, otherID);
        for (const k of keyframes) add(k, otherID);
      } else {
        for (const k of forwardPinFrames(scope.frame, keyframes, sourceKeyframes)) add(k, otherID);
        if (!keyframes.includes(scope.frame - 1)) pinPrevious.add(otherID);
      }
    }
    const frames = [...plan.keys()].sort((a, b) => a - b);
    if (!frames.length) {
      this.host.toast(
        skippedLabel
          ? `Không có object cùng label (bỏ qua ${skippedLabel})`
          : 'Chưa chọn object đích',
        'error'
      );
      return false;
    }
    if (frames.length + (pinPrevious.size ? 1 : 0) > MAX_MULTI_FRAME_WRITES) {
      this.host.toast(
        `Quá nhiều frame (${frames.length}); giới hạn ${MAX_MULTI_FRAME_WRITES} frame mỗi thao tác`,
        'error'
      );
      return false;
    }
    if (!this.isCurrent()) {
      this.host.toast(ABORTED, 'error');
      return false;
    }

    const ctx = readCvatContext(this.host.getStore());
    const total: WriteSummary = {
      written: 0,
      pinnedNeighbors: 0,
      skippedLocked: 0,
      skippedOutside: 0,
      failed: 0,
      refused: false,
      historyMode: 'none',
      undoSteps: 0,
    };
    const touched = new Set<number>();
    let sourceMissing = 0;
    let unfit = 0;
    const writeFrame = async (frame: number, writes: StateWrite[]): Promise<void> => {
      if (!writes.length) return;
      const summary = await writeStatesAtFrame(writes, frame, {
        job: scope.job,
        lastFrame: ctx.lastFrame,
        pinNeighbors: false,
      });
      total.written += summary.written;
      total.skippedLocked += summary.skippedLocked;
      total.skippedOutside += summary.skippedOutside;
      total.failed += summary.failed;
      total.undoSteps += summary.undoSteps;
      if (summary.historyMode !== 'none') total.historyMode = summary.historyMode;
      if (summary.written > 0) for (const w of writes) touched.add(w.state.clientID as number);
    };

    // Pin frame f-1 to its current (interpolated) values so earlier frames keep their geometry.
    if (pinPrevious.size && scope.frame - 1 >= 0) {
      const prevStates = await readFrameStates(scope.job, scope.frame - 1);
      const pins: StateWrite[] = [];
      for (const state of prevStates ?? []) {
        if (typeof state.clientID !== 'number' || !pinPrevious.has(state.clientID)) continue;
        if (state.outside || state.keyframe || !state.points || state.points.length < 9) continue;
        pins.push({ state, points: [...state.points] });
      }
      const before = total.written;
      await writeFrame(scope.frame - 1, pins);
      total.pinnedNeighbors += total.written - before;
      total.written = before;
    }

    for (const frame of frames) {
      const states = await readFrameStates(scope.job, frame);
      if (!states) {
        total.failed += plan.get(frame)!.size;
        continue;
      }
      const byId = new Map<number, CvatObjectStateLike>();
      for (const state of states)
        if (typeof state.clientID === 'number') byId.set(state.clientID, state);
      const sourceAt = byId.get(activeID);
      const writes: StateWrite[] = [];
      for (const clientID of plan.get(frame)!) {
        const target = byId.get(clientID);
        if (!target?.points || target.outside) continue;
        let next: number[] | null;
        if (id === 'sync-size-track') {
          next = syncSizePoints(target.points, size);
        } else {
          if (!sourceAt?.points || sourceAt.outside) {
            sourceMissing += 1;
            continue;
          }
          next = fit
            ? fitBottomPoints(target.points, sourceAt.points, fit.axis)
            : pinBottomPoints(target.points, sourceAt.points);
          if (!next) unfit += 1;
        }
        if (next) writes.push({ state: target, points: next });
      }
      await writeFrame(frame, writes);
    }

    if (total.written > 0 || total.pinnedNeighbors > 0) {
      this.writeSerial += 1;
      if (this.isCurrent()) {
        await refreshCvatAnnotations(
          this.host.getStore(),
          { frame: scope.frame, job: scope.job },
          ctx.groundTruthShown ? 'update' : 'fetch'
        );
      }
      this.host.afterWrite();
    }
    const notes: string[] = [];
    if (skippedLabel) notes.push(`bỏ qua ${skippedLabel} object khác label`);
    if (onlyThisFrame)
      notes.push(`${onlyThisFrame} track không đọc được keyframe nên chỉ sửa frame này`);
    if (sourceMissing) notes.push(`${sourceMissing} lần gốc outside nên giữ nguyên`);
    if (unfit) notes.push(`${unfit} lần đáy gốc dựng đứng nên giữ nguyên`);
    if (total.undoSteps > 1)
      notes.push(`hoàn tác cần Ctrl+Z ${total.undoSteps} lần (mỗi frame một bước)`);
    this.report(
      total,
      `${fit ? `Đã fit đáy (${FIT_AXIS_NAMES[fit.axis]})` : id === 'pin-bottom-forward' ? 'Đã ghim đáy' : 'Đã đồng bộ kích thước'} ${touched.size} object trên ${frames.length} frame`,
      notes
    );
    return total.written > 0;
  }

  /* ---------------------------------------------------------------- static groups */

  /** Anchor + frame for which the next group action may ignore the neighbour flip check. */
  private flipOverride: { anchor: number; frame: number; until: number } | null = null;

  private groupError(error: GroupError, anchor?: number): void {
    const text: Record<GroupError, string> = {
      'anchor-not-in-group': 'Click một xe đã có trong nhóm làm mốc trước.',
      'anchor-invalid': 'Mốc không có hộp 3D hợp lệ ở frame này (cần track, không outside).',
      'anchor-size': 'Mốc đổi kích thước > 10% so với lúc lưu; kiểm tra lại mốc.',
      'anchor-flip':
        'Mốc lệch hướng > 90° so với frame kề (có thể bị lật). Nếu bạn chắc mốc đúng, chạy lại lần nữa trong 10 giây.',
      'anchor-mismatch': 'Mốc không còn khớp label đã lưu (ID đã đổi?); chọn mốc khác.',
    };
    if (error === 'anchor-flip' && anchor !== undefined && this.scope)
      this.flipOverride = { anchor, frame: this.scope.frame, until: Date.now() + 10_000 };
    this.host.toast(text[error], 'error');
  }

  /** One-shot: true when the user repeats right after an `anchor-flip` refusal. */
  private takeFlipOverride(anchor: number): boolean {
    const o = this.flipOverride;
    this.flipOverride = null;
    return !!o && o.anchor === anchor && o.frame === this.scope?.frame && Date.now() < o.until;
  }

  /** Anchor boxes on f−1 / f+1 for the flip check; null when the frame changed meanwhile. */
  private async neighborAnchors(anchor: number): Promise<number[][] | null> {
    const scope = this.scope!;
    const boxes: number[][] = [];
    for (const frame of [scope.frame - 1, scope.frame + 1]) {
      if (frame < 0 || (scope.job.stopFrame !== undefined && frame > scope.job.stopFrame)) continue;
      const states = await readFrameStates(scope.job, frame);
      if (!this.isCurrent()) return null;
      const box = anchorBoxIn(states, anchor);
      if (box) boxes.push(box);
    }
    return boxes;
  }

  /** Every object of the current frame (outside included); re-binds the group to this load. */
  private async loadGroupFrame(): Promise<{
    members: readonly GroupMember[];
    all: CvatObjectStateLike[];
    byId: Map<number, CvatObjectStateLike>;
  } | null> {
    const store = this.host.group;
    if (!store) {
      this.host.toast('Nhóm đứng yên chưa sẵn sàng', 'error');
      return null;
    }
    const scope = this.scope!;
    const all = await readFrameStates(scope.job, scope.frame);
    if (!this.isCurrent() || !all) {
      this.host.toast(all ? ABORTED : 'Không đọc được object của frame hiện tại', 'error');
      return null;
    }
    let members = store.get();
    const remapped = remapMembers(members, all);
    if (remapped.changed) {
      store.set(remapped.members);
      members = remapped.members;
    }
    const byId = new Map<number, CvatObjectStateLike>();
    for (const state of all)
      if (typeof state.clientID === 'number') byId.set(state.clientID, state);
    return { members, all, byId };
  }

  private async runGroup(
    id: 'group-create' | 'group-add' | 'group-remove' | 'group-align',
    selection: readonly number[],
    activeID: number | null,
    follow = false
  ): Promise<boolean> {
    const loaded = await this.loadGroupFrame();
    if (!loaded) return false;
    const { members, all, byId } = loaded;
    const store = this.host.group!;
    const scope = this.scope!;

    if (id === 'group-remove') {
      const result = planGroupRemove(members, selection);
      if (!result.removed) {
        this.host.toast('Không có xe nào đang chọn nằm trong nhóm', 'info');
        return false;
      }
      store.set(result.members);
      this.host.toast(`Đã bỏ ${result.removed} xe khỏi nhóm`, 'success');
      return true;
    }
    if (id === 'group-create') {
      if (members.length) {
        this.host.toast('Đã có nhóm; dùng Thêm vào nhóm, hoặc Xoá nhóm trên bảng', 'error');
        return false;
      }
      const ids = [...new Set(activeID === null ? selection : [activeID, ...selection])];
      const states = ids.map((x) => byId.get(x)).filter((s): s is CvatObjectStateLike => !!s);
      const result = planGroupCreate(states, scope.frame);
      if (!result.members.length) {
        this.host.toast('Không có track cuboid hợp lệ trong vùng chọn', 'error');
        return false;
      }
      store.set(result.members);
      this.host.toast(
        `Đã ràng buộc ${result.members.length} xe (frame ${scope.frame})` +
          (result.skipped ? `; bỏ qua ${result.skipped} vật không hợp lệ / outside` : ''),
        'success'
      );
      return true;
    }
    const anchor = activeID === null ? undefined : byId.get(activeID);
    if (activeID === null || !anchor || !members.some((m) => isMember(m, anchor))) {
      this.groupError('anchor-not-in-group');
      return false;
    }
    const neighbors = await this.neighborAnchors(activeID);
    if (!neighbors) {
      this.host.toast(ABORTED, 'error');
      return false;
    }
    const allowFlip = this.takeFlipOverride(activeID);

    if (id === 'group-add') {
      const others = selection
        .filter((x) => x !== activeID)
        .map((x) => byId.get(x))
        .filter((s): s is CvatObjectStateLike => !!s);
      if (!others.length) {
        this.host.toast('Chưa chọn xe cần thêm (Shift+click hoặc Shift+kéo khung)', 'error');
        return false;
      }
      const result = planGroupAdd(members, anchor, others, scope.frame, neighbors, allowFlip);
      if ('error' in result) {
        this.groupError(result.error, activeID);
        return false;
      }
      if (result.members.length > STATIC_GROUP_MAX_MEMBERS) {
        this.host.toast(`Nhóm tối đa ${STATIC_GROUP_MAX_MEMBERS} xe`, 'error');
        return false;
      }
      if (!result.added && !result.updated) {
        this.host.toast('Không có track cuboid hợp lệ để thêm', 'error');
        return false;
      }
      store.set(result.members);
      const notes: string[] = [];
      if (result.skipped) notes.push(`bỏ qua ${result.skipped} vật không hợp lệ / outside`);
      if (result.nearSquare) notes.push('mốc gần vuông: không phát hiện được lệch 90°');
      this.host.toast(
        `Đã thêm ${result.added}, cập nhật ${result.updated} xe qua mốc #${activeID} (frame ${scope.frame}; xoay ${degreesOf(result.theta)}°)` +
          (notes.length ? `; ${notes.join(', ')}` : ''),
        'success'
      );
      return true;
    }

    // group-align
    const plan = planGroupAlign(members, anchor, null, all, neighbors, allowFlip);
    if ('error' in plan) {
      this.groupError(plan.error, activeID);
      return false;
    }
    return follow
      ? this.commitGroupPlan(plan, activeID, 'Đã kéo theo', [
          'thao tác của bạn là thêm 1 bước Ctrl+Z',
        ])
      : this.commitGroupPlan(plan, activeID, 'Đã căn');
  }

  private async commitGroupPlan(
    plan: Exclude<GroupAlignResult, { error: GroupError }>,
    anchor: number,
    verb: string,
    extraNotes: readonly string[] = []
  ): Promise<boolean> {
    const notes: string[] = [];
    if (plan.missing) notes.push(`${plan.missing} xe vắng / outside ở frame này`);
    if (plan.mismatched) notes.push(`${plan.mismatched} xe không khớp label đã lưu nên không ghi`);
    const writes = plan.anchorWrite ? [plan.anchorWrite, ...plan.writes] : plan.writes;
    if (!plan.writes.length && !plan.anchorWrite) {
      this.host.toast(`Không có xe nào để căn (${notes.join(', ') || 'nhóm chỉ có mốc'})`, 'error');
      return false;
    }
    const summary = await this.commit(writes, false);
    if (!summary) return false;
    if (plan.nearSquare)
      notes.push('mốc gần vuông: không phát hiện được lệch 90°, nên dùng mốc dài');
    notes.push(...extraNotes);
    const errorText = plan.errorAt1Deg.toFixed(1).replace('.', ',');
    this.report(
      summary,
      `${verb} ${plan.writes.length} xe theo mốc #${anchor} (xoay ${degreesOf(plan.theta)}°; sai ~${errorText} m nếu yaw mốc lệch 1°)`,
      notes,
      plan.missing > 0 || plan.mismatched > 0
    );
    return summary.written > 0;
  }

  /**
   * Keyboard group move (cách C): the anchor's new box and the rest of the group are written in one
   * `saveStates` transaction, queued behind any running action. Results:
   * - 'group': anchor + group written; 'single': follow refused, only the anchor moved (toast says why);
   * - 'pass-through': not a group move (no group, not a member, or a resize) — save it the usual way;
   * - 'blocked': nothing written on purpose (Review, frame changed) — do not save it another way.
   */
  public async runGroupMove(
    clientID: number,
    points: number[]
  ): Promise<'group' | 'single' | 'pass-through' | 'blocked'> {
    for (let i = 0; this.busy && i < 50; i += 1) await this.running;
    if (this.busy) return 'pass-through';
    return this.scoped(true, 'blocked' as const, async () => {
      if (!this.host.group) return 'pass-through';
      const loaded = await this.loadGroupFrame();
      if (!loaded) return 'blocked';
      const anchor = loaded.byId.get(clientID);
      if (!anchor || !loaded.members.some((m) => isMember(m, anchor))) return 'pass-through';
      const current = anchor.points;
      if (!Array.isArray(current) || current.length < 9) return 'pass-through';
      for (let i = 6; i < 9; i += 1)
        if (Math.abs(current[i]! - points[i]!) > SIZE_EPSILON_M) return 'pass-through';
      const neighbors = await this.neighborAnchors(clientID);
      if (!neighbors) {
        this.host.toast(ABORTED, 'error');
        return 'blocked';
      }
      const plan = planGroupAlign(
        loaded.members,
        anchor,
        points,
        loaded.all,
        neighbors,
        this.takeFlipOverride(clientID)
      );
      if (!('error' in plan))
        return (await this.commitGroupPlan(plan, clientID, 'Đã kéo theo')) ? 'group' : 'blocked';
      const summary = await this.commit([{ state: anchor, points }], false);
      if (!summary || summary.written === 0) return 'blocked';
      if (plan.error === 'anchor-flip')
        this.flipOverride = {
          anchor: clientID,
          frame: this.scope!.frame,
          until: Date.now() + 10_000,
        };
      this.host.toast(
        `Đã di chuyển riêng #${clientID}, chưa kéo theo nhóm: ${GROUP_ERROR_SHORT[plan.error]}` +
          (plan.error === 'anchor-flip' ? '. Nhấn lại phím trong 10 giây để vẫn kéo theo.' : ''),
        'error'
      );
      return 'single';
    });
  }

  /** Follow mode (cách A): align the group on the car the user just edited, one toast. */
  public async runGroupFollow(anchor: number): Promise<boolean> {
    return this.scoped(true, false, () => this.runGroup('group-align', [], anchor, true));
  }

  /** Frames in [startFrame, stopFrame] where the anchor is inside; null when unreadable. */
  public async countAnchorFrames(anchor: number): Promise<number | null> {
    return this.scoped(false, null, async () => {
      const scope = this.scope!;
      let count = 0;
      for (let f = scope.job.startFrame ?? 0; f <= (scope.job.stopFrame ?? scope.frame); f += 1) {
        if (anchorBoxIn(await readFrameStates(scope.job, f), anchor)) count += 1;
      }
      return count;
    });
  }

  /**
   * "Mọi frame": aligns the group on every frame where the anchor is inside, using the anchor's box
   * on that frame. Frames are visited outward from the current one; a frame whose anchor rotation
   * jumps more than NEIGHBOR_FLIP_LIMIT from the last accepted frame is skipped, so runs of flipped
   * pre-labels are caught too. Each frame is its own `saveStates` transaction (one Ctrl+Z each).
   */
  public async runGroupAllFrames(anchor: number): Promise<boolean> {
    return this.scoped(true, false, async () => {
      const store = this.host.group;
      if (!store) return false;
      const scope = this.scope!;
      const members = store.get();
      const first = scope.job.startFrame ?? 0;
      const last = scope.job.stopFrame ?? scope.frame;
      const start = Math.min(Math.max(scope.frame, first), last);
      const forward = Array.from({ length: last - start + 1 }, (_, i) => start + i);
      const backward = Array.from({ length: start - first }, (_, i) => start - 1 - i);
      let frames = 0;
      let written = 0;
      let undoSteps = 0;
      let startTheta: number | null = null;
      let jobChanged = false;
      const skipped = new Map<GroupError, number>();
      const pass = async (order: readonly number[], initial: number | null): Promise<boolean> => {
        let lastTheta = initial;
        for (const f of order) {
          const states = await readFrameStates(scope.job, f);
          if (readCvatContext(this.host.getStore()).job !== scope.job) {
            jobChanged = true;
            return false;
          }
          const anchorState = states?.find((s) => s.clientID === anchor && !s.outside);
          if (!states || !anchorState) continue;
          frames += 1;
          if (frames > MAX_MULTI_FRAME_WRITES) {
            this.host.toast(`Quá ${MAX_MULTI_FRAME_WRITES} frame; dừng ở frame ${f}`, 'error');
            return false;
          }
          const plan = planGroupAlign(
            remapMembers(members, states).members,
            anchorState,
            null,
            states,
            [],
            true
          );
          if ('error' in plan) {
            skipped.set(plan.error, (skipped.get(plan.error) ?? 0) + 1);
            continue;
          }
          if (
            lastTheta !== null &&
            Math.abs(wrapPi(plan.theta - lastTheta)) > NEIGHBOR_FLIP_LIMIT
          ) {
            skipped.set('anchor-flip', (skipped.get('anchor-flip') ?? 0) + 1);
            continue;
          }
          lastTheta = plan.theta;
          if (f === start) startTheta = plan.theta;
          if (!plan.writes.length) continue;
          const summary = await writeStatesAtFrame(plan.writes, f, {
            job: scope.job,
            lastFrame: last,
            pinNeighbors: false,
          });
          written += summary.written > 0 ? 1 : 0;
          undoSteps += summary.undoSteps;
        }
        return true;
      };
      if (await pass(forward, null)) await pass(backward, startTheta);

      if (written > 0) {
        this.writeSerial += 1;
        if (this.isCurrent()) {
          const ctx = readCvatContext(this.host.getStore());
          await refreshCvatAnnotations(
            this.host.getStore(),
            { frame: scope.frame, job: scope.job },
            ctx.groundTruthShown ? 'update' : 'fetch'
          );
        }
        this.host.afterWrite();
      }
      if (jobChanged) {
        this.host.toast(`Đã đổi job; dừng căn mọi frame sau ${written} frame`, 'error');
        return written > 0;
      }
      const skippedCount = [...skipped.values()].reduce((a, b) => a + b, 0);
      const notes = [...skipped].map(([error, n]) => `bỏ ${n} frame: ${GROUP_ERROR_SHORT[error]}`);
      if (undoSteps > 1) notes.push(`hoàn tác cần Ctrl+Z ${undoSteps} lần`);
      if (undoSteps > CVAT_HISTORY_CAP)
        notes.push(`CVAT chỉ hoàn tác được ${CVAT_HISTORY_CAP} bước gần nhất`);
      this.host.toast(
        `Đã căn nhóm trên ${written} frame theo mốc #${anchor}` +
          (notes.length ? ` (${notes.join('; ')})` : ''),
        written > 0 && skippedCount === 0 ? 'success' : 'error'
      );
      return written > 0;
    });
  }

  private async runHidden(hide: boolean, selection: readonly number[]): Promise<boolean> {
    const resolved = await this.resolveStates(selection);
    if (!resolved) {
      this.host.toast(ABORTED, 'error');
      return false;
    }
    const { states, missing } = resolved;
    const writes: StateWrite[] = [...states.values()].map((state) => ({ state, hidden: hide }));
    if (!writes.length) {
      this.host.toast('Không tìm thấy object trên frame hiện tại', 'error');
      return false;
    }
    // Locked objects are skipped: cvat-core's save() is a no-op for them (and reported as locked).
    const summary = await this.commit(writes, false);
    if (!summary) return false;
    this.report(
      summary,
      hide ? `Đã ẩn ${summary.written} object` : `Đã hiện ${summary.written} object`,
      missing ? [`${missing} object không có trên frame`] : []
    );
    return summary.written > 0;
  }

  private async runFilter(
    id: 'filter-add' | 'filter-only' | 'filter-restore',
    selection: readonly number[]
  ): Promise<boolean> {
    const store = this.host.getStore();
    const current = readCvatContext(store).filters;
    let next: readonly unknown[];
    let popped: readonly unknown[] | undefined;
    if (id === 'filter-restore') {
      const previous = this.filterHistory.pop();
      if (!previous) {
        this.host.toast('Không có filter trước đó để khôi phục', 'info');
        return false;
      }
      popped = previous;
      next = previous;
    } else {
      if (!selection.length) return false;
      next =
        id === 'filter-add' ? composeAddFilter(current, selection) : composeOnlyFilter(selection);
    }
    const ok = await applyCvatFilters(store, next);
    if (ok && id !== 'filter-restore') this.filterHistory.push(current);
    else if (!ok && popped) this.filterHistory.push(popped);
    if (ok && id !== 'filter-restore') {
      this.managedFilterKey = JSON.stringify(next);
      const job = readCvatContext(store).job;
      if (job) this.followCreatedObjects(job);
    } else if (ok) {
      this.managedFilterKey = null;
    }
    this.host.afterWrite();
    this.host.toast(
      ok
        ? id === 'filter-restore'
          ? 'Đã trả về filter trước'
          : `Đã lọc ${selection.length} object`
        : 'Không lọc được: CVAT chưa sẵn sàng hoặc đang hiện Ground truth',
      ok ? 'success' : 'error'
    );
    return ok;
  }
}
