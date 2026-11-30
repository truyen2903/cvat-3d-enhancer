/**
 * "Nhóm đứng yên" panel over the main 3D view: follow toggle (🔗 Kéo theo), scope (Frame này /
 * Mọi frame), align, select / clear the group and per-member anchor / remove buttons.
 * Event-driven only: renders on group changes and on the Redux frame / active changes page-bridge
 * forwards. All page-derived text goes through textContent.
 */
import type { MeowToastKind } from './meow-toast';
import { decorateMeowSurface, ensureMeowStyle } from './meow-ui';
import type { CvatObjectStateLike } from './pre-render-enhancer';
import { remapMembers, type GroupMember } from './static-group';
import { CVAT_HISTORY_CAP } from './static-follow';
import type { StaticGroupStore } from './static-group-store';

export interface StaticGroupPanelHost {
  getJobId: () => string | null;
  getActiveClientID: () => number | null;
  /** Every object of the current frame (outside included) from cvat-core memory; null if unknown. */
  listFrame: () => Promise<readonly CvatObjectStateLike[] | null>;
  activate: (clientID: number) => void;
  align: (scope: 'frame' | 'all') => Promise<void>;
  /** Frames the "Mọi frame" align would touch; null when unknown. */
  countAllFrames: () => Promise<number | null>;
  selectAll: (ids: readonly number[]) => void;
  toast: (message: string, kind: MeowToastKind) => void;
}

const ROOT_CLASS = 'meow-static-group';
const UI_KEY = 'meow.staticGroup.v1.ui';
const CANVAS_SELECTOR = '.cvat-canvas3d-perspective canvas';
const BUTTON_CLASS = 'meow-selection-button ant-btn ant-btn-default ant-btn-sm';

interface UiPrefs {
  follow: boolean;
  collapsed: boolean;
}

export class StaticGroupPanel {
  private members: readonly GroupMember[] = [];
  private jobId: string | null = null;
  private frame: number | null = null;
  private active: number | null = null;
  private present: ReadonlySet<number> | null = null;
  private presenceToken = 0;
  private prefs: UiPrefs = { follow: false, collapsed: false };
  private scope: 'frame' | 'all' = 'frame';
  private confirm: { kind: 'clear' } | { kind: 'all'; frames: number } | null = null;
  private root: HTMLElement | null = null;
  private disposed = false;
  private saveWarned = false;

  public constructor(
    private readonly doc: Document,
    private readonly store: StaticGroupStore,
    private readonly host: StaticGroupPanelHost
  ) {
    try {
      const raw = JSON.parse(doc.defaultView?.localStorage.getItem(UI_KEY) ?? '{}') as unknown;
      if (typeof raw === 'object' && raw !== null) {
        const r = raw as Record<string, unknown>;
        this.prefs = { follow: r.follow === true, collapsed: r.collapsed === true };
      }
    } catch {
      // per-viewer convenience only
    }
    doc.defaultView?.addEventListener('resize', this.place);
  }

  public get(): readonly GroupMember[] {
    return this.members;
  }

  public info(): { size: number; ids: ReadonlySet<number> } {
    return { size: this.members.length, ids: new Set(this.members.map((m) => m.clientID)) };
  }

  public followEnabled(): boolean {
    return this.prefs.follow && this.members.length > 0 && !this.disposed;
  }

  public set(next: readonly GroupMember[]): void {
    if (this.disposed) return;
    this.members = [...next];
    this.confirm = null;
    // A group can be created before the first Redux update reached the panel.
    if (this.jobId === null) this.jobId = this.host.getJobId();
    if (this.jobId === null) {
      this.warnSave('Chưa xác định được job; nhóm đứng yên sẽ không được lưu.');
    } else if (!this.store.save(this.jobId, this.members)) {
      this.warnSave('Không lưu được nhóm đứng yên vào trình duyệt; tải lại trang sẽ mất.');
    }
    this.requestPresence();
    this.render();
  }

  /** Called from page-bridge's Redux listener with the current frame and active object. */
  public contextChanged(frame: unknown, activeID: unknown): void {
    if (this.disposed) return;
    const job = this.host.getJobId();
    if (job !== this.jobId) {
      this.jobId = job;
      this.members = job === null ? [] : this.store.load(job);
      this.present = null;
      this.confirm = null;
      this.frame = null;
    }
    const nextFrame = typeof frame === 'number' ? frame : null;
    const nextActive = typeof activeID === 'number' ? activeID : null;
    const frameChanged = nextFrame !== this.frame;
    if (!frameChanged && nextActive === this.active && this.root) return;
    this.frame = nextFrame;
    this.active = nextActive;
    if (frameChanged) {
      if (this.confirm?.kind === 'all') this.confirm = null;
      this.requestPresence();
    }
    this.render();
  }

  public dispose(): void {
    this.disposed = true;
    this.presenceToken += 1;
    this.doc.defaultView?.removeEventListener('resize', this.place);
    this.root?.remove();
    this.root = null;
  }

  /* ------------------------------------------------------------ internals */

  private warnSave(message: string): void {
    if (this.saveWarned) return;
    this.saveWarned = true;
    this.host.toast(message, 'error');
  }

  private savePrefs(): void {
    try {
      this.doc.defaultView?.localStorage.setItem(UI_KEY, JSON.stringify(this.prefs));
    } catch {
      // per-viewer convenience only
    }
  }

  private requestPresence(): void {
    if (!this.members.length) return;
    const token = ++this.presenceToken;
    void this.host
      .listFrame()
      .then((states) => {
        if (token !== this.presenceToken || this.disposed) return;
        if (!states) {
          this.present = null;
        } else {
          // Re-bind members saved in another page load (clientIDs are per load).
          const remapped = remapMembers(this.members, states);
          if (remapped.changed) {
            this.members = remapped.members;
            if (this.jobId !== null) this.store.save(this.jobId, this.members);
          }
          const ids = new Set<number>();
          for (const state of states)
            if (typeof state.clientID === 'number' && !state.outside) ids.add(state.clientID);
          this.present = ids;
        }
        this.render();
      })
      .catch(() => undefined);
  }

  private readonly place = (): void => {
    const el = this.root;
    if (!el) return;
    const rect = this.doc
      .querySelector<HTMLCanvasElement>(CANVAS_SELECTOR)
      ?.getBoundingClientRect();
    // Below the selection toolbar (which sits at canvas top-left + 8px).
    el.style.left = `${(rect?.left ?? 0) + 8}px`;
    el.style.top = `${(rect?.top ?? 0) + 48}px`;
  };

  private button(text: string, label: string, onClick: () => void): HTMLButtonElement {
    const button = this.doc.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.textContent = text;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  private toggle(text: string, label: string, pressed: boolean, onClick: () => void) {
    const button = this.button(text, label, onClick);
    button.setAttribute('aria-pressed', String(pressed));
    return button;
  }

  private async onAlign(): Promise<void> {
    if (this.scope === 'frame') {
      await this.host.align('frame');
      return;
    }
    const frames = await this.host.countAllFrames();
    if (this.disposed) return;
    if (frames === null || frames === 0) {
      this.host.toast('Không đếm được frame có mốc; thử lại hoặc căn từng frame', 'error');
      return;
    }
    this.confirm = { kind: 'all', frames };
    this.render();
  }

  private render(): void {
    if (this.disposed) return;
    if (!this.members.length) {
      this.root?.remove();
      this.root = null;
      return;
    }
    if (!this.root) {
      ensureMeowStyle(this.doc);
      const el = this.doc.createElement('section');
      el.className = ROOT_CLASS;
      el.setAttribute('role', 'region');
      el.setAttribute('aria-label', 'Nhóm đứng yên');
      decorateMeowSurface(el);
      this.doc.body.appendChild(el);
      this.root = el;
    }
    const root = this.root;
    root.classList.toggle('is-following', this.prefs.follow);
    this.place();
    const ids = this.members.map((m) => m.clientID);
    const activeInGroup = this.active !== null && ids.includes(this.active);

    const header = this.doc.createElement('div');
    header.className = 'meow-static-group-header';
    const title = this.doc.createElement('span');
    title.className = 'meow-selection-count';
    title.textContent = `Nhóm đứng yên · ${this.members.length} xe`;
    const follow = this.toggle('🔗 Kéo theo', 'Kéo theo', this.prefs.follow, () => {
      this.prefs.follow = !this.prefs.follow;
      this.savePrefs();
      this.host.toast(
        this.prefs.follow
          ? 'Kéo theo: bật — sửa một xe trong nhóm thì cả nhóm đi theo'
          : 'Kéo theo: tắt',
        'info'
      );
      this.render();
    });
    const collapse = this.prefs.collapsed
      ? this.button('+', 'Mở rộng', () => this.setCollapsed(false))
      : this.button('–', 'Thu gọn', () => this.setCollapsed(true));
    header.append(title, follow, collapse);

    const actions = this.doc.createElement('div');
    actions.className = 'meow-static-group-actions';
    const scopeFrame = this.toggle(
      'Frame này',
      'Phạm vi: Frame này',
      this.scope === 'frame',
      () => {
        this.scope = 'frame';
        this.confirm = null;
        this.render();
      }
    );
    const scopeAll = this.toggle('Mọi frame', 'Phạm vi: Mọi frame', this.scope === 'all', () => {
      this.scope = 'all';
      this.confirm = null;
      this.render();
    });
    const align = this.button(
      this.scope === 'frame' ? 'Căn · Alt+M' : 'Căn mọi frame',
      'Căn theo mốc',
      () => void this.onAlign()
    );
    align.disabled = !activeInGroup;
    align.title = activeInGroup
      ? `Căn cả nhóm theo #${this.active}`
      : 'Click một xe trong nhóm (hoặc nút ⊙) để làm mốc trước';
    actions.append(scopeFrame, scopeAll, align);

    const children: HTMLElement[] = [header, actions];
    const confirm = this.confirmRow();
    if (confirm) children.push(confirm);
    if (!this.prefs.collapsed) {
      const list = this.doc.createElement('ul');
      list.className = 'meow-static-group-rows';
      for (const member of this.members) list.appendChild(this.row(member));
      const footer = this.doc.createElement('div');
      footer.className = 'meow-static-group-footer';
      footer.append(
        this.button('Chọn cả nhóm', 'Chọn cả nhóm', () => this.host.selectAll(ids)),
        this.button('Xoá nhóm', 'Xoá nhóm', () => {
          this.confirm = { kind: 'clear' };
          this.render();
        })
      );
      children.push(list, footer);
    }
    root.replaceChildren(...children);
  }

  private confirmRow(): HTMLElement | null {
    const c = this.confirm;
    if (!c) return null;
    const row = this.doc.createElement('div');
    row.className = 'meow-static-group-confirm';
    row.setAttribute('role', 'alert');
    const text = this.doc.createElement('span');
    if (c.kind === 'all') {
      text.textContent =
        c.frames > CVAT_HISTORY_CAP
          ? `Căn ${c.frames} frame? Mỗi frame một bước, nhưng CVAT chỉ hoàn tác được ${CVAT_HISTORY_CAP} bước gần nhất: các frame còn lại không Ctrl+Z được.`
          : `Căn ${c.frames} frame? Hoàn tác cần tối đa ${c.frames} lần Ctrl+Z.`;
      row.append(
        text,
        this.button(`Căn ${c.frames} frame`, `Xác nhận căn ${c.frames} frame`, () => {
          this.confirm = null;
          this.render();
          void this.host.align('all');
        }),
        this.button('Huỷ', 'Huỷ căn mọi frame', () => {
          this.confirm = null;
          this.render();
        })
      );
    } else {
      text.textContent = 'Xoá cả nhóm?';
      row.append(
        text,
        this.button('Xoá', 'Xác nhận xoá nhóm', () => {
          if (this.jobId !== null) this.store.clear(this.jobId);
          this.set([]);
          this.host.toast('Đã xoá nhóm đứng yên', 'info');
        }),
        this.button('Huỷ', 'Huỷ xoá', () => {
          this.confirm = null;
          this.render();
        })
      );
    }
    return row;
  }

  private setCollapsed(collapsed: boolean): void {
    this.prefs.collapsed = collapsed;
    this.savePrefs();
    this.render();
  }

  private row(member: GroupMember): HTMLElement {
    const li = this.doc.createElement('li');
    li.className = 'meow-static-group-row';
    const isPresent = this.present?.has(member.clientID);
    li.dataset.present = this.present === null ? 'unknown' : String(!!isPresent);
    if (member.clientID === this.active) li.setAttribute('aria-current', 'true');
    const dot = this.doc.createElement('span');
    dot.className = 'meow-static-group-dot';
    dot.textContent = this.present === null ? '·' : isPresent ? '●' : '○';
    dot.title =
      this.present === null
        ? 'Chưa rõ'
        : isPresent
          ? 'Có ở frame này'
          : 'Vắng / outside ở frame này';
    const id = this.doc.createElement('span');
    id.className = 'meow-static-group-id';
    id.textContent = `#${member.clientID}`;
    const label = this.doc.createElement('span');
    label.className = 'meow-static-group-label';
    label.textContent = member.label;
    const frame = this.doc.createElement('span');
    frame.className = 'meow-static-group-frame';
    frame.textContent = `frame ${member.refFrame}`;
    frame.title = `Đặt vào nhóm ở frame ${member.refFrame}`;
    li.append(
      dot,
      id,
      label,
      frame,
      this.button('⊙', `Làm mốc #${member.clientID}`, () => this.host.activate(member.clientID)),
      this.button('✕', `Bỏ #${member.clientID} khỏi nhóm`, () => {
        this.set(this.members.filter((m) => m.clientID !== member.clientID));
        this.host.toast(`Đã bỏ #${member.clientID} khỏi nhóm`, 'info');
      })
    );
    return li;
  }
}
