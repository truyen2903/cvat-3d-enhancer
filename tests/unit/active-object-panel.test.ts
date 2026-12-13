import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ActiveObjectPanel,
  PANEL_ID,
  type ActiveObjectInfo,
  type ActiveObjectPanelHost,
  type NativeControl,
} from '../../src/integration/cvat/runtime/active-object-panel';

const CONTROLS: NativeControl[] = [
  'first-keyframe',
  'prev-keyframe',
  'next-keyframe',
  'last-keyframe',
  'outside',
  'lock',
  'occluded',
  'hidden',
  'keyframe',
  'pinned',
];

function info(overrides: Partial<ActiveObjectInfo> = {}): ActiveObjectInfo {
  const controls = Object.fromEntries(
    CONTROLS.map((c) => [c, { available: c !== 'first-keyframe', active: c === 'keyframe' }])
  ) as ActiveObjectInfo['controls'];
  return {
    clientID: 7,
    objectType: 'track',
    labelId: 1,
    labels: [
      {
        id: 1,
        name: 'Car',
        attributes: [
          { id: 11, name: 'ride_state', inputType: 'select', mutable: true, values: ['a', 'b'] },
          { id: 12, name: 'note', inputType: 'text', mutable: false, values: [] },
        ],
      },
      { id: 2, name: 'Truck', attributes: [] },
    ],
    attributes: { 11: 'a', 12: '' },
    lock: false,
    controls,
    canChangeLabel: true,
    canChangeAttributes: true,
    hasRideState: true,
    ...overrides,
  };
}

function setup(overrides: Partial<ActiveObjectPanelHost> = {}) {
  document.body.innerHTML =
    '<div class="cvat-canvas3d-perspective"><canvas></canvas></div><div class="outside"></div>';
  let current = info();
  let active: number | null = 7;
  const host: ActiveObjectPanelHost = {
    isEnabled: () => true,
    isIdle: () => true,
    getActiveClientID: () => active,
    read: vi.fn(() => current),
    clickNative: vi.fn(() => true),
    setLabel: vi.fn(() => true),
    setAttribute: vi.fn(() => true),
    runMeow: vi.fn(async () => ({ ok: true, message: 'xong' })),
    yawRangeOptions: () => ({ frames: [0, 5, 10], currentFrame: 6 }),
    toast: vi.fn(),
    ...overrides,
  };
  const panel = new ActiveObjectPanel(document, window, host);
  const canvas = document.querySelector('canvas')!;
  const rightClick = (init: MouseEventInit = {}, target: Element = canvas) => {
    target.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, button: 2, clientX: 50, clientY: 60, ...init })
    );
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: 50,
      clientY: 60,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  };
  const el = () => document.getElementById(PANEL_ID);
  const q = <T extends Element = HTMLButtonElement>(selector: string) =>
    el()!.querySelector<T>(selector as never)!;
  return {
    host,
    panel,
    rightClick,
    el,
    q,
    setInfo: (next: ActiveObjectInfo) => (current = next),
    setActive: (id: number | null) => (active = id),
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('active object panel', () => {
  it('opens on Shift+right-click over the main 3D canvas and leaves other right-clicks to CVAT', () => {
    const { panel, rightClick, el } = setup();
    expect(rightClick().defaultPrevented).toBe(false);
    expect(el()).toBeNull();
    expect(
      rightClick({ shiftKey: true }, document.querySelector('.outside')!).defaultPrevented
    ).toBe(false);
    const event = rightClick({ shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(el()?.getAttribute('aria-label')).toBe('Thao tác object #7');
    panel.dispose();
    expect(el()).toBeNull();
  });

  it('does not open after a right-button camera drag, while CVAT is busy or without an active object', () => {
    let idle = false;
    const { panel, rightClick, el, host, setActive } = setup({ isIdle: () => idle });
    expect(rightClick({ shiftKey: true }).defaultPrevented).toBe(false);
    idle = true;
    document
      .querySelector('canvas')!
      .dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 2, clientX: 0, clientY: 0 })
      );
    document.querySelector('canvas')!.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        shiftKey: true,
        clientX: 40,
        clientY: 0,
      })
    );
    expect(el()).toBeNull();
    setActive(null);
    rightClick({ shiftKey: true });
    expect(el()).toBeNull();
    expect(host.toast).toHaveBeenCalledWith(
      expect.stringContaining('Chưa có object active'),
      'info'
    );
    panel.dispose();
  });

  it('shows the native controls and routes them through CVAT', () => {
    const { panel, rightClick, q, host } = setup();
    rightClick({ shiftKey: true });
    expect(q('[data-control="first-keyframe"]').disabled).toBe(true);
    expect(q('[data-control="keyframe"]').getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-control="lock"]').getAttribute('aria-pressed')).toBe('false');
    q('[data-control="next-keyframe"]').click();
    q('[data-control="hidden"]').click();
    expect(host.clickNative).toHaveBeenNthCalledWith(1, 7, 'next-keyframe');
    expect(host.clickNative).toHaveBeenNthCalledWith(2, 7, 'hidden');
    panel.dispose();
  });

  it('offers separate this-frame and whole-track buttons for 180° and L↔W', async () => {
    const { panel, rightClick, q, host } = setup();
    rightClick({ shiftKey: true });
    q('[data-meow="FLIP_180:track"]').click();
    await vi.waitFor(() => expect(host.runMeow).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(q('[data-meow="FLIP_180:frame"]').disabled).toBe(false));
    q('[data-meow="FLIP_180:frame"]').click();
    await vi.waitFor(() => expect(host.runMeow).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(q('[data-meow="SWAP_LW:track"]').disabled).toBe(false));
    q('[data-meow="SWAP_LW:track"]').click();
    await vi.waitFor(() => expect(host.runMeow).toHaveBeenCalledTimes(3));
    expect(vi.mocked(host.runMeow).mock.calls.map((c) => c[1])).toEqual([
      { kind: 'dimension', key: 'FLIP_180', wholeTrack: true },
      { kind: 'dimension', key: 'FLIP_180', wholeTrack: false },
      { kind: 'dimension', key: 'SWAP_LW', wholeTrack: true },
    ]);
    expect(host.toast).toHaveBeenCalledWith(expect.stringContaining('đang'), 'loading');
    expect(host.toast).toHaveBeenCalledWith('xong', 'success');
    panel.dispose();
  });

  it('runs yaw interpolation over the chosen keyframe range and track-wide attributes', async () => {
    const { panel, rightClick, q, host } = setup();
    rightClick({ shiftKey: true });
    expect(q<HTMLSelectElement>('select[aria-label="Keyframe đầu"]').value).toBe('5');
    expect(q<HTMLSelectElement>('select[aria-label="Keyframe cuối"]').value).toBe('10');
    q('[data-meow="YAW_INTERPOLATE:range"]').click();
    await vi.waitFor(() =>
      expect(host.runMeow).toHaveBeenLastCalledWith(7, {
        kind: 'dimension',
        key: 'YAW_INTERPOLATE',
        wholeTrack: false,
        yawRange: [5, 10],
      })
    );
    await vi.waitFor(() => expect(q('[data-meow="ATTRIBUTES"]').disabled).toBe(false));
    q('[data-meow="ATTRIBUTES"]').click();
    await vi.waitFor(() =>
      expect(host.runMeow).toHaveBeenLastCalledWith(7, { kind: 'track-attribute', attributeId: 11 })
    );
    panel.dispose();
  });

  it('changes label and attributes through the host', async () => {
    const { panel, rightClick, q, host } = setup();
    rightClick({ shiftKey: true });
    const label = q<HTMLSelectElement>('select[data-field="label"]');
    expect(label.value).toBe('1');
    label.value = '2';
    label.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.setLabel).toHaveBeenCalledWith(7, 2));
    const ride = q<HTMLSelectElement>('select[data-attribute="11"]');
    ride.value = 'b';
    ride.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.setAttribute).toHaveBeenCalledWith(7, 11, 'b'));
    const note = q<HTMLInputElement>('input[data-attribute="12"]');
    note.value = 'xe đỗ';
    note.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.setAttribute).toHaveBeenCalledWith(7, 12, 'xe đỗ'));
    panel.dispose();
  });

  it('disables edits on a locked object but keeps the native lock toggle', () => {
    const { panel, rightClick, q, setInfo } = setup();
    setInfo(info({ lock: true }));
    rightClick({ shiftKey: true });
    expect(q('[data-meow="FLIP_180:track"]').disabled).toBe(true);
    expect(q<HTMLSelectElement>('select[data-field="label"]').disabled).toBe(true);
    expect(q<HTMLSelectElement>('select[data-attribute="11"]').disabled).toBe(true);
    expect(q('[data-control="lock"]').disabled).toBe(false);
    panel.dispose();
  });

  it('closes with Esc, a click outside, or when another object becomes active', () => {
    const { panel, rightClick, el, setActive } = setup();
    rightClick({ shiftKey: true });
    el()!
      .querySelector('button')!
      .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(el()).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(el()).toBeNull();
    rightClick({ shiftKey: true });
    document
      .querySelector('.outside')!
      .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(el()).toBeNull();
    rightClick({ shiftKey: true });
    setActive(8);
    panel.refresh();
    expect(el()).toBeNull();
    panel.dispose();
  });

  it('re-renders when the object changes, e.g. after a native toggle', () => {
    const { panel, rightClick, q, setInfo } = setup();
    rightClick({ shiftKey: true });
    expect(q('[data-control="lock"]').getAttribute('aria-pressed')).toBe('false');
    const locked = info({ lock: true });
    setInfo({
      ...locked,
      controls: { ...locked.controls, lock: { available: true, active: true } },
    });
    panel.refresh();
    expect(q('[data-control="lock"]').getAttribute('aria-pressed')).toBe('true');
    panel.dispose();
  });
});
