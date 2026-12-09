import { afterEach, describe, expect, it, vi } from 'vitest';
import { installMouseFrameNavigation } from '../../src/integration/cvat/runtime/mouse-frame-navigation';

const dispatch = (target: Element, type: string, button: number): MouseEvent => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button });
  target.dispatchEvent(event);
  return event;
};
const fixture = () => {
  window.history.replaceState({}, '', '/tasks/1/jobs/2');
  document.body.innerHTML =
    '<div class="cvat-canvas3d-perspective"><canvas></canvas></div><span class="cvat-player-previous-button"></span><span class="cvat-player-next-button"></span><input><div class="ant-modal"><span class="modal-target"></span></div>';
  const previous = vi.fn(),
    next = vi.fn();
  document.querySelector('.cvat-player-previous-button')!.addEventListener('click', previous);
  document.querySelector('.cvat-player-next-button')!.addEventListener('click', next);
  return { target: document.querySelector('canvas')!, previous, next };
};
const clickSide = (target: Element, button: number) => {
  const down = dispatch(target, 'pointerdown', button);
  dispatch(target, 'mousedown', button);
  dispatch(target, 'pointerup', button);
  dispatch(target, 'mouseup', button);
  const aux = dispatch(target, 'auxclick', button);
  return { down, aux };
};

afterEach(() => {
  window.history.replaceState({}, '', '/');
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('mouse side buttons for CVAT frames', () => {
  it('moves one frame per press using native controls and prevents browser navigation', () => {
    const { target, previous, next } = fixture();
    const uninstall = installMouseFrameNavigation(document, window, () => true);
    try {
      const back = clickSide(target, 3),
        forward = clickSide(target, 4);
      expect(previous).toHaveBeenCalledOnce();
      expect(next).toHaveBeenCalledOnce();
      expect(back.down.defaultPrevented && back.aux.defaultPrevented).toBe(true);
      expect(forward.down.defaultPrevented && forward.aux.defaultPrevented).toBe(true);
      clickSide(target, 3);
      expect(previous).toHaveBeenCalledTimes(2);
    } finally {
      uninstall();
    }
  });

  it('uses the active CVAT filtered navigation control', () => {
    const { target, next } = fixture();
    document.querySelector('.cvat-player-next-button')!.className =
      'cvat-player-next-button-filtered';
    const uninstall = installMouseFrameNavigation(document, window, () => true);
    try {
      clickSide(target, 4);
      expect(next).toHaveBeenCalledOnce();
    } finally {
      uninstall();
    }
  });

  it('leaves buttons to the browser outside 3D jobs, when disabled, in input fields or in a modal', () => {
    const { target, previous } = fixture();
    let enabled = false;
    const uninstall = installMouseFrameNavigation(document, window, () => enabled);
    try {
      expect(clickSide(target, 3).down.defaultPrevented).toBe(false);
      enabled = true;
      expect(clickSide(document.querySelector('input')!, 3).down.defaultPrevented).toBe(false);
      expect(clickSide(document.querySelector('.modal-target')!, 3).down.defaultPrevented).toBe(
        false
      );
      window.history.replaceState({}, '', '/tasks/1');
      expect(clickSide(target, 3).down.defaultPrevented).toBe(false);
      window.history.replaceState({}, '', '/tasks/1/jobs/2');
      document.querySelector('.cvat-canvas3d-perspective')!.remove();
      expect(clickSide(document.body, 3).down.defaultPrevented).toBe(false);
      expect(previous).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
  });

  it('does not intercept when the player control is missing or disabled', () => {
    const { target, previous } = fixture();
    const control = document.querySelector('.cvat-player-previous-button')!;
    const uninstall = installMouseFrameNavigation(document, window, () => true);
    try {
      control.setAttribute('aria-disabled', 'true');
      expect(clickSide(target, 3).down.defaultPrevented).toBe(false);
      control.remove();
      expect(clickSide(target, 3).down.defaultPrevented).toBe(false);
      expect(previous).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
  });

  it('releases a button without auxclick and removes listeners on shutdown', () => {
    vi.useFakeTimers();
    const { target, previous } = fixture();
    const uninstall = installMouseFrameNavigation(document, window, () => true);
    dispatch(target, 'mousedown', 3);
    dispatch(target, 'mouseup', 3);
    vi.runAllTimers();
    clickSide(target, 3);
    expect(previous).toHaveBeenCalledTimes(2);
    uninstall();
    expect(clickSide(target, 3).down.defaultPrevented).toBe(false);
    expect(previous).toHaveBeenCalledTimes(2);
  });

  it('releases a button after pointerup or pointercancel when compat mouse events are suppressed (Firefox)', () => {
    vi.useFakeTimers();
    const { target, previous, next } = fixture();
    const uninstall = installMouseFrameNavigation(document, window, () => true);
    try {
      // Firefox suppresses mousedown/mouseup/auxclick when pointerdown calls preventDefault().
      const down1 = dispatch(target, 'pointerdown', 3);
      const up1 = dispatch(target, 'pointerup', 3);
      expect(down1.defaultPrevented).toBe(true);
      expect(up1.defaultPrevented).toBe(true);
      vi.runAllTimers();

      const down2 = dispatch(target, 'pointerdown', 3);
      const up2 = dispatch(target, 'pointerup', 3);
      expect(down2.defaultPrevented).toBe(true);
      expect(up2.defaultPrevented).toBe(true);
      expect(previous).toHaveBeenCalledTimes(2);

      // pointercancel should also release immediately
      dispatch(target, 'pointerdown', 4);
      dispatch(target, 'pointercancel', 4);
      dispatch(target, 'pointerdown', 4);
      dispatch(target, 'pointerup', 4);
      expect(next).toHaveBeenCalledTimes(2);
    } finally {
      uninstall();
    }
  });
});

describe('Firefox history trap for mouse side buttons', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('turns a native Back / Forward on the job page into one frame step and stays on the job', async () => {
    const { previous, next } = fixture();
    const router = vi.fn();
    window.addEventListener('popstate', router);
    const uninstall = installMouseFrameNavigation(document, window, () => true, {
      historyTrap: true,
    });
    try {
      await settle();
      router.mockClear();
      const length = window.history.length;
      window.history.back();
      await settle();
      await settle();
      expect(previous).toHaveBeenCalledOnce();
      expect(window.location.pathname).toBe('/tasks/1/jobs/2');
      window.history.forward();
      await settle();
      await settle();
      expect(next).toHaveBeenCalledOnce();
      expect(router).not.toHaveBeenCalled();
      expect(window.history.length).toBe(length);
    } finally {
      uninstall();
      window.removeEventListener('popstate', router);
    }
  });

  it('does not step twice when the DOM handler already handled the same press', async () => {
    const { target, previous } = fixture();
    const uninstall = installMouseFrameNavigation(document, window, () => true, {
      historyTrap: true,
    });
    try {
      await settle();
      clickSide(target, 3);
      window.history.back();
      await settle();
      await settle();
      expect(previous).toHaveBeenCalledOnce();
    } finally {
      uninstall();
    }
  });

  it('does not arm outside 3D jobs or when disabled', async () => {
    fixture();
    window.history.replaceState({}, '', '/tasks/1');
    const length = window.history.length;
    const uninstall = installMouseFrameNavigation(document, window, () => true, {
      historyTrap: true,
    });
    const off = installMouseFrameNavigation(document, window, () => false, { historyTrap: true });
    try {
      await settle();
      expect(window.history.length).toBe(length);
    } finally {
      uninstall();
      off();
    }
  });
});

describe('Firefox history trap under fast presses', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Delays the trap's own history moves so user presses arrive before it recenters. */
  const slowTrapMoves = () => {
    const h = window.history;
    const forward = h.forward.bind(h),
      back = h.back.bind(h),
      go = h.go.bind(h);
    const spies = [
      vi.spyOn(h, 'forward').mockImplementation(() => void setTimeout(forward, 60)),
      vi.spyOn(h, 'back').mockImplementation(() => void setTimeout(back, 60)),
      vi.spyOn(h, 'go').mockImplementation((d) => void setTimeout(() => go(d), 60)),
    ];
    return { back, forward, restore: () => spies.forEach((spy) => spy.mockRestore()) };
  };
  const jobAfterTasks = () => {
    const nav = fixture();
    window.history.replaceState({}, '', '/tasks/1');
    window.history.pushState({}, '', '/tasks/1/jobs/2');
    return nav;
  };

  for (const presses of [2, 3, 12])
    it(`counts ${presses} Back presses in a burst and never leaves the job`, async () => {
      const { previous } = jobAfterTasks();
      const uninstall = installMouseFrameNavigation(document, window, () => true, {
        historyTrap: true,
      });
      try {
        await wait(30);
        const user = slowTrapMoves();
        for (let i = 0; i < presses; i += 1) {
          user.back();
          await wait(10);
        }
        await wait(400);
        user.restore();
        await wait(600);
        expect(window.location.pathname).toBe('/tasks/1/jobs/2');
        expect(previous).toHaveBeenCalledTimes(presses);
      } finally {
        uninstall();
      }
    });

  it('counts mixed Back / Forward presses and returns to the center entry', async () => {
    const { previous, next } = jobAfterTasks();
    const uninstall = installMouseFrameNavigation(document, window, () => true, {
      historyTrap: true,
    });
    try {
      await wait(30);
      const user = slowTrapMoves();
      for (const move of [user.back, user.back, user.forward, user.forward, user.forward]) {
        move();
        await wait(10);
      }
      user.restore();
      await wait(800);
      expect(previous).toHaveBeenCalledTimes(2);
      expect(next).toHaveBeenCalledTimes(3);
      window.history.back();
      await wait(100);
      expect(previous).toHaveBeenCalledTimes(3);
      expect(window.location.pathname).toBe('/tasks/1/jobs/2');
    } finally {
      uninstall();
    }
  });

  it('asks before unloading only right after a side-button step', async () => {
    jobAfterTasks();
    const uninstall = installMouseFrameNavigation(document, window, () => true, {
      historyTrap: true,
    });
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    try {
      await wait(30);
      expect(unload()).toBe(false);
      window.history.back();
      await wait(100);
      expect(unload()).toBe(true);
    } finally {
      uninstall();
    }
  });
});
