// Keeps the coach's bright/dark look in step with the main OMI app.
// The main app passes ?theme=light|dark in the frame URL and sends
// { type: 'omi-theme', theme } messages when the user switches theme.
// Opened on its own, the coach follows the system setting.

const THEMES = new Set(['light', 'dark']);

export function applyTheme(theme, root) {
  if (!root || !THEMES.has(theme)) return false;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  return true;
}

export function initialTheme(search, media) {
  const requested = new URLSearchParams(search || '').get('theme');
  if (THEMES.has(requested)) return requested;
  return media?.matches ? 'dark' : 'light';
}

export function startThemeSync(win = window) {
  applyTheme(initialTheme(win.location.search, win.matchMedia?.('(prefers-color-scheme: dark)')), win.document.documentElement);
  function receiveTheme(event) {
    if (event.source !== win.parent || event.data?.type !== 'omi-theme') return;
    applyTheme(event.data.theme, win.document.documentElement);
  }
  win.addEventListener('message', receiveTheme);
  return () => win.removeEventListener('message', receiveTheme);
}
