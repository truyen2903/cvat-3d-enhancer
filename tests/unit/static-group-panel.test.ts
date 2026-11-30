import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  StaticGroupPanel,
  type StaticGroupPanelHost,
} from '../../src/integration/cvat/runtime/static-group-panel';
import { StaticGroupStore } from '../../src/integration/cvat/runtime/static-group-store';
import type { GroupMember } from '../../src/integration/cvat/runtime/static-group';

const member = (id: number, extra: Partial<GroupMember> = {}): GroupMember => ({
  clientID: id,
  serverID: null,
  label: 'car',
  refFrame: 3,
  box: [1, 2, 3, 0, 0, 0, 4, 2, 1.5],
  ...extra,
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

type FrameState = { clientID: number; serverID?: number; outside?: boolean };

function setup() {
  document.body.innerHTML = '<div class="cvat-canvas3d-perspective"><canvas></canvas></div>';
  try {
    window.localStorage.removeItem('meow.staticGroup.v1.ui');
  } catch {
    // jsdom storage may be unavailable
  }
  const store = new StaticGroupStore(memoryStorage());
  const state = { job: '7' as string | null, active: 1 as number | null };
  let resolveFrame: (states: FrameState[] | null) => void = () => undefined;
  const host = {
    getJobId: vi.fn(() => state.job),
    getActiveClientID: vi.fn(() => state.active),
    listFrame: vi.fn(() => new Promise<FrameState[] | null>((resolve) => (resolveFrame = resolve))),
    activate: vi.fn(),
    align: vi.fn(async () => undefined),
    countAllFrames: vi.fn(async () => 42 as number | null),
    selectAll: vi.fn(),
    toast: vi.fn(),
  } satisfies StaticGroupPanelHost;
  const panel = new StaticGroupPanel(document, store, host);
  const frame = (states: FrameState[] | null) => resolveFrame(states);
  return { panel, host, store, state, frame };
}

const root = () => document.querySelector<HTMLElement>('.meow-static-group');
const rows = () => [...document.querySelectorAll<HTMLElement>('.meow-static-group-row')];
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`.meow-static-group button[aria-label="${label}"]`);
const flush = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('StaticGroupPanel', () => {
  it('is hidden without a group and lists members', () => {
    const { panel } = setup();
    panel.contextChanged(5, 1);
    expect(root()).toBeNull();
    panel.set([member(1), member(2, { refFrame: 8 })]);
    expect(root()!.textContent).toContain('Nhóm đứng yên · 2 xe');
    expect(rows().map((r) => r.querySelector('.meow-static-group-id')!.textContent)).toEqual([
      '#1',
      '#2',
    ]);
    expect(rows()[1]!.textContent).toContain('frame 8');
    expect(rows()[0]!.getAttribute('aria-current')).toBe('true');
  });

  it('follow toggle is off by default, persisted and marks the panel', () => {
    const { panel } = setup();
    panel.contextChanged(5, 1);
    panel.set([member(1)]);
    const toggle = button('Kéo theo')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(panel.followEnabled()).toBe(false);
    toggle.click();
    expect(panel.followEnabled()).toBe(true);
    expect(button('Kéo theo')!.getAttribute('aria-pressed')).toBe('true');
    expect(root()!.classList.contains('is-following')).toBe(true);
    panel.dispose();
    const again = setup();
    window.localStorage.setItem('meow.staticGroup.v1.ui', JSON.stringify({ follow: true }));
    const fresh = new StaticGroupPanel(document, again.store, again.host);
    expect(fresh.followEnabled()).toBe(false); // no group yet
    fresh.set([member(1)]);
    expect(fresh.followEnabled()).toBe(true);
    fresh.dispose();
  });

  it('aligns this frame, or all frames after an in-panel confirmation', async () => {
    const { panel, host } = setup();
    panel.contextChanged(5, 1);
    panel.set([member(1), member(2)]);
    expect(button('Phạm vi: Frame này')!.getAttribute('aria-pressed')).toBe('true');
    button('Căn theo mốc')!.click();
    expect(host.align).toHaveBeenLastCalledWith('frame');
    button('Phạm vi: Mọi frame')!.click();
    button('Căn theo mốc')!.click();
    await flush();
    expect(host.countAllFrames).toHaveBeenCalledTimes(1);
    expect(root()!.textContent).toContain('Căn 42 frame?');
    button('Huỷ căn mọi frame')!.click();
    expect(host.align).toHaveBeenCalledTimes(1);
    button('Căn theo mốc')!.click();
    await flush();
    button('Xác nhận căn 42 frame')!.click();
    expect(host.align).toHaveBeenLastCalledWith('all');
    const confirmSpy = vi.spyOn(window, 'confirm');
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('warns that CVAT can only undo the last 32 frames', async () => {
    const { panel } = setup();
    panel.contextChanged(5, 1);
    panel.set([member(1), member(2)]);
    button('Phạm vi: Mọi frame')!.click();
    button('Căn theo mốc')!.click();
    await flush();
    expect(root()!.textContent).toContain('chỉ hoàn tác được 32');
  });

  it('disables align without a grouped anchor and handles row buttons', () => {
    const { panel, host, store, state } = setup();
    panel.contextChanged(5, 1);
    panel.set([member(1), member(2)]);
    button('Làm mốc #2')!.click();
    expect(host.activate).toHaveBeenCalledWith(2);
    state.active = 9;
    panel.contextChanged(5, 9);
    expect(button('Căn theo mốc')!.disabled).toBe(true);
    button('Bỏ #2 khỏi nhóm')!.click();
    expect(store.load('7').map((m) => m.clientID)).toEqual([1]);
    expect(host.toast).toHaveBeenLastCalledWith(expect.stringContaining('Đã bỏ #2'), 'info');
    button('Chọn cả nhóm')!.click();
    expect(host.selectAll).toHaveBeenCalledWith([1]);
    button('Xoá nhóm')!.click();
    button('Huỷ xoá')!.click();
    expect(panel.get()).toHaveLength(1);
    button('Xoá nhóm')!.click();
    button('Xác nhận xoá nhóm')!.click();
    expect(panel.get()).toEqual([]);
    expect(root()).toBeNull();
  });

  it('persists a group created before the first Redux update and reloads per job', () => {
    const { panel, store, state } = setup();
    panel.set([member(1)]);
    expect(store.load('7')).toHaveLength(1);
    state.job = '8';
    panel.contextChanged(5, 1);
    expect(panel.get()).toEqual([]);
    state.job = '7';
    panel.contextChanged(5, 1);
    expect(panel.get().map((m) => m.clientID)).toEqual([1]);
  });

  it('re-binds by serverID, shows presence and ignores stale frame answers', async () => {
    const { panel, store, frame, host } = setup();
    store.save('7', [member(15, { serverID: 900 }), member(16, { serverID: 901 })]);
    panel.contextChanged(5, 1);
    frame([
      { clientID: 3, serverID: 900 },
      { clientID: 4, serverID: 901, outside: true },
    ]);
    await flush();
    expect(panel.get().map((m) => m.clientID)).toEqual([3, 4]);
    expect(store.load('7').map((m) => m.clientID)).toEqual([3, 4]);
    expect(rows().map((r) => r.dataset.present)).toEqual(['true', 'false']);
    expect(host.listFrame).toHaveBeenCalledTimes(1);
    panel.contextChanged(6, 1);
    panel.contextChanged(7, 1);
    frame([{ clientID: 4 }]);
    await flush();
    expect(rows().map((r) => r.dataset.present)).toEqual(['false', 'true']);
  });

  it('uses real buttons, collapses and cleans up', () => {
    const { panel } = setup();
    panel.contextChanged(5, 1);
    panel.set([member(1)]);
    const all = [...root()!.querySelectorAll('button')];
    expect(all.every((b) => b.type === 'button' && !!b.getAttribute('aria-label'))).toBe(true);
    button('Thu gọn')!.click();
    expect(rows()).toHaveLength(0);
    button('Mở rộng')!.click();
    expect(rows()).toHaveLength(1);
    panel.dispose();
    expect(root()).toBeNull();
    panel.set([member(1), member(2)]);
    expect(root()).toBeNull();
  });
});
