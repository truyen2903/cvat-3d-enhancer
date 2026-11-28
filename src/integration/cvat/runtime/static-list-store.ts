/**
 * Per-job persistence of Meow's static lists in the CVAT page's localStorage (the same store Meow
 * settings already use). Page storage is untrusted: every entry is validated on read and broken
 * entries are dropped instead of throwing.
 */

export interface StaticListEntry {
  /** cvat-core clientID of this page load; remapped from serverID after a reload. */
  readonly clientID: number;
  /** Server id (stable across reloads); null until the object was saved. */
  readonly serverID: number | null;
  readonly label: string;
  /** Frame the user marked as the clearest for this object. */
  readonly clearFrame: number;
  /** Cuboid in list coordinates `[x, y, z, rx, ry, rz, L, W, H]`. */
  readonly box: readonly number[];
  /** Anchor used when this entry was added; null for entries created with the list. */
  readonly via: number | null;
  /** Number of anchor hops between this entry and the list's base frame. */
  readonly hops: number;
  readonly savedAt: number;
}

export const STATIC_LIST_MAX_ENTRIES = 300;
export const STATIC_LIST_MAX_JOBS = 20;

const PREFIX = 'meow.staticList.v1.';
const INDEX_KEY = `${PREFIX}index`;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const isFrame = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function parseEntry(raw: unknown): StaticListEntry | null {
  const r = record(raw);
  if (!r) return null;
  const { clientID, label, clearFrame, box, via, hops, savedAt } = r;
  const serverID = r.serverID === undefined || r.serverID === null ? null : r.serverID;
  if (serverID !== null && !isFrame(serverID)) return null;
  if (!isFrame(clientID) || !isFrame(clearFrame) || !isFrame(hops)) return null;
  if (typeof label !== 'string' || label.length > 200) return null;
  if (via !== null && !isFrame(via)) return null;
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null;
  if (!Array.isArray(box) || box.length !== 9) return null;
  if (!box.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  if (!((box[6] as number) > 0 && (box[7] as number) > 0 && (box[8] as number) > 0)) return null;
  return {
    clientID,
    serverID,
    label,
    clearFrame,
    box: [...(box as number[])],
    via,
    hops,
    savedAt,
  };
}

/** Valid entries only; a later duplicate clientID replaces an earlier one. */
export function parseEntries(raw: unknown): StaticListEntry[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<number, StaticListEntry>();
  for (const item of raw) {
    const entry = parseEntry(item);
    if (entry) {
      byId.delete(entry.clientID);
      byId.set(entry.clientID, entry);
    }
  }
  return [...byId.values()];
}

function readJson(storage: StorageLike, key: string): unknown {
  try {
    const text = storage.getItem(key);
    return text === null ? null : (JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

export class StaticListStore {
  public constructor(
    private readonly storage: StorageLike | null,
    private readonly now: () => number = Date.now
  ) {}

  public load(jobId: string): StaticListEntry[] {
    if (!this.storage) return [];
    return parseEntries(record(readJson(this.storage, PREFIX + jobId))?.entries);
  }

  public save(jobId: string, entries: readonly StaticListEntry[]): boolean {
    if (!this.storage) return false;
    const kept =
      entries.length > STATIC_LIST_MAX_ENTRIES
        ? [...entries].sort((a, b) => b.savedAt - a.savedAt).slice(0, STATIC_LIST_MAX_ENTRIES)
        : [...entries];
    try {
      this.storage.setItem(PREFIX + jobId, JSON.stringify({ entries: kept }));
      this.touch(jobId);
      return true;
    } catch {
      return false;
    }
  }

  public clear(jobId: string): void {
    try {
      this.storage?.removeItem(PREFIX + jobId);
    } catch {
      // nothing to clean up
    }
  }

  /** Most-recently-used job index; jobs beyond STATIC_LIST_MAX_JOBS lose their list. */
  private touch(jobId: string): void {
    const storage = this.storage!;
    const raw = readJson(storage, INDEX_KEY);
    const index = (Array.isArray(raw) ? raw : [])
      .map(record)
      .filter((r): r is Record<string, unknown> => !!r && typeof r.jobId === 'string')
      .map((r) => ({ jobId: r.jobId as string, usedAt: Number(r.usedAt) || 0 }))
      .filter((r) => r.jobId !== jobId);
    index.push({ jobId, usedAt: this.now() });
    index.sort((a, b) => b.usedAt - a.usedAt);
    for (const old of index.splice(STATIC_LIST_MAX_JOBS)) storage.removeItem(PREFIX + old.jobId);
    storage.setItem(INDEX_KEY, JSON.stringify(index));
  }
}
