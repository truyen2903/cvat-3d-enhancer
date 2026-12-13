/**
 * Shift+right-click on the main 3D canvas opens a floating panel for CVAT's active object: the
 * same native controls as its sidebar card (label, keyframe navigation, outside / lock / occluded
 * / hidden / keyframe / pinned, attribute details) plus Meow's track tools, with explicit
 * "frame này" / "toàn track" buttons instead of Shift+click. Native controls go through CVAT's
 * own handlers (see the host), so history, Redux and the sidebar stay in sync.
 */
import type { CuboidDimensionKey } from './pre-render-enhancer';
import type { MeowToastKind } from './meow-toast';
import { decorateMeowSurface, ensureMeowStyle, registerMeowCleanup } from './meow-ui';

export const PANEL_ID = 'meow-active-object-panel';
const PANEL_CLASS = 'meow-selection-ui meow-object-panel';
const CANVAS_SELECTOR = '.cvat-canvas3d-perspective canvas';
const REFRESH_MS = 300;
const DRAG_TOLERANCE_PX = 5;

export type NativeControl =
  | 'first-keyframe'
  | 'prev-keyframe'
  | 'next-keyframe'
  | 'last-keyframe'
  | 'outside'
  | 'lock'
  | 'occluded'
  | 'hidden'
  | 'keyframe'
  | 'pinned';

export interface PanelAttribute {
  readonly id: number;
  readonly name: string;
  readonly inputType: string;
  readonly mutable: boolean;
  readonly values: readonly string[];
}

export interface PanelLabel {
  readonly id: number;
  readonly name: string;
  readonly attributes: readonly PanelAttribute[];
}

export interface NativeControlState {
  /** The control exists in the object's sidebar card and is clickable. */
  readonly available: boolean;
  /** The flag it toggles is set (outside, locked, …); false for navigation controls. */
  readonly active: boolean;
}

export interface ActiveObjectInfo {
  readonly clientID: number;
  readonly objectType: string;
  readonly labelId: number | null;
  readonly labels: readonly PanelLabel[];
  readonly attributes: Readonly<Record<number, string>>;
  readonly lock: boolean;
  readonly controls: Readonly<Record<NativeControl, NativeControlState>>;
  readonly canChangeLabel: boolean;
  readonly canChangeAttributes: boolean;
  readonly hasRideState: boolean;
}

export type PanelMeowAction =
  | {
      readonly kind: 'dimension';
      readonly key: CuboidDimensionKey;
      readonly wholeTrack: boolean;
      readonly yawRange?: readonly [number, number];
    }
  | { readonly kind: 'ride-state' }
  | { readonly kind: 'track-attribute'; readonly attributeId: number };

export interface ActiveObjectPanelHost {
  isEnabled: () => boolean;
  /** False while CVAT is drawing / grouping / merging / splitting. */
  isIdle: () => boolean;
  getActiveClientID: () => number | null;
  read: (clientID: number) => ActiveObjectInfo | null;
  clickNative: (clientID: number, control: NativeControl) => boolean;
  setLabel: (clientID: number, labelId: number) => Promise<boolean> | boolean;
  setAttribute: (
    clientID: number,
    attributeId: number,
    value: string
  ) => Promise<boolean> | boolean;
  runMeow: (clientID: number, action: PanelMeowAction) => Promise<{ ok: boolean; message: string }>;
  yawRangeOptions: (clientID: number) => { frames: readonly number[]; currentFrame: number } | null;
  toast: (message: string, kind: MeowToastKind) => void;
}

const NAV: readonly [NativeControl, string, string][] = [
  ['first-keyframe', '⏮', 'Keyframe đầu'],
  ['prev-keyframe', '◀', 'Keyframe trước'],
  ['next-keyframe', '▶', 'Keyframe sau'],
  ['last-keyframe', '⏭', 'Keyframe cuối'],
];
const FLAGS: readonly [NativeControl, string][] = [
  ['outside', 'Outside'],
  ['lock', 'Khóa'],
  ['occluded', 'Che khuất'],
  ['hidden', 'Ẩn'],
  ['keyframe', 'Keyframe'],
  ['pinned', 'Ghim'],
];

export class ActiveObjectPanel {
  private panel: HTMLElement | null = null;
  private clientID: number | null = null;
  private signature = '';
  private timer: number | undefined;
  private busy = false;
  private rightDown: { x: number; y: number } | null = null;
  private unregisterCleanup: (() => void) | null = null;
  private disposed = false;
  private static readonly EVENTS = ['mousedown', 'contextmenu', 'keydown', 'pointerdown'] as const;

  constructor(
    private readonly doc: Document,
    private readonly win: Window,
    private readonly host: ActiveObjectPanelHost
  ) {
    for (const type of ActiveObjectPanel.EVENTS)
      win.addEventListener(type, this.onEvent as EventListener, true);
  }

  public get isOpen(): boolean {
    return this.panel !== null;
  }

  public get element(): HTMLElement | null {
    return this.panel;
  }

  public dispose(): void {
    this.disposed = true;
    this.close();
    for (const type of ActiveObjectPanel.EVENTS)
      this.win.removeEventListener(type, this.onEvent as EventListener, true);
  }

  /* ------------------------------------------------------------ events */

  private readonly onEvent = (event: Event): void => {
    switch (event.type) {
      case 'mousedown': {
        const mouse = event as MouseEvent;
        if (mouse.button === 2) this.rightDown = { x: mouse.clientX, y: mouse.clientY };
        return;
      }
      case 'contextmenu':
        this.onContextMenu(event as MouseEvent);
        return;
      case 'keydown':
        if (this.panel && (event as KeyboardEvent).key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.close();
        }
        return;
      case 'pointerdown':
        if (this.panel && !(event.target instanceof Node && this.panel.contains(event.target)))
          this.close();
        return;
    }
  };

  private onContextMenu(event: MouseEvent): void {
    const down = this.rightDown;
    this.rightDown = null;
    if (!event.shiftKey || this.disposed || !this.host.isEnabled()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest(CANVAS_SELECTOR) || target.closest('.meow-selection-ui')) return;
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > DRAG_TOLERANCE_PX)
      return;
    if (!this.host.isIdle()) return; // CVAT's draw / group / merge / split own the right click
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = this.host.getActiveClientID();
    if (id === null) {
      this.host.toast('Chưa có object active: click chọn một object trước', 'info');
      return;
    }
    this.open(id, event.clientX, event.clientY);
  }

  /* ------------------------------------------------------------ lifecycle */

  public open(clientID: number, x: number, y: number): void {
    this.close();
    if (!this.host.read(clientID)) {
      this.host.toast(`#${clientID}: không đọc được object trong sidebar CVAT`, 'error');
      return;
    }
    ensureMeowStyle(this.doc);
    const panel = this.doc.createElement('div');
    panel.id = PANEL_ID;
    panel.className = PANEL_CLASS;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', `Thao tác object #${clientID}`);
    panel.dataset.meowOwned = 'true';
    decorateMeowSurface(panel);
    panel.style.left = `${Math.max(8, Math.min(x, this.win.innerWidth - 320))}px`;
    panel.style.top = `${Math.max(8, Math.min(y, this.win.innerHeight - 520))}px`;
    // Keep CVAT's canvas and global shortcuts away from clicks and typing inside the panel.
    for (const type of ['click', 'dblclick', 'mousedown', 'contextmenu', 'wheel'])
      panel.addEventListener(type, (event) => event.stopPropagation());
    panel.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') event.stopPropagation();
    });
    this.panel = panel;
    this.clientID = clientID;
    this.signature = '';
    this.doc.body.appendChild(panel);
    this.unregisterCleanup = registerMeowCleanup(this.doc, () => this.close());
    this.refresh();
    this.timer = this.win.setInterval(() => this.refresh(), REFRESH_MS);
  }

  public close(): void {
    if (this.timer !== undefined) this.win.clearInterval(this.timer);
    this.timer = undefined;
    this.unregisterCleanup?.();
    this.unregisterCleanup = null;
    this.panel?.remove();
    this.panel = null;
    this.clientID = null;
    this.signature = '';
  }

  /** Re-reads the object; closes when another object became active, re-renders on change. */
  public refresh(force = false): void {
    const id = this.clientID;
    if (id === null || !this.panel) return;
    if (!this.host.isEnabled() || this.host.getActiveClientID() !== id) {
      this.close();
      return;
    }
    const info = this.host.read(id);
    if (!info) {
      this.close();
      return;
    }
    const signature = JSON.stringify([info, this.busy]);
    if (signature === this.signature) return;
    // Do not rebuild under the user's cursor while they type into a field of the panel.
    const focused = this.doc.activeElement;
    if (
      !force &&
      this.signature &&
      focused instanceof HTMLElement &&
      this.panel.contains(focused) &&
      focused.matches('input, select')
    )
      return;
    this.signature = signature;
    this.render(info);
  }

  /* ------------------------------------------------------------ rendering */

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
  ): HTMLElementTagNameMap[K] {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  private button(label: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.el('button', 'ant-btn ant-btn-default ant-btn-sm meow-object-panel-button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  private section(title: string): HTMLElement {
    const section = this.el('div', 'meow-object-panel-section');
    section.setAttribute('role', 'group');
    section.setAttribute('aria-label', title);
    section.appendChild(this.el('div', 'meow-selection-group-label', title));
    this.panel!.appendChild(section);
    return section;
  }

  private row(parent: HTMLElement, caption?: string): HTMLElement {
    const row = this.el('div', 'meow-object-panel-row');
    if (caption) row.appendChild(this.el('span', 'meow-object-panel-caption', caption));
    parent.appendChild(row);
    return row;
  }

  private render(info: ActiveObjectInfo): void {
    const panel = this.panel!;
    panel.replaceChildren();
    const id = info.clientID;

    const header = this.el('div', 'meow-object-panel-header');
    header.appendChild(
      this.el('span', 'meow-object-panel-title', `#${id} · ${info.objectType.toUpperCase()} CUBOID`)
    );
    const close = this.button('×', 'Đóng (Esc)', () => this.close());
    close.dataset.action = 'close';
    header.appendChild(close);
    panel.appendChild(header);

    const labelRow = this.row(panel, 'Label');
    const labelSelect = this.el('select', 'meow-object-panel-select');
    labelSelect.setAttribute('aria-label', 'Label');
    labelSelect.dataset.field = 'label';
    for (const label of info.labels) {
      const option = this.el('option', undefined, label.name);
      option.value = String(label.id);
      labelSelect.appendChild(option);
    }
    if (info.labelId !== null) labelSelect.value = String(info.labelId);
    labelSelect.disabled = this.busy || info.lock || !info.canChangeLabel;
    labelSelect.addEventListener(
      'change',
      () => void this.write(() => this.host.setLabel(id, Number(labelSelect.value)), 'Đổi label')
    );
    labelRow.appendChild(labelSelect);

    const native = this.section('CVAT');
    const nav = this.row(native, 'Keyframe');
    for (const [control, icon, title] of NAV)
      nav.appendChild(this.nativeButton(info, control, icon, title));
    const flags = this.row(native);
    for (const [control, title] of FLAGS) {
      const button = this.nativeButton(info, control, title, title);
      button.setAttribute('aria-pressed', String(info.controls[control].active));
      if (info.controls[control].active) button.classList.add('meow-object-panel-on');
      flags.appendChild(button);
    }

    this.renderMeow(info);
    this.renderDetails(info);
  }

  private nativeButton(
    info: ActiveObjectInfo,
    control: NativeControl,
    label: string,
    title: string
  ): HTMLButtonElement {
    const state = info.controls[control];
    const button = this.button(label, title, () => {
      if (!this.host.clickNative(info.clientID, control))
        this.host.toast(`#${info.clientID}: không thao tác được "${title}" lúc này`, 'error');
      this.signature = '';
      this.win.setTimeout(() => this.refresh(), 0);
    });
    button.dataset.control = control;
    button.disabled = this.busy || !state.available;
    return button;
  }

  private meowButton(
    info: ActiveObjectInfo,
    label: string,
    title: string,
    action: PanelMeowAction | (() => PanelMeowAction | null)
  ): HTMLButtonElement {
    const button = this.button(label, title, () => {
      const resolved = typeof action === 'function' ? action() : action;
      if (resolved) void this.runMeow(info.clientID, resolved, title);
    });
    button.disabled = this.busy || info.lock;
    return button;
  }

  private renderMeow(info: ActiveObjectInfo): void {
    const meow = this.section(info.lock ? 'Meow (đang khóa)' : 'Meow');
    const id = info.clientID;
    const isTrack = info.objectType === 'track';

    const dims = this.row(meow, 'Đồng bộ cả track');
    for (const key of ['H', 'W', 'L'] as const) {
      const button = this.meowButton(info, key, `Đồng bộ ${key} cả track theo frame này`, {
        kind: 'dimension',
        key,
        wholeTrack: false,
      });
      button.dataset.meow = key;
      dims.appendChild(button);
    }

    const scoped = (key: 'FLIP_180' | 'SWAP_LW', caption: string): void => {
      const row = this.row(meow, caption);
      const frame = this.meowButton(info, 'Frame này', `${caption}: frame này`, {
        kind: 'dimension',
        key,
        wholeTrack: false,
      });
      frame.dataset.meow = `${key}:frame`;
      row.appendChild(frame);
      const track = this.meowButton(info, 'Toàn track', `${caption}: toàn track`, {
        kind: 'dimension',
        key,
        wholeTrack: true,
      });
      track.dataset.meow = `${key}:track`;
      track.disabled ||= !isTrack;
      row.appendChild(track);
    };
    scoped('FLIP_180', 'Lật 180°');
    scoped('SWAP_LW', 'Đổi L↔W');

    if (isTrack) {
      const yaw = this.row(meow, 'Nội suy yaw');
      const neighbors = this.meowButton(info, '2 keyframe kề', 'Nội suy yaw giữa 2 keyframe kề', {
        kind: 'dimension',
        key: 'YAW_INTERPOLATE',
        wholeTrack: false,
      });
      neighbors.dataset.meow = 'YAW_INTERPOLATE:neighbors';
      yaw.appendChild(neighbors);
      const options = this.host.yawRangeOptions(id);
      if (options && options.frames.length >= 2) {
        const start = this.el('select', 'meow-object-panel-select');
        const end = this.el('select', 'meow-object-panel-select');
        start.setAttribute('aria-label', 'Keyframe đầu');
        end.setAttribute('aria-label', 'Keyframe cuối');
        for (const frame of options.frames)
          for (const select of [start, end]) {
            const option = this.el('option', undefined, String(frame));
            option.value = String(frame);
            select.appendChild(option);
          }
        start.value = String(
          options.frames.filter((f) => f < options.currentFrame).at(-1) ?? options.frames[0]
        );
        end.value = String(
          options.frames.find((f) => f > options.currentFrame) ?? options.frames.at(-1)
        );
        start.disabled = end.disabled = this.busy || info.lock;
        const range = this.meowButton(info, 'Khoảng', 'Nội suy yaw trong khoảng đã chọn', () => {
          const from = Number(start.value);
          const to = Number(end.value);
          if (!(to > from)) {
            this.host.toast('Keyframe cuối phải sau keyframe đầu', 'error');
            return null;
          }
          return {
            kind: 'dimension',
            key: 'YAW_INTERPOLATE',
            wholeTrack: false,
            yawRange: [from, to],
          };
        });
        range.dataset.meow = 'YAW_INTERPOLATE:range';
        yaw.append(start, end, range);
      }

      const trackRow = this.row(meow, 'Toàn track');
      if (info.hasRideState) {
        const ride = this.meowButton(
          info,
          'ride_state',
          'Áp dụng ride_state hiện tại cho toàn track',
          {
            kind: 'ride-state',
          }
        );
        ride.dataset.meow = 'RIDE_STATE';
        trackRow.appendChild(ride);
      }
      const label = info.labels.find((l) => l.id === info.labelId);
      const mutable = label?.attributes.filter((a) => a.mutable) ?? [];
      if (mutable.length) {
        const select = this.el('select', 'meow-object-panel-select');
        select.setAttribute('aria-label', 'Thuộc tính áp dụng toàn track');
        for (const attribute of mutable) {
          const option = this.el('option', undefined, attribute.name);
          option.value = String(attribute.id);
          select.appendChild(option);
        }
        select.disabled = this.busy || info.lock;
        const apply = this.meowButton(
          info,
          'Thuộc tính',
          'Áp dụng thuộc tính đã chọn cho toàn track',
          () => ({
            kind: 'track-attribute',
            attributeId: Number(select.value),
          })
        );
        apply.dataset.meow = 'ATTRIBUTES';
        trackRow.append(select, apply);
      }
      if (!trackRow.querySelector('button')) trackRow.remove();
    }
  }

  private renderDetails(info: ActiveObjectInfo): void {
    const label = info.labels.find((l) => l.id === info.labelId);
    if (!label?.attributes.length) return;
    const details = this.section('Chi tiết');
    const id = info.clientID;
    for (const attribute of label.attributes) {
      const row = this.row(details, attribute.name);
      const current = info.attributes[attribute.id] ?? '';
      const commit = (value: string): void => {
        if (value === current) return;
        void this.write(() => this.host.setAttribute(id, attribute.id, value), attribute.name);
      };
      let field: HTMLInputElement | HTMLSelectElement;
      if (attribute.inputType === 'number' || attribute.inputType === 'text') {
        const input = this.el('input', 'meow-object-panel-input');
        input.type = attribute.inputType === 'number' ? 'number' : 'text';
        if (attribute.inputType === 'number' && attribute.values.length >= 2) {
          input.min = attribute.values[0]!;
          input.max = attribute.values[1]!;
          if (attribute.values[2]) input.step = attribute.values[2];
        }
        input.value = current;
        input.addEventListener('change', () => commit(input.value));
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') input.blur();
        });
        field = input;
      } else {
        const select = this.el('select', 'meow-object-panel-select');
        const values =
          attribute.inputType === 'checkbox' && attribute.values.length < 2
            ? ['true', 'false']
            : attribute.values;
        for (const value of values) {
          const option = this.el('option', undefined, value);
          option.value = value;
          select.appendChild(option);
        }
        select.value = current;
        select.addEventListener('change', () => commit(select.value));
        field = select;
      }
      field.setAttribute('aria-label', attribute.name);
      field.dataset.attribute = String(attribute.id);
      field.disabled = this.busy || info.lock || !info.canChangeAttributes;
      row.appendChild(field);
    }
  }

  /* ------------------------------------------------------------ actions */

  private async write(run: () => Promise<boolean> | boolean, what: string): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      if (!(await run())) this.host.toast(`${what}: CVAT không nhận thay đổi`, 'error');
    } catch (error) {
      this.host.toast(
        `${what} thất bại${error instanceof Error ? `: ${error.message}` : ''}`,
        'error'
      );
    } finally {
      this.setBusy(false);
    }
  }

  private async runMeow(clientID: number, action: PanelMeowAction, title: string): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    this.host.toast(`#${clientID}: đang ${title}…`, 'loading');
    try {
      const result = await this.host.runMeow(clientID, action);
      this.host.toast(result.message, result.ok ? 'success' : 'info');
    } catch (error) {
      this.host.toast(
        `#${clientID}: ${title} thất bại${error instanceof Error ? `: ${error.message}` : ''}`,
        'error'
      );
    } finally {
      this.setBusy(false);
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.signature = '';
    this.refresh(true);
  }
}
