/**
 * Route browser Back/Forward mouse buttons through CVAT's own player controls.
 *
 * Firefox may turn physical Mouse 4/5 into history navigation at the native layer, where DOM
 * `preventDefault()` cannot stop it. There a history trap is armed on the 3D job page: the job
 * entry and TRAP_DEPTH entries on each side of a center entry share the job URL, each tagged
 * with its index. A capture `popstate` listener hides every landing from CVAT's router and steps
 * one frame per index moved, so a fast burst of presses is counted exactly; once the buttons are
 * idle it returns to the center entry. A burst that still runs past the trap within
 * TRAP_RECOVER_MS is walked back in, and `beforeunload` asks before a document change then.
 */
const JOB_PATH = /^\/tasks\/\d+\/jobs\/\d+\/?$/;
const SELECTORS: Readonly<Record<3 | 4, string>> = {
  3: '.cvat-player-previous-button, .cvat-player-previous-button-filtered, .cvat-player-previous-button-empty, .cvat-player-previous-button-chapter',
  4: '.cvat-player-next-button, .cvat-player-next-button-filtered, .cvat-player-next-button-empty, .cvat-player-next-button-chapter',
};

const TRAP_KEY = '__meowFrameNav';
interface TrapSlot {
  readonly gen: number;
  readonly idx: number;
}
/** A history step this soon after a handled DOM side-button press is the same press. */
const DOM_ECHO_MS = 1000;
const TRAP_CHECK_MS = 500;
/** Slots on each side of the center entry: presses one burst can make before a recenter. */
const TRAP_DEPTH = 10;
/** Return to the center entry once the buttons are idle this long. */
const TRAP_RECENTER_MS = 400;
/** A page change this soon after a side-button step is treated as a press that ran past the trap. */
const TRAP_RECOVER_MS = 1500;

export interface MouseFrameNavigationOptions {
  /** Arm the history trap; defaults to Firefox, which may navigate before DOM events run. */
  readonly historyTrap?: boolean;
}

function isFirefox(win: Window): boolean {
  return /\bFirefox\//.test(win.navigator.userAgent);
}

function trapSlot(state: unknown): TrapSlot | null {
  if (typeof state !== 'object' || state === null) return null;
  const slot = (state as Record<string, unknown>)[TRAP_KEY];
  if (typeof slot !== 'object' || slot === null) return null;
  const { gen, idx } = slot as Record<string, unknown>;
  return typeof gen === 'number' && typeof idx === 'number' ? { gen, idx } : null;
}

export function installMouseFrameNavigation(
  doc: Document,
  win: Window,
  isEnabled: () => boolean,
  options: MouseFrameNavigationOptions = {}
): () => void {
  const pressed = new Set<number>();
  /** Times of side-button presses the DOM handler performed, so history echoes are skipped. */
  const domPresses = new Map<3 | 4, number[]>();
  const releaseTimers = new Map<number, number>();
  const findControl = (button: 3 | 4): HTMLElement | null => {
    const element = doc.querySelector<HTMLElement>(SELECTORS[button]);
    if (
      !element ||
      element.getAttribute('aria-disabled') === 'true' ||
      element.matches(':disabled, .anticon-disabled, [disabled]') ||
      element.closest('[aria-disabled="true"], .ant-btn-disabled, [inert]')
    )
      return null;
    return element;
  };
  const releaseNow = (button: 3 | 4): void => {
    pressed.delete(button);
    const timer = releaseTimers.get(button);
    if (timer !== undefined) win.clearTimeout(timer);
    releaseTimers.delete(button);
  };
  const scheduleRelease = (button: 3 | 4): void => {
    if (releaseTimers.has(button)) return;
    releaseTimers.set(
      button,
      win.setTimeout(() => {
        pressed.delete(button);
        releaseTimers.delete(button);
      }, 0)
    );
  };
  const handle = (event: MouseEvent): void => {
    if (event.button !== 3 && event.button !== 4) return;
    const button = event.button;
    const ending =
      event.type === 'pointerup' ||
      event.type === 'pointercancel' ||
      event.type === 'mouseup' ||
      event.type === 'auxclick';
    if (pressed.has(button)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'auxclick' || event.type === 'pointercancel') {
        releaseNow(button);
      } else if (event.type === 'pointerup' || event.type === 'mouseup') {
        scheduleRelease(button);
      }
      return;
    }
    if (
      ending ||
      !isEnabled() ||
      !JOB_PATH.test(win.location.pathname) ||
      !doc.querySelector('.cvat-canvas3d-perspective, .cvat-canvas3d-orthographic-view')
    )
      return;
    const target = event.target as Element | null;
    if (
      target?.closest?.(
        'input, textarea, select, [contenteditable="true"], [role="textbox"], .ant-modal, .ant-drawer, [data-enhancer-workspace-settings], #cvat-3d-enhancer-panel'
      )
    )
      return;
    const control = findControl(button);
    if (!control) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pressed.add(button);
    const presses = domPresses.get(button) ?? [];
    presses.push(Date.now());
    domPresses.set(button, presses);
    lastActivity = Date.now();
    control.click();
  };

  /* ---------------------------------------------------------------- history trap */
  const onJobPage = (): boolean =>
    isEnabled() &&
    JOB_PATH.test(win.location.pathname) &&
    !!doc.querySelector('.cvat-canvas3d-perspective, .cvat-canvas3d-orthographic-view');
  let armedPath: string | null = null;
  let gen = 0;
  /** Slot index the page sits on; 0 is the center entry. */
  let pos = 0;
  /** Index our own `history.go()` is heading to, or null when none is pending. */
  let returning: number | null = null;
  let lastActivity = -Infinity;
  let recenterTimer: number | undefined;
  const now = (): number => Date.now();
  const recentActivity = (): boolean => now() - lastActivity < TRAP_RECOVER_MS;
  const baseState = (): Record<string, unknown> => {
    const current: unknown = win.history.state;
    if (typeof current !== 'object' || current === null) return {};
    const { [TRAP_KEY]: _slot, ...rest } = current as Record<string, unknown>;
    return rest;
  };
  const disarm = (): void => {
    armedPath = null;
    returning = null;
    if (recenterTimer !== undefined) win.clearTimeout(recenterTimer);
    recenterTimer = undefined;
  };
  const goTo = (index: number): void => {
    if (index === pos) return;
    returning = index;
    win.history.go(index - pos);
  };
  const arm = (): void => {
    const url = win.location.href;
    const base = baseState();
    gen = now() * 1000 + Math.floor(Math.random() * 1000);
    win.history.replaceState({ ...base, [TRAP_KEY]: { gen, idx: -TRAP_DEPTH } }, '', url);
    for (let idx = -TRAP_DEPTH + 1; idx <= TRAP_DEPTH; idx += 1)
      win.history.pushState({ ...base, [TRAP_KEY]: { gen, idx } }, '', url);
    armedPath = win.location.pathname;
    pos = TRAP_DEPTH;
    goTo(0);
  };
  const checkTrap = (): void => {
    if (armedPath !== null) {
      if (win.location.pathname !== armedPath || !isEnabled()) disarm();
      return;
    }
    if (onJobPage()) arm();
  };
  const scheduleRecenter = (): void => {
    if (recenterTimer !== undefined) win.clearTimeout(recenterTimer);
    recenterTimer = win.setTimeout(() => {
      recenterTimer = undefined;
      if (armedPath !== null && returning === null) goTo(0);
    }, TRAP_RECENTER_MS);
  };
  /** One frame per history step, skipping steps the DOM handler already performed. */
  const step = (button: 3 | 4, count: number): void => {
    lastActivity = now();
    for (let i = 0; i < count; i += 1) {
      const handled = domPresses.get(button) ?? [];
      while (handled.length && now() - handled[0]! > DOM_ECHO_MS) handled.shift();
      if (handled.length) {
        handled.shift();
        continue;
      }
      if (isEnabled()) findControl(button)?.click();
    }
  };
  const onPopState = (event: PopStateEvent): void => {
    if (armedPath === null) return;
    const slot = trapSlot(event.state);
    if (win.location.pathname !== armedPath) {
      if (!recentActivity()) {
        disarm();
        return;
      }
      // A burst of Back presses ran past the trap: keep the router on the job and walk back in.
      event.stopImmediatePropagation();
      step(3, 1);
      pos = -TRAP_DEPTH - 1;
      returning = -TRAP_DEPTH;
      win.history.forward();
      scheduleRecenter();
      return;
    }
    if (!slot || slot.gen !== gen) {
      if (!recentActivity()) {
        disarm();
        return;
      }
      // Older Meow or CVAT entry of this job behind the trap: a Back press, re-arm from here.
      event.stopImmediatePropagation();
      step(3, 1);
      disarm();
      arm();
      return;
    }
    event.stopImmediatePropagation();
    if (returning !== null && slot.idx === returning) {
      returning = null;
      pos = slot.idx;
      if (pos !== 0) scheduleRecenter();
      return;
    }
    returning = null;
    const delta = slot.idx - pos;
    pos = slot.idx;
    if (delta < 0) step(3, -delta);
    else if (delta > 0) step(4, delta);
    scheduleRecenter();
  };
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (armedPath === null || !recentActivity()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  const onAnyPointerDown = (): void => {
    if (armedPath === null) checkTrap();
  };
  const trapEnabled = options.historyTrap ?? isFirefox(win);
  let trapTimer: number | undefined;
  if (trapEnabled) {
    win.addEventListener('popstate', onPopState, true);
    win.addEventListener('beforeunload', onBeforeUnload, true);
    win.addEventListener('pointerdown', onAnyPointerDown, true);
    trapTimer = win.setInterval(checkTrap, TRAP_CHECK_MS);
    checkTrap();
  }
  const clear = () => {
    pressed.clear();
    for (const timer of releaseTimers.values()) win.clearTimeout(timer);
    releaseTimers.clear();
  };
  const types = [
    'pointerdown',
    'pointerup',
    'pointercancel',
    'mousedown',
    'mouseup',
    'auxclick',
  ] as const;
  for (const type of types) win.addEventListener(type, handle, true);
  win.addEventListener('blur', clear);
  return () => {
    for (const type of types) win.removeEventListener(type, handle, true);
    win.removeEventListener('blur', clear);
    if (trapEnabled) {
      win.removeEventListener('popstate', onPopState, true);
      win.removeEventListener('beforeunload', onBeforeUnload, true);
      win.removeEventListener('pointerdown', onAnyPointerDown, true);
      win.clearInterval(trapTimer);
      disarm();
    }
    clear();
  };
}
