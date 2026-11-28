/**
 * "⚓ Đứng yên" panel: shows the current job's static list over the main 3D view and lets the user
 * pick an anchor, remove entries, align (same as Alt+M) or clear the list. Event-driven only: it
 * re-renders on list changes and on the Redux frame / active-object changes page-bridge forwards.
 * All page-derived text goes through textContent.
 */
import type { MeowToastKind } from './meow-toast';
import type { CvatObjectStateLike } from './pre-render-enhancer';
import { remapEntries } from './static-list';
import { decorateMeowSurface, ensureMeowStyle } from './meow-ui';
import type { StaticListEntry, StaticListStore } from './static-list-store';

export interface StaticListPanelHost {
  getJobId: () => string | null;
  getFrame: () => number | null;
  getActiveClientID: () => number | null;
  /** Every object of the current frame (outside included) from cvat-core memory; null if unknown. */
  listFrame: () => Promise<readonly CvatObjectStateLike[] | null>;
  activate: (clientID: number) => void;
  runAlign: () => Promise<void>;
  selectAll: (ids: readonly number[]) => void;
  toast: (message: string, kind: MeowToastKind) => void;
}

const ROOT_CLASS = 'meow-static-list';
const UI_KEY = 'meow.staticList.v1.ui';
const CANVAS_SELECTOR = '.cvat-canvas3d-perspective canvas';

export class StaticListPanel {
  private entries: readonly StaticListEntry[] = [];
  private jobId: string | null = null;
  private frame: number | null = null;
  private active: number | null = null;
  private present: ReadonlySet<number> | null = null;
  private presenceToken = 0;
  private collapsed = false;
  private confirmingClear = false;
  private root: HTMLElement | null = null;
  private disposed = false;
  private saveWarned = false;

  public constructor(
    private readonly doc: Document,
    private readonly store: StaticListStore,
    private readonly host: StaticListPanelHost
  ) {
    try {
      this.collapsed = doc.defaultView?.localStorage.getItem(UI_KEY) === 'collapsed';
    } catch {
      this.collapsed = false;
    }
    doc.defaultView?.addEventListener('resize', this.place);
  }

  public get(): readonly StaticListEntry[] {
    return this.entries;
  }

  public info(): { size: number; ids: ReadonlySet<number> } {
    return { size: this.entries.length, ids: new Set(this.entries.map((e) => e.clientID)) };
  }

  public set(next: readonly StaticListEntry[]): void {
    if (this.disposed) return;
    this.entries = [...next];
    this.confirmingClear = false;
    // A list can be created before the first Redux update reached the panel.
    if (this.jobId === null) this.jobId = this.host.getJobId();
    if (this.jobId === null && !this.saveWarned) {
      this.saveWarned = true;
      this.host.toast('Chưa xác định được job; danh sách đứng yên sẽ không được lưu.', 'error');
    }
    if (this.jobId !== null && !this.store.save(this.jobId, this.entries) && !this.saveWarned) {
      this.saveWarned = true;
      this.host.toast(
        'Không lưu được danh sách đứng yên vào trình duyệt; tải lại trang sẽ mất.',
        'error'
      );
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
      this.entries = job === null ? [] : this.store.load(job);
      this.present = null;
      this.confirmingClear = false;
      this.frame = null;
    }
    const nextFrame = typeof frame === 'number' ? frame : null;
    const nextActive = typeof activeID === 'number' ? activeID : null;
    const frameChanged = nextFrame !== this.frame;
    if (!frameChanged && nextActive === this.active && this.root) return;
    this.frame = nextFrame;
    this.active = nextActive;
    if (frameChanged) this.requestPresence();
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

  private requestPresence(): void {
    if (!this.entries.length) return;
    const token = ++this.presenceToken;
    void this.host
      .listFrame()
      .then((states) => {
        if (token !== this.presenceToken || this.disposed) return;
        if (!states) {
          this.present = null;
          this.render();
          return;
        }
        // Re-bind entries saved in another page load (clientIDs are per load).
        const remapped = remapEntries(this.entries, states);
        if (remapped.changed) {
          this.entries = remapped.list;
          if (this.jobId !== null) this.store.save(this.jobId, this.entries);
        }
        const ids = new Set<number>();
        for (const state of states)
          if (typeof state.clientID === 'number' && !state.outside) ids.add(state.clientID);
        this.present = ids;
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

  private button(
    text: string,
    label: string,
    onClick: () => void,
    className = 'meow-selection-button ant-btn ant-btn-default ant-btn-sm'
  ): HTMLButtonElement {
    const button = this.doc.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = text;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  private setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    try {
      this.doc.defaultView?.localStorage.setItem(UI_KEY, collapsed ? 'collapsed' : 'open');
    } catch {
      // per-viewer convenience only
    }
    this.render();
  }

  private remove(id: number): void {
    this.set(this.entries.filter((e) => e.clientID !== id));
    this.host.toast(`Đã bỏ #${id} khỏi danh sách đứng yên`, 'info');
  }

  private render(): void {
    if (this.disposed) return;
    if (!this.entries.length) {
      this.root?.remove();
      this.root = null;
      return;
    }
    if (!this.root) {
      ensureMeowStyle(this.doc);
      const el = this.doc.createElement('section');
      el.className = ROOT_CLASS;
      el.setAttribute('role', 'region');
      el.setAttribute('aria-label', 'Danh sách đứng yên');
      decorateMeowSurface(el);
      this.doc.body.appendChild(el);
      this.root = el;
    }
    const root = this.root;
    this.place();
    const ids = this.entries.map((e) => e.clientID);
    const activeInList = this.active !== null && ids.includes(this.active);

    const header = this.doc.createElement('div');
    header.className = 'meow-static-list-header';
    const title = this.doc.createElement('span');
    title.className = 'meow-selection-count';
    title.textContent = `⚓ Đứng yên · ${this.entries.length} vật`;
    const align = this.button('Căn · Alt+M', 'Căn theo mốc', () => void this.host.runAlign());
    align.disabled = !activeInList;
    align.title = activeInList
      ? `Căn mọi vật khác theo mốc #${this.active} (Alt+M)`
      : 'Click một vật trong danh sách (hoặc nút ⊙) để làm mốc trước';
    const selectAll = this.button('Chọn', 'Chọn cả danh sách', () => this.host.selectAll(ids));
    header.append(title, align, selectAll);
    if (this.confirmingClear) {
      header.append(
        this.button('Xoá thật', 'Xác nhận xoá hết', () => {
          if (this.jobId !== null) this.store.clear(this.jobId);
          this.set([]);
          this.host.toast('Đã xoá danh sách đứng yên', 'info');
        }),
        this.button('Huỷ', 'Huỷ xoá', () => {
          this.confirmingClear = false;
          this.render();
        })
      );
    } else {
      header.append(
        this.button('Xoá hết', 'Xoá hết danh sách', () => {
          this.confirmingClear = true;
          this.render();
        })
      );
    }
    header.append(
      this.collapsed
        ? this.button('+', 'Mở rộng', () => this.setCollapsed(false))
        : this.button('–', 'Thu gọn', () => this.setCollapsed(true))
    );

    const children: HTMLElement[] = [header];
    if (!this.collapsed) {
      const list = this.doc.createElement('ul');
      list.className = 'meow-static-list-rows';
      for (const entry of this.entries) list.appendChild(this.row(entry));
      const footer = this.doc.createElement('div');
      footer.className = 'meow-static-list-footer';
      footer.textContent = activeInList
        ? `Mốc: #${this.active} (đang active)`
        : 'Mốc: chưa chọn — click một vật trong danh sách';
      children.push(list, footer);
    }
    root.replaceChildren(...children);
  }

  private row(entry: StaticListEntry): HTMLElement {
    const li = this.doc.createElement('li');
    li.className = 'meow-static-list-row';
    const isPresent = this.present?.has(entry.clientID);
    li.dataset.present = this.present === null ? 'unknown' : String(!!isPresent);
    if (entry.clientID === this.active) li.setAttribute('aria-current', 'true');

    const dot = this.doc.createElement('span');
    dot.className = 'meow-static-list-dot';
    dot.textContent = this.present === null ? '·' : isPresent ? '●' : '○';
    dot.title =
      this.present === null
        ? 'Chưa rõ'
        : isPresent
          ? 'Có ở frame này'
          : 'Vắng / outside ở frame này';
    const id = this.doc.createElement('span');
    id.className = 'meow-static-list-id';
    id.textContent = `#${entry.clientID}`;
    const label = this.doc.createElement('span');
    label.className = 'meow-static-list-label';
    label.textContent = entry.label;
    const frame = this.doc.createElement('span');
    frame.textContent = `rõ: frame ${entry.clearFrame}`;
    const via = this.doc.createElement('span');
    via.className = 'meow-static-list-via';
    via.textContent = entry.via === null ? 'gốc' : `qua #${entry.via}`;
    li.append(dot, id, label, frame, via);
    if (entry.hops >= 2) {
      const warn = this.doc.createElement('span');
      warn.className = 'meow-static-list-warn';
      warn.textContent = `⚠${entry.hops}`;
      warn.title = `Thêm qua ${entry.hops} lần nối mốc; sai số cộng dồn, nên cập nhật lại qua mốc gốc`;
      li.append(warn);
    }
    li.append(
      this.button('⊙', `Làm mốc #${entry.clientID}`, () => this.host.activate(entry.clientID)),
      this.button('✕', `Bỏ #${entry.clientID} khỏi danh sách`, () => this.remove(entry.clientID))
    );
    return li;
  }
}
