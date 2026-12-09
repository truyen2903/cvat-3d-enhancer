/**
 * Route browser Back/Forward mouse buttons through CVAT's own player controls.
 *
 * Firefox may turn physical Mouse 4/5 into history navigation at the native layer, where DOM
 * `preventDefault()` cannot stop it. There a history trap is armed on the 3D job page: the job
 * entry becomes a "back" slot, followed by a "center" entry (where the page sits) and a "forward"
 * slot, all with the same URL. A Back/Forward then lands on a slot; the capture `popstate`
 * listener hides that from CVAT's router, steps one frame and returns to the center entry.
 */
const JOB_PATH = /^\/tasks\/\d+\/jobs\/\d+\/?$/;
const SELECTORS: Readonly<Record<3 | 4, string>> = {
  3: '.cvat-player-previous-button, .cvat-player-previous-button-filtered, .cvat-player-previous-button-empty, .cvat-player-previous-button-chapter',
  4: '.cvat-player-next-button, .cvat-player-next-button-filtered, .cvat-player-next-button-empty, .cvat-player-next-button-chapter',
};

const TRAP_KEY = '__meowFrameNav';
type TrapSlot = 'back' | 'center' | 'forward';
/** A history step this soon after a handled DOM side-button press is the same press. */
const DOM_ECHO_MS = 1000;
const TRAP_CHECK_MS = 1000;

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
  return slot === 'back' || slot === 'center' || slot === 'forward' ? slot : null;
}

export function installMouseFrameNavigation(
  doc: Document,
  win: Window,
  isEnabled: () => boolean,
  options: MouseFrameNavigationOptions = {}
): () => void {
  const pressed = new Set<number>();
  const handledAt = new Map<3 | 4, number>();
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
    handledAt.set(button, Date.now());
    control.click();
  };

  /* ---------------------------------------------------------------- history trap */
  const onJobPage = (): boolean =>
    isEnabled() &&
    JOB_PATH.test(win.location.pathname) &&
    !!doc.querySelector('.cvat-canvas3d-perspective, .cvat-canvas3d-orthographic-view');
  let armedPath: string | null = null;
  let expectedPops = 0;
  const withSlot = (slot: TrapSlot): Record<string, unknown> => {
    const current: unknown = win.history.state;
    const base =
      typeof current === 'object' && current !== null ? (current as Record<string, unknown>) : {};
    return { ...base, [TRAP_KEY]: slot };
  };
  const arm = (): void => {
    const url = win.location.href;
    win.history.replaceState(withSlot('back'), '', url);
    win.history.pushState(withSlot('center'), '', url);
    win.history.pushState(withSlot('forward'), '', url);
    armedPath = win.location.pathname;
    expectedPops += 1;
    win.history.back();
  };
  const checkTrap = (): void => {
    if (armedPath !== null) {
      if (win.location.pathname !== armedPath || !isEnabled()) armedPath = null;
      return;
    }
    if (expectedPops === 0 && onJobPage()) arm();
  };
  const onPopState = (event: PopStateEvent): void => {
    if (armedPath === null) return;
    if (win.location.pathname !== armedPath) {
      armedPath = null;
      expectedPops = 0;
      return;
    }
    const slot = trapSlot(event.state);
    if (expectedPops > 0) {
      expectedPops -= 1;
      if (slot === 'center') event.stopImmediatePropagation();
      return;
    }
    if (slot !== 'back' && slot !== 'forward') {
      armedPath = null;
      return;
    }
    event.stopImmediatePropagation();
    const button = slot === 'back' ? 3 : 4;
    const handled = handledAt.get(button);
    if ((handled === undefined || Date.now() - handled > DOM_ECHO_MS) && isEnabled())
      findControl(button)?.click();
    handledAt.delete(button);
    expectedPops += 1;
    if (slot === 'back') win.history.forward();
    else win.history.back();
  };
  const trapEnabled = options.historyTrap ?? isFirefox(win);
  let trapTimer: number | undefined;
  if (trapEnabled) {
    win.addEventListener('popstate', onPopState, true);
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
      win.clearInterval(trapTimer);
    }
    clear();
  };
}
