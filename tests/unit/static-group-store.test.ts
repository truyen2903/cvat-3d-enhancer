import { describe, expect, it } from 'vitest';
import {
  STATIC_GROUP_MAX_JOBS,
  STATIC_GROUP_MAX_MEMBERS,
  StaticGroupStore,
  parseMembers,
} from '../../src/integration/cvat/runtime/static-group-store';
import type { GroupMember } from '../../src/integration/cvat/runtime/static-group';

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const member = (id: number, extra: Partial<GroupMember> = {}): GroupMember => ({
  clientID: id,
  serverID: null,
  label: 'car',
  refFrame: 3,
  box: [1, 2, 3, 0, 0, 0.5, 4, 2, 1.5],
  ...extra,
});

describe('StaticGroupStore', () => {
  it('round-trips per job and clears', () => {
    const store = new StaticGroupStore(memory());
    expect(store.save('7', [member(1), member(2, { serverID: 44 })])).toBe(true);
    store.save('8', [member(9)]);
    expect(store.load('7')).toEqual([member(1), member(2, { serverID: 44 })]);
    expect(store.load('8').map((m) => m.clientID)).toEqual([9]);
    store.clear('7');
    expect(store.load('7')).toEqual([]);
  });

  it('drops broken members and never throws', () => {
    const storage = memory();
    const store = new StaticGroupStore(storage);
    for (const raw of ['{', 'null', '42', '{"members":5}']) {
      storage.setItem('meow.staticGroup.v1.7', raw);
      expect(store.load('7')).toEqual([]);
    }
    storage.setItem(
      'meow.staticGroup.v1.7',
      JSON.stringify({
        members: [
          { ...member(1), box: [1, 2, 3, 0, 0, 0, 4, 2] },
          { ...member(2), box: [1, 2, 3, 0, 0, 0, 4, NaN, 1] },
          { ...member(3), refFrame: -1 },
          { ...member(4), serverID: 'x' },
          { ...member(5), label: 'x'.repeat(201) },
          member(6),
          { ...member(6), refFrame: 9 },
        ],
      })
    );
    expect(store.load('7').map((m) => [m.clientID, m.refFrame])).toEqual([[6, 9]]);
    expect(parseMembers('nope')).toEqual([]);
  });

  it('caps members and jobs', () => {
    const storage = memory();
    let now = 0;
    const store = new StaticGroupStore(storage, () => ++now);
    store.save(
      '1',
      Array.from({ length: STATIC_GROUP_MAX_MEMBERS + 5 }, (_, i) => member(i))
    );
    expect(store.load('1')).toHaveLength(STATIC_GROUP_MAX_MEMBERS);
    for (let job = 2; job <= STATIC_GROUP_MAX_JOBS + 1; job += 1)
      store.save(String(job), [member(1)]);
    expect(storage.getItem('meow.staticGroup.v1.1')).toBeNull();
  });

  it('reports storage failures and purges the legacy static lists only', () => {
    const storage = memory();
    storage.setItem = () => {
      throw new Error('QuotaExceeded');
    };
    expect(new StaticGroupStore(storage).save('7', [member(1)])).toBe(false);
    expect(new StaticGroupStore(null).load('7')).toEqual([]);
    const legacy = memory();
    legacy.setItem('meow.staticList.v1.7', '{}');
    legacy.setItem('meow.staticList.v1.index', '[]');
    legacy.setItem('meow.staticList.v1.ui', 'open');
    legacy.setItem('meow.staticGroup.v1.7', '{}');
    legacy.setItem('cvat3dEnhancerSettings', '{}');
    StaticGroupStore.purgeLegacy(legacy);
    expect([...legacy.data.keys()].sort()).toEqual([
      'cvat3dEnhancerSettings',
      'meow.staticGroup.v1.7',
    ]);
    expect(() => StaticGroupStore.purgeLegacy(null)).not.toThrow();
  });
});
