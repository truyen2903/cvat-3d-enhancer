import { describe, expect, it } from 'vitest';
import {
  STATIC_LIST_MAX_ENTRIES,
  STATIC_LIST_MAX_JOBS,
  StaticListStore,
  parseEntries,
  type StaticListEntry,
} from '../../src/integration/cvat/runtime/static-list-store';

function memory(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const entry = (id: number, savedAt = id): StaticListEntry => ({
  clientID: id,
  serverID: null,
  label: 'car',
  clearFrame: 3,
  box: [1, 2, 3, 0, 0, 0.5, 4, 2, 1.5],
  via: null,
  hops: 0,
  savedAt,
});

describe('StaticListStore', () => {
  it('round-trips entries per job', () => {
    const storage = memory();
    const store = new StaticListStore(storage, () => 100);
    expect(store.save('7', [entry(1), entry(2)])).toBe(true);
    expect(store.save('8', [entry(9)])).toBe(true);
    expect(store.load('7')).toEqual([entry(1), entry(2)]);
    expect(store.load('8').map((e) => e.clientID)).toEqual([9]);
    store.clear('7');
    expect(store.load('7')).toEqual([]);
  });

  it('never throws on corrupt data and keeps only valid entries', () => {
    const storage = memory();
    const store = new StaticListStore(storage);
    for (const raw of ['{', 'null', '42', '{"entries":5}']) {
      storage.setItem('meow.staticList.v1.7', raw);
      expect(store.load('7')).toEqual([]);
    }
    const bad = [
      { ...entry(1), box: [1, 2, 3, 0, 0, 0, 4, 2] },
      { ...entry(2), box: [1, 2, 3, 0, 0, 0, 4, NaN, 1] },
      { ...entry(3), clearFrame: -1 },
      { ...entry(4), via: 'x' },
      entry(5),
    ];
    storage.setItem('meow.staticList.v1.7', JSON.stringify({ entries: bad }));
    expect(store.load('7').map((e) => e.clientID)).toEqual([5]);
  });

  it('keeps the last duplicate and caps entries and jobs', () => {
    expect(parseEntries([entry(1, 1), { ...entry(1, 2), clearFrame: 9 }])[0]!.clearFrame).toBe(9);
    const storage = memory();
    let now = 0;
    const store = new StaticListStore(storage, () => ++now);
    const many = Array.from({ length: STATIC_LIST_MAX_ENTRIES + 1 }, (_, i) => entry(i, i));
    store.save('1', many);
    const kept = store.load('1');
    expect(kept).toHaveLength(STATIC_LIST_MAX_ENTRIES);
    expect(kept.some((e) => e.clientID === 0)).toBe(false);
    for (let job = 2; job <= STATIC_LIST_MAX_JOBS + 1; job += 1)
      store.save(String(job), [entry(1)]);
    expect(storage.getItem('meow.staticList.v1.1')).toBeNull();
    expect(store.load(String(STATIC_LIST_MAX_JOBS + 1))).toHaveLength(1);
  });

  it('reports storage failures without throwing', () => {
    const storage = memory();
    storage.setItem = () => {
      throw new Error('QuotaExceeded');
    };
    expect(new StaticListStore(storage).save('7', [entry(1)])).toBe(false);
    expect(new StaticListStore(null).load('7')).toEqual([]);
    expect(new StaticListStore(null).save('7', [entry(1)])).toBe(false);
  });
});

describe('legacy and serverID entries', () => {
  it('reads entries saved without serverID as null and keeps numeric serverIDs', () => {
    const legacy = { ...entry(1) } as Record<string, unknown>;
    delete legacy.serverID;
    const parsed = parseEntries([
      legacy,
      { ...entry(2), serverID: 44 },
      { ...entry(3), serverID: 'x' },
    ]);
    expect(parsed.map((e) => [e.clientID, e.serverID])).toEqual([
      [1, null],
      [2, 44],
    ]);
  });
});
