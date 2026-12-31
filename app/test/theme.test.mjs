import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THEME_KEY, parsePref, readPref, savePref, attrFor, resolveTheme, themeColorFor,
} from '../src/theme.js';

// A stand-in for localStorage; `broken` throws like a blocked or private-mode store.
const store = (initial = {}) => {
  const data = { ...initial };
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, data };
};
const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };

test('the stored value is kept only when it is a known choice', () => {
  assert.equal(parsePref('light'), 'light');
  assert.equal(parsePref('dark'), 'dark');
  assert.equal(parsePref('system'), 'system');
  for (const bad of [null, undefined, '', 'Dark', 'blue', '1', 42]) assert.equal(parsePref(bad), 'system');
});

test('reading the choice falls back to system when missing, invalid or storage is blocked', () => {
  assert.equal(THEME_KEY, 'rb_theme');
  assert.equal(readPref(store({ rb_theme: 'dark' })), 'dark');
  assert.equal(readPref(store({ rb_theme: 'neon' })), 'system');
  assert.equal(readPref(store()), 'system');
  assert.equal(readPref(broken), 'system');
  assert.equal(readPref(undefined), 'system');
});

test('saving stores a valid choice and never throws', () => {
  const s = store();
  savePref(s, 'light');
  assert.equal(s.data.rb_theme, 'light');
  savePref(s, 'nonsense');
  assert.equal(s.data.rb_theme, 'system');
  assert.doesNotThrow(() => savePref(broken, 'dark'));
  assert.doesNotThrow(() => savePref(undefined, 'dark'));
});

test('light and dark set the attribute; system leaves it off so the device decides', () => {
  assert.equal(attrFor('light'), 'light');
  assert.equal(attrFor('dark'), 'dark');
  assert.equal(attrFor('system'), null);
  assert.equal(attrFor('junk'), null);
});

test('the theme in effect follows the device only for system', () => {
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
});

test('the browser bar colour matches the theme in effect', () => {
  assert.equal(themeColorFor('light'), '#04728b');
  assert.equal(themeColorFor('dark'), '#14242a');
});
