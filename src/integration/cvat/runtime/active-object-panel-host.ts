/**
 * Host for the active-object panel backed by the object's CVAT sidebar card: native controls are
 * clicked on the card itself and label / attribute changes go through the handlers CVAT passes to
 * that card, so every edit takes CVAT's own path (history, Redux, sidebar). Meow track tools reuse
 * the same functions as the card's Meow buttons.
 */
import type {
  ActiveObjectInfo,
  ActiveObjectPanelHost,
  NativeControl,
  NativeControlState,
  PanelLabel,
  PanelMeowAction,
} from './active-object-panel';
import type { MeowToastKind } from './meow-toast';
import type { CuboidDimensionKey, DimensionSyncResult } from './pre-render-enhancer';
import {
  resolveSidebarObjectControls,
  sidebarHasRideState,
  sidebarYawRangeOptions,
  syncSidebarMutableAttribute,
  syncSidebarRideState,
  type SidebarLabelLike,
} from './sidebar-enhancements';

const NATIVE_SELECTORS: Readonly<Record<NativeControl, string>> = {
  'first-keyframe': '.cvat-object-item-button-first-keyframe',
  'prev-keyframe': '.cvat-object-item-button-prev-keyframe',
  'next-keyframe': '.cvat-object-item-button-next-keyframe',
  'last-keyframe': '.cvat-object-item-button-last-keyframe',
  outside: '.cvat-object-item-button-outside',
  lock: '.cvat-object-item-button-lock',
  occluded: '.cvat-object-item-button-occluded',
  hidden: '.cvat-object-item-button-hidden',
  keyframe: '.cvat-object-item-button-keyframe',
  pinned: '.cvat-object-item-button-pinned',
};
const FLAG_OF: Partial<
  Record<NativeControl, 'outside' | 'lock' | 'occluded' | 'hidden' | 'keyframe' | 'pinned'>
> = {
  outside: 'outside',
  lock: 'lock',
  occluded: 'occluded',
  hidden: 'hidden',
  keyframe: 'keyframe',
  pinned: 'pinned',
};

export interface ActiveObjectPanelDeps {
  readonly isEnabled: () => boolean;
  readonly isIdle: () => boolean;
  readonly getActiveClientID: () => number | null;
  readonly syncDimension: (
    clientID: number,
    key: CuboidDimensionKey,
    wholeTrack: boolean,
    yawRange?: readonly [number, number]
  ) => Promise<DimensionSyncResult>;
  /** Redux refresh after Meow's direct cvat-core writes (ride_state, attributes). */
  readonly afterWrite: () => Promise<void>;
  readonly toast: (message: string, kind: MeowToastKind) => void;
}

function nativeElement(card: Element, control: NativeControl): HTMLElement | null {
  return card.querySelector<HTMLElement>(NATIVE_SELECTORS[control]);
}

function isClickable(el: HTMLElement | null): el is HTMLElement {
  return (
    !!el &&
    el.style.pointerEvents !== 'none' &&
    el.getAttribute('aria-disabled') !== 'true' &&
    !el.closest('[aria-disabled="true"], .ant-btn-disabled')
  );
}

function toPanelLabel(label: SidebarLabelLike): PanelLabel {
  return {
    id: label.id,
    name: label.name,
    attributes: (label.attributes ?? []).map((attribute) => ({
      id: attribute.id,
      name: attribute.name,
      mutable: attribute.mutable,
      inputType: attribute.inputType ?? attribute.input_type ?? 'text',
      values: [...(attribute.values ?? [])],
    })),
  };
}

const DIMENSION_NAMES: Readonly<Record<CuboidDimensionKey, string>> = {
  H: 'đồng bộ H',
  W: 'đồng bộ W',
  L: 'đồng bộ L',
  FLIP_180: 'lật 180°',
  SWAP_LW: 'đổi L↔W',
  YAW_INTERPOLATE: 'nội suy yaw',
};

export function createActiveObjectPanelHost(
  doc: Document,
  deps: ActiveObjectPanelDeps
): ActiveObjectPanelHost {
  return {
    isEnabled: deps.isEnabled,
    isIdle: deps.isIdle,
    getActiveClientID: deps.getActiveClientID,
    toast: deps.toast,
    read: (clientID): ActiveObjectInfo | null => {
      const controls = resolveSidebarObjectControls(doc, clientID);
      if (!controls) return null;
      const { card, state } = controls;
      const labels = controls.labels.map(toPanelLabel);
      if (state.label?.id !== undefined && !labels.some((l) => l.id === state.label!.id))
        labels.unshift(
          toPanelLabel({
            id: state.label.id,
            name: state.label.name ?? String(state.label.id),
            attributes: state.label.attributes,
          })
        );
      const flags = state as Record<string, unknown>;
      const native = {} as Record<NativeControl, NativeControlState>;
      for (const control of Object.keys(NATIVE_SELECTORS) as NativeControl[]) {
        const flag = FLAG_OF[control];
        native[control] = {
          available: isClickable(nativeElement(card, control)),
          active: flag ? flags[flag] === true : false,
        };
      }
      const attributes: Record<number, string> = {};
      for (const [key, value] of Object.entries(state.attributes ?? {}))
        if (typeof value === 'string') attributes[Number(key)] = value;
      return {
        clientID,
        objectType: state.objectType ?? 'shape',
        labelId: state.label?.id ?? null,
        labels,
        attributes,
        lock: state.lock === true,
        controls: native,
        canChangeLabel: controls.changeLabel !== null && controls.labels.length > 0,
        canChangeAttributes: controls.changeAttribute !== null,
        hasRideState: state.objectType === 'track' && sidebarHasRideState(doc, clientID, card),
      };
    },
    clickNative: (clientID, control) => {
      const card = resolveSidebarObjectControls(doc, clientID)?.card;
      const el = card ? nativeElement(card, control) : null;
      if (!isClickable(el)) return false;
      el.click();
      return true;
    },
    setLabel: (clientID, labelId) =>
      resolveSidebarObjectControls(doc, clientID)?.changeLabel?.(labelId) ?? false,
    setAttribute: (clientID, attributeId, value) =>
      resolveSidebarObjectControls(doc, clientID)?.changeAttribute?.(attributeId, value) ?? false,
    yawRangeOptions: (clientID) => {
      try {
        return sidebarYawRangeOptions(doc, clientID);
      } catch {
        return null;
      }
    },
    runMeow: async (clientID, action: PanelMeowAction) => {
      if (action.kind === 'ride-state') {
        const result = await syncSidebarRideState(doc, clientID);
        if (result.updatedKeyframes > 0) await deps.afterWrite();
        return {
          ok: result.updatedKeyframes > 0,
          message: `#${clientID}: ride_state = ${result.targetValue} · ${result.updatedKeyframes}/${result.totalKeyframes} keyframe`,
        };
      }
      if (action.kind === 'track-attribute') {
        const result = await syncSidebarMutableAttribute(doc, clientID, action.attributeId);
        if (result.updatedKeyframes > 0) await deps.afterWrite();
        return {
          ok: result.updatedKeyframes > 0,
          message: `#${clientID}: thuộc tính = ${result.targetValue} · ${result.updatedKeyframes}/${result.totalKeyframes} keyframe`,
        };
      }
      const result = await deps.syncDimension(
        clientID,
        action.key,
        action.wholeTrack,
        action.yawRange
      );
      const name = DIMENSION_NAMES[action.key];
      if (result.syncedFrames === 0)
        return { ok: false, message: `#${clientID}: ${name}: 0 frame thay đổi` };
      const scope = action.wholeTrack ? ' (toàn track)' : '';
      return {
        ok: true,
        message: `#${clientID}: ${name}: ${result.syncedFrames} frame${scope}${
          result.skippedAttributeMismatchFrames
            ? `; bỏ ${result.skippedAttributeMismatchFrames} khác thuộc tính`
            : ''
        }`,
      };
    },
  };
}
