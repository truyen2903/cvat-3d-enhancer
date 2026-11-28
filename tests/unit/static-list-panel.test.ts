import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  StaticListPanel,
  type StaticListPanelHost,
} from '../../src/integration/cvat/runtime/static-list-panel';
import {
  StaticListStore,
  type StaticListEntry,
} from '../../src/integration/cvat/runtime/static-list-store';

const entry = (id: number, extra: Partial<StaticListEntry> = {}): StaticListEntry => ({
  clientID: id,
  serverID: null,
  label: 'car',
  clearFrame: 3,
  box: [1, 2, 3, 0, 0, 0, 4, 2, 1.5],
  via: null,
  hops: 0,
  savedAt: id,
  ...extra,
});

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

function setup() {
  document.body.innerHTML = '<div class="cvat-canvas3d-perspective"><canvas></canvas></div>';
  const store = new StaticListStore(memoryStorage());
  const state = { job: '7' as string | null, frame: 5, active: 1 as number | null };
  type FrameState = { clientID: number; serverID?: number; outside?: boolean };
  let present: (states: FrameState[]) => void = () => undefined;
  const host = {
    getJobId: vi.fn(() => state.job),
    getFrame: vi.fn(() => state.frame),
    getActiveClientID: vi.fn(() => state.active),
    listFrame: vi.fn(() => new Promise<FrameState[] | null>((resolve) => (present = resolve))),
    activate: vi.fn(),
    runAlign: vi.fn(async () => undefined),
    selectAll: vi.fn(),
    toast: vi.fn(),
  } satisfies StaticListPanelHost;
  const panel = new StaticListPanel(document, store, host);
  return {
    panel,
    host,
    store,
    state,
    resolvePresent: (ids: number[]) => present(ids.map((clientID) => ({ clientID }))),
    resolveStates: (states: FrameState[]) => present(states),
    /** Resolver of the latest presence request, captured now. */
    takeResolver: () => {
      const resolve = present;
      return (ids: number[]) => resolve(ids.map((clientID) => ({ clientID })));
    },
  };
}

const root = () => document.querySelector<HTMLElement>('.meow-static-list');
const rows = () => [...document.querySelectorAll<HTMLElement>('.meow-static-list-row')];
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`.meow-static-list button[aria-label="${label}"]`);

afterEach(() => {
  document.body.innerHTML = '';
});

describe('StaticListPanel', () => {
  it('stays hidden without a list and renders one row per entry', () => {
    const { panel } = setup();
    panel.contextChanged(5, 1);
    expect(root()).toBeNull();
    panel.set([
      entry(1),
      entry(2, { via: 1, hops: 1, clearFrame: 8 }),
      entry(3, { via: 2, hops: 2 }),
    ]);
    expect(root()!.textContent).toContain('Đứng yên · 3 vật');
    expect(rows().map((r) => r.querySelector('.meow-static-list-id')!.textContent)).toEqual([
      '#1',
      '#2',
      '#3',
    ]);
    expect(rows()[1]!.textContent).toContain('rõ: frame 8');
    expect(rows()[0]!.textContent).toContain('gốc');
    expect(rows()[1]!.textContent).toContain('qua #1');
    expect(rows()[2]!.querySelector('.meow-static-list-warn')).not.toBeNull();
    expect(rows()[1]!.querySelector('.meow-static-list-warn')).toBeNull();
    expect(rows()[0]!.getAttribute('aria-current')).toBe('true');
  });

  it('persists a list created before the first Redux update', () => {
    const { panel, store } = setup();
    panel.set([entry(1)]);
    expect(store.load('7').map((e) => e.clientID)).toEqual([1]);
    panel.contextChanged(5, 1);
    expect(panel.get().map((e) => e.clientID)).toEqual([1]);
  });

  it('persists per job and reloads when the job changes', () => {
    const { panel, store, state } = setup();
    panel.contextChanged(5, 1);
    panel.set([entry(1)]);
    expect(store.load('7')).toHaveLength(1);
    state.job = '8';
    panel.contextChanged(5, 1);
    expect(panel.get()).toEqual([]);
    expect(root()).toBeNull();
    state.job = '7';
    panel.contextChanged(5, 1);
    expect(panel.get().map((e) => e.clientID)).toEqual([1]);
    expect(store.load('8')).toEqual([]);
  });

  it('activates, removes and aligns from the panel', async () => {
    const { panel, host, store, state } = setup();
    panel.contextChanged(5, 1);
    panel.set([entry(1), entry(2)]);
    button('Làm mốc #2')!.click();
    expect(host.activate).toHaveBeenCalledWith(2);
    button('Căn theo mốc')!.click();
    expect(host.runAlign).toHaveBeenCalledTimes(1);
    state.active = 9;
    panel.contextChanged(5, 9);
    expect(button('Căn theo mốc')!.disabled).toBe(true);
    expect(button('Căn theo mốc')!.title).toContain('mốc');
    button('Bỏ #2 khỏi danh sách')!.click();
    expect(panel.get().map((e) => e.clientID)).toEqual([1]);
    expect(store.load('7').map((e) => e.clientID)).toEqual([1]);
    expect(host.toast).toHaveBeenLastCalledWith(expect.stringContaining('Đã bỏ #2'), 'info');
    button('Chọn cả danh sách')!.click();
    expect(host.selectAll).toHaveBeenCalledWith([1]);
  });

  it('asks for confirmation inside the panel before clearing', () => {
    const { panel, store } = setup();
    panel.contextChanged(5, 1);
    panel.set([entry(1)]);
    const confirmSpy = vi.spyOn(window, 'confirm');
    button('Xoá hết danh sách')!.click();
    expect(panel.get()).toHaveLength(1);
    button('Huỷ xoá')!.click();
    expect(panel.get()).toHaveLength(1);
    button('Xoá hết danh sách')!.click();
    button('Xác nhận xoá hết')!.click();
    expect(panel.get()).toEqual([]);
    expect(store.load('7')).toEqual([]);
    expect(root()).toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('shows presence for the current frame and ignores stale answers', async () => {
    const { panel, state, resolvePresent, takeResolver } = setup();
    panel.contextChanged(5, 1);
    panel.set([entry(1), entry(2)]);
    panel.contextChanged(5, 1);
    resolvePresent([1]);
    await Promise.resolve();
    await Promise.resolve();
    expect(rows().map((r) => r.dataset.present)).toEqual(['true', 'false']);
    state.frame = 6;
    panel.contextChanged(6, 1);
    const stale = takeResolver();
    state.frame = 7;
    panel.contextChanged(7, 1);
    stale([2]);
    await Promise.resolve();
    await Promise.resolve();
    expect(rows().map((r) => r.dataset.present)).toEqual(['true', 'false']);
    resolvePresent([2]);
    await Promise.resolve();
    await Promise.resolve();
    expect(rows().map((r) => r.dataset.present)).toEqual(['false', 'true']);
  });

  it('re-binds stale clientIDs by serverID before the anchor button is used', async () => {
    const { panel, host, store, resolveStates } = setup();
    store.save('7', [entry(15, { serverID: 900 }), entry(16, { serverID: 901 })]);
    panel.contextChanged(5, 1);
    resolveStates([
      { clientID: 3, serverID: 900 },
      { clientID: 4, serverID: 901, outside: true },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    expect(panel.get().map((e) => e.clientID)).toEqual([3, 4]);
    expect(store.load('7').map((e) => e.clientID)).toEqual([3, 4]);
    expect(rows().map((r) => r.dataset.present)).toEqual(['true', 'false']);
    button('Làm mốc #3')!.click();
    expect(host.activate).toHaveBeenCalledWith(3);
  });

  it('collapses, uses real buttons and cleans up on dispose', () => {
    const { panel } = setup();
    panel.contextChanged(5, 1);
    panel.set([entry(1)]);
    const all = [...root()!.querySelectorAll('button')];
    expect(all.length).toBeGreaterThan(3);
    expect(all.every((b) => b.type === 'button' && !!b.getAttribute('aria-label'))).toBe(true);
    button('Thu gọn')!.click();
    expect(rows()).toHaveLength(0);
    button('Mở rộng')!.click();
    expect(rows()).toHaveLength(1);
    panel.dispose();
    expect(root()).toBeNull();
    panel.set([entry(1), entry(2)]);
    expect(root()).toBeNull();
  });
});
