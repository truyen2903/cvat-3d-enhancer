/**
 * Per-job persistence of Meow static groups in the CVAT page's localStorage (the same store Meow
 * settings use). Page storage is untrusted: members are validated on every read and broken ones
 * dropped instead of throwing.
 */
import type { GroupMember } from './static-group';

export const STATIC_GROUP_MAX_MEMBERS = 300;
export const STATIC_GROUP_MAX_JOBS = 20;

const PREFIX = 'meow.staticGroup.v1.';
const INDEX_KEY = `${PREFIX}index`;
/** Keys of the removed "danh sách đứng yên" feature. */
const LEGACY_PREFIX = 'meow.staticList.v1.';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const isIndex = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function parseMember(raw: unknown): GroupMember | null {
  const r = record(raw);
  if (!r) return null;
  const { clientID, label, refFrame, box } = r;
  const serverID = r.serverID ?? null;
  if (!isIndex(clientID) || !isIndex(refFrame)) return null;
  if (serverID !== null && !isIndex(serverID)) return null;
  if (typeof label !== 'string' || label.length > 200) return null;
  if (!Array.isArray(box) || box.length !== 9) return null;
  if (!box.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  if (!((box[6] as number) > 0 && (box[7] as number) > 0 && (box[8] as number) > 0)) return null;
  return { clientID, serverID, label, refFrame, box: [...(box as number[])] };
}

/** Valid members only; a later duplicate clientID replaces an earlier one. */
export function parseMembers(raw: unknown): GroupMember[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<number, GroupMember>();
  for (const item of raw) {
    const member = parseMember(item);
    if (member) {
      byId.delete(member.clientID);
      byId.set(member.clientID, member);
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

export class StaticGroupStore {
  public constructor(
    private readonly storage: StorageLike | null,
    private readonly now: () => number = Date.now
  ) {}

  /** Removes every key of the old static-list feature; other keys are left alone. */
  public static purgeLegacy(storage: Pick<Storage, 'length' | 'key' | 'removeItem'> | null): void {
    if (!storage) return;
    try {
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key?.startsWith(LEGACY_PREFIX)) keys.push(key);
      }
      for (const key of keys) storage.removeItem(key);
    } catch {
      // storage unavailable: nothing to clean
    }
  }

  public load(jobId: string): GroupMember[] {
    if (!this.storage) return [];
    return parseMembers(record(readJson(this.storage, PREFIX + jobId))?.members);
  }

  public save(jobId: string, members: readonly GroupMember[]): boolean {
    if (!this.storage) return false;
    try {
      this.storage.setItem(
        PREFIX + jobId,
        JSON.stringify({ members: members.slice(0, STATIC_GROUP_MAX_MEMBERS) })
      );
    } catch {
      return false;
    }
    try {
      this.touch(jobId);
    } catch {
      // the group itself was saved; only the job index could not be updated
    }
    return true;
  }

  public clear(jobId: string): void {
    try {
      this.storage?.removeItem(PREFIX + jobId);
    } catch {
      // nothing to clean up
    }
  }

  /** Most-recently-used job index; jobs beyond STATIC_GROUP_MAX_JOBS lose their group. */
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
    for (const old of index.splice(STATIC_GROUP_MAX_JOBS)) storage.removeItem(PREFIX + old.jobId);
    storage.setItem(INDEX_KEY, JSON.stringify(index));
  }
}
