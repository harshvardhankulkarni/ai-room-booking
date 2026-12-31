import { useEffect, useState } from 'react';

// Light / dark / system theme. The choice lives in localStorage; "system" (the default) leaves
// data-theme off <html> so styles.css follows the device. index.html applies it before first paint.
export const THEME_KEY = 'rb_theme';
export const THEMES = ['system', 'light', 'dark'];
const COLORS = { light: '#04728b', dark: '#14242a' }; // browser bar: brand teal / dark surface

export const parsePref = (v) => (THEMES.includes(v) ? v : 'system');

export function readPref(storage) {
  try { return parsePref(storage.getItem(THEME_KEY)); } catch { return 'system'; }
}

export function savePref(storage, pref) {
  try { storage.setItem(THEME_KEY, parsePref(pref)); } catch { /* blocked storage: the choice lasts this visit only */ }
}

// The data-theme value for a choice; null means "no attribute".
export const attrFor = (pref) => (pref === 'light' || pref === 'dark' ? pref : null);
export const resolveTheme = (pref, prefersDark) => attrFor(pref) || (prefersDark ? 'dark' : 'light');
export const themeColorFor = (theme) => COLORS[theme] || COLORS.light;

const darkQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null);
const prefersDark = () => !!darkQuery()?.matches;
const localStore = () => { try { return window.localStorage; } catch { return undefined; } };

export function applyTheme(pref) {
  const root = document.documentElement;
  const attr = attrFor(pref);
  if (attr) root.dataset.theme = attr;
  else delete root.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColorFor(resolveTheme(pref, prefersDark())));
}

// Every useTheme() on the page shares one value (side bar button + profile switch).
const listeners = new Set();
let current = null;
const getPref = () => { if (current === null) current = readPref(localStore()); return current; };

function setPref(pref) {
  current = parsePref(pref);
  savePref(localStore(), current);
  applyTheme(current);
  listeners.forEach((fn) => fn(current));
}

// [pref, setPref, theme in effect ('light' | 'dark')]
export function useTheme() {
  const [pref, setLocal] = useState(getPref);
  const [dark, setDark] = useState(prefersDark);
  useEffect(() => {
    listeners.add(setLocal);
    const mq = darkQuery();
    const onDevice = () => { setDark(mq.matches); applyTheme(getPref()); };
    mq?.addEventListener?.('change', onDevice);
    // Another tab changed it.
    const onStorage = (e) => { if (e.key === THEME_KEY) { current = parsePref(e.newValue); applyTheme(current); listeners.forEach((fn) => fn(current)); } };
    window.addEventListener('storage', onStorage);
    return () => { listeners.delete(setLocal); mq?.removeEventListener?.('change', onDevice); window.removeEventListener('storage', onStorage); };
  }, []);
  return [pref, setPref, resolveTheme(pref, dark)];
}
