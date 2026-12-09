import assert from 'node:assert/strict';
import test from 'node:test';
import { applyTheme, initialTheme, startThemeSync } from '../client/src/theme.js';

function fakeRoot() {
  return { dataset: {}, style: {} };
}

test('initialTheme uses the theme passed by the main app, otherwise the system setting', () => {
  assert.equal(initialTheme('?theme=dark', { matches: false }), 'dark');
  assert.equal(initialTheme('?theme=light', { matches: true }), 'light');
  assert.equal(initialTheme('', { matches: true }), 'dark');
  assert.equal(initialTheme('?theme=purple', undefined), 'light');
});

test('applyTheme sets the theme attribute and colour scheme, ignoring unknown values', () => {
  const root = fakeRoot();
  assert.equal(applyTheme('dark', root), true);
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.style.colorScheme, 'dark');
  assert.equal(applyTheme('neon', root), false);
  assert.equal(root.dataset.theme, 'dark');
});

test('startThemeSync follows theme messages from the parent window only', () => {
  const root = fakeRoot();
  const listeners = new Map();
  const parent = {};
  const win = {
    parent,
    location: { search: '?theme=light' },
    matchMedia: () => ({ matches: true }),
    document: { documentElement: root },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };

  const stop = startThemeSync(win);
  assert.equal(root.dataset.theme, 'light');

  listeners.get('message')({ source: {}, data: { type: 'omi-theme', theme: 'dark' } });
  assert.equal(root.dataset.theme, 'light');

  listeners.get('message')({ source: parent, data: { type: 'omi-theme', theme: 'dark' } });
  assert.equal(root.dataset.theme, 'dark');

  stop();
  assert.equal(listeners.has('message'), false);
});
