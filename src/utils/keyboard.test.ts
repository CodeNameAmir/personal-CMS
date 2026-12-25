import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getShortcutKey,
  isEditableTarget,
  isPlainKeyEvent,
  isSubmitCombo,
  nextActiveRowIndex,
} from './keyboard';

test('isEditableTarget detects form controls and contentEditable regions', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
  assert.equal(isEditableTarget({ tagName: 'textarea' } as unknown as EventTarget), true);
  assert.equal(isEditableTarget({ tagName: 'SELECT' } as unknown as EventTarget), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget), true);
  assert.equal(
    isEditableTarget({
      tagName: 'SPAN',
      closest: (sel: string) => (sel === '[contenteditable="true"]' ? {} : null),
    } as unknown as EventTarget),
    true
  );
  assert.equal(isEditableTarget({ tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget), false);
  assert.equal(isEditableTarget(null), false);
});

test('isPlainKeyEvent rejects Ctrl, Meta, and Alt modifiers while allowing Shift', () => {
  assert.equal(isPlainKeyEvent({ key: 'n' }), true);
  assert.equal(isPlainKeyEvent({ key: '?', shiftKey: true }), true);
  assert.equal(isPlainKeyEvent({ key: 'n', ctrlKey: true }), false);
  assert.equal(isPlainKeyEvent({ key: 'n', metaKey: true }), false);
  assert.equal(isPlainKeyEvent({ key: 'n', altKey: true }), false);
});

test('isSubmitCombo matches Ctrl+Enter and Cmd+Enter only', () => {
  assert.equal(isSubmitCombo({ key: 'Enter', ctrlKey: true }), true);
  assert.equal(isSubmitCombo({ key: 'Enter', metaKey: true }), true);
  assert.equal(isSubmitCombo({ key: 'Enter' }), false);
  assert.equal(isSubmitCombo({ key: 'Enter', altKey: true, ctrlKey: true }), false);
  assert.equal(isSubmitCombo({ key: 's', ctrlKey: true }), false);
});

test('getShortcutKey works identically on English and Persian keyboard layouts via e.code', () => {
  assert.equal(getShortcutKey({ key: 'د', code: 'KeyN' }), 'n');
  assert.equal(getShortcutKey({ key: 'ت', code: 'KeyJ' }), 'j');
  assert.equal(getShortcutKey({ key: 'ن', code: 'KeyK' }), 'k');
  assert.equal(getShortcutKey({ key: 'ث', code: 'KeyE' }), 'e');
  assert.equal(getShortcutKey({ key: 'ح', code: 'KeyP' }), 'p');
  assert.equal(getShortcutKey({ key: 'ط', code: 'KeyX' }), 'x');
  assert.equal(getShortcutKey({ key: 'ز', code: 'KeyC' }), 'c');
  assert.equal(getShortcutKey({ key: 'ب', code: 'KeyF' }), 'f');
  assert.equal(getShortcutKey({ key: 'ق', code: 'KeyR' }), 'r');
  assert.equal(getShortcutKey({ key: '؟', code: 'Slash', shiftKey: true }), '?');
  assert.equal(getShortcutKey({ key: '/', code: 'Slash' }), '/');
  assert.equal(getShortcutKey({ key: 'ج', code: 'BracketLeft' }), '[');
  assert.equal(getShortcutKey({ key: 'چ', code: 'BracketRight' }), ']');
  assert.equal(getShortcutKey({ key: '۱', code: 'Digit1' }), '1');
  assert.equal(getShortcutKey({ key: '۲', code: 'Digit2' }), '2');
  assert.equal(getShortcutKey({ key: 'N' }), 'n');
  assert.equal(getShortcutKey({ key: 'ArrowDown' }), 'ArrowDown');
});

test('nextActiveRowIndex moves and clamps safely', () => {
  assert.equal(nextActiveRowIndex(-1, 1, 0), -1);
  assert.equal(nextActiveRowIndex(-1, 1, 5), 0);
  assert.equal(nextActiveRowIndex(-1, -1, 5), 4);
  assert.equal(nextActiveRowIndex(0, -1, 5), 0);
  assert.equal(nextActiveRowIndex(4, 1, 5), 4);
  assert.equal(nextActiveRowIndex(1, 1, 5), 2);
  assert.equal(nextActiveRowIndex(2, -1, 5), 1);
});
