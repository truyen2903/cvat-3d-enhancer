import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActiveObjectPanelHost } from '../../src/integration/cvat/runtime/active-object-panel-host';

const LABELS = [
  {
    id: 1,
    name: 'Car',
    attributes: [
      { id: 11, name: 'ride_state', mutable: true, inputType: 'select', values: ['a', 'b'] },
    ],
  },
  { id: 2, name: 'Truck', attributes: [] },
];

/** Sidebar card as CVAT renders it, with the React fiber chain CVAT's ObjectItem props live on. */
function mountCard(props: Record<string, unknown>) {
  document.body.innerHTML = `
    <div id="cvat-objects-sidebar-state-item-7" class="cvat-objects-sidebar-state-item">
      <span class="cvat-object-item-button-first-keyframe" style="opacity: 0.5; pointer-events: none;"></span>
      <span class="cvat-object-item-button-next-keyframe"></span>
      <span class="cvat-object-item-button-outside"></span>
      <span class="cvat-object-item-button-lock"></span>
      <span class="cvat-object-item-button-occluded"></span>
      <span class="cvat-object-item-button-hidden"></span>
      <span class="cvat-object-item-button-keyframe"></span>
      <span class="cvat-object-item-button-pinned"></span>
    </div>`;
  const card = document.getElementById('cvat-objects-sidebar-state-item-7')!;
  const state = {
    clientID: 7,
    shapeType: 'cuboid',
    objectType: 'track',
    label: LABELS[0],
    attributes: { 11: 'a' },
    lock: false,
    keyframe: true,
    hidden: false,
  };
  (card as unknown as Record<string, unknown>)['__reactFiber$test'] = {
    memoizedProps: { className: 'x' },
    return: {
      memoizedProps: { clientID: 7, labels: LABELS, ...props },
      return: { memoizedProps: { objectState: state }, return: null },
    },
  };
  return { card, state };
}

function makeHost() {
  return createActiveObjectPanelHost(document, {
    isEnabled: () => true,
    isIdle: () => true,
    getActiveClientID: () => 7,
    syncDimension: vi.fn(async (clientID, dimension) => ({
      clientID,
      dimension,
      targetValue: 0,
      syncedFrames: 3,
      skippedAttributeMismatchFrames: 0,
    })),
    afterWrite: async () => undefined,
    toast: vi.fn(),
  });
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('active object panel host (CVAT sidebar card)', () => {
  it('reads label, attributes, flags and which native controls are clickable', () => {
    mountCard({ changeLabel: vi.fn(), changeAttribute: vi.fn() });
    const info = makeHost().read(7)!;
    expect(info.labelId).toBe(1);
    expect(info.labels.map((l) => l.name)).toEqual(['Car', 'Truck']);
    expect(info.labels[0]!.attributes[0]).toMatchObject({
      id: 11,
      mutable: true,
      inputType: 'select',
    });
    expect(info.attributes).toEqual({ 11: 'a' });
    expect(info.controls['first-keyframe']).toEqual({ available: false, active: false });
    expect(info.controls['next-keyframe']).toEqual({ available: true, active: false });
    expect(info.controls['last-keyframe'].available).toBe(false);
    expect(info.controls.keyframe).toEqual({ available: true, active: true });
    expect(info.canChangeLabel && info.canChangeAttributes).toBe(true);
    expect(makeHost().read(8)).toBeNull();
  });

  it('clicks the native control on the card and refuses disabled or missing ones', () => {
    const { card } = mountCard({});
    const hidden = vi.fn();
    card.querySelector('.cvat-object-item-button-hidden')!.addEventListener('click', hidden);
    const host = makeHost();
    expect(host.clickNative(7, 'hidden')).toBe(true);
    expect(hidden).toHaveBeenCalledOnce();
    expect(host.clickNative(7, 'first-keyframe')).toBe(false);
    expect(host.clickNative(7, 'last-keyframe')).toBe(false);
  });

  it("uses CVAT's own changeLabel / changeAttribute handlers of the card", async () => {
    const changeLabel = vi.fn();
    const changeAttribute = vi.fn();
    mountCard({ changeLabel, changeAttribute });
    const host = makeHost();
    expect(await host.setLabel(7, 2)).toBe(true);
    expect(changeLabel).toHaveBeenCalledWith(LABELS[1]);
    expect(await host.setLabel(7, 99)).toBe(false);
    expect(await host.setAttribute(7, 11, 'b')).toBe(true);
    expect(changeAttribute).toHaveBeenCalledWith(11, 'b');
  });

  it('falls back to updateState when the card has no change handlers', async () => {
    const updateState = vi.fn();
    const { state } = mountCard({ updateState });
    const host = makeHost();
    expect(await host.setLabel(7, 2)).toBe(true);
    expect(state.label).toBe(LABELS[1]);
    expect(await host.setAttribute(7, 11, 'b')).toBe(true);
    expect(updateState).toHaveBeenCalledTimes(2);
    expect(updateState).toHaveBeenLastCalledWith(state);
  });

  it('runs 180° on this frame or the whole track through the Meow dimension sync', async () => {
    mountCard({});
    const host = makeHost();
    const frame = await host.runMeow(7, { kind: 'dimension', key: 'FLIP_180', wholeTrack: false });
    const track = await host.runMeow(7, { kind: 'dimension', key: 'FLIP_180', wholeTrack: true });
    expect(frame).toEqual({ ok: true, message: '#7: lật 180°: 3 frame' });
    expect(track).toEqual({ ok: true, message: '#7: lật 180°: 3 frame (toàn track)' });
  });
});
