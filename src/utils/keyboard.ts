export interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

const CODE_TO_SHORTCUT: Record<string, string> = {
  KeyN: 'n',
  KeyJ: 'j',
  KeyK: 'k',
  KeyE: 'e',
  KeyP: 'p',
  KeyX: 'x',
  KeyC: 'c',
  KeyF: 'f',
  KeyR: 'r',
  Slash: '/',
  BracketLeft: '[',
  BracketRight: ']',
  Digit1: '1',
  Digit2: '2',
};

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Returns true when the event target is a form control or contentEditable region
 * where single-key shortcuts must not intercept typing.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; closest?: (sel: string) => unknown };
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable="true"]')) return true;
  return false;
}

/**
 * Returns true when no OS/browser shortcut modifier (Ctrl, Meta, Alt) is held.
 */
export function isPlainKeyEvent(e: KeyboardEventLike): boolean {
  return !e.ctrlKey && !e.metaKey && !e.altKey;
}

/**
 * Returns true for Ctrl+Enter / Cmd+Enter form submission combos.
 */
export function isSubmitCombo(e: KeyboardEventLike): boolean {
  return Boolean((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Enter');
}

/**
 * Maps a keyboard event to a layout-independent shortcut identifier using `e.code`
 * so shortcuts keep working when the user switches between English and Persian layouts.
 */
export function getShortcutKey(e: KeyboardEventLike): string {
  if (e.key === '?') return '?';
  if (e.code === 'Slash' && e.shiftKey) return '?';
  if (e.code && Object.prototype.hasOwnProperty.call(CODE_TO_SHORTCUT, e.code)) {
    return CODE_TO_SHORTCUT[e.code];
  }
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

/**
 * Returns true when a modal dialog is currently mounted in the DOM.
 */
export function hasOpenDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return document.querySelector('[role="dialog"]') !== null;
}

/**
 * Lists visible, tabbable elements inside a container in DOM order.
 */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.tabIndex < 0) return false;
    return el.offsetParent !== null || el === document.activeElement;
  });
}

/**
 * Traps Tab / Shift+Tab navigation within a modal dialog container.
 */
export function trapFocusInContainer(e: KeyboardEvent, container: HTMLElement): void {
  if (e.key !== 'Tab') return;
  const focusable = getFocusableElements(container);
  if (focusable.length === 0) {
    e.preventDefault();
    container.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement as HTMLElement | null;

  if (e.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (!active || active === last || !container.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

/**
 * Clamps the active keyboard row index safely when the list size changes.
 */
export function nextActiveRowIndex(
  current: number,
  delta: number,
  totalRows: number
): number {
  if (totalRows <= 0) return -1;
  if (current < 0 || current >= totalRows) {
    return delta >= 0 ? 0 : totalRows - 1;
  }
  const next = current + delta;
  if (next < 0) return 0;
  if (next >= totalRows) return totalRows - 1;
  return next;
}
