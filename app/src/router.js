// Page addresses: …/app/schedule, …/app/meetings?id=12, …/app/admin/holidays. Catalyst hosting only
// serves real files, so each page address has an API Gateway route (Development and Production) that
// serves the app's index.html; the app then shows the page named in the address.
export const ROOT = '/app/';
export const PAGES = ['today', 'schedule', 'meetings', 'reports', 'admin', 'help'];

// "#" links sent before the clean addresses (RoomBot "Open My bookings", emails, bookmarks).
const LEGACY = {
  book: 'schedule', mine: 'meetings', reports: 'reports', admin: 'admin', help: 'help',
};

export function parseRoute(pathname, search = '') {
  const params = Object.fromEntries(new URLSearchParams(search));
  const rest = String(pathname || '').replace(/^\/app\/?/, '').replace(/^index\.html$/, '').replace(/\/$/, '');
  if (!rest) return { page: 'today', section: '', params };
  const [name, section = ''] = rest.split('/');
  if (PAGES.includes(name) && name !== 'today') return { page: name, section, params };
  return { page: 'notFound', section: '', params, path: `/${rest}` };
}

export function hrefFor(page, { section, ...params } = {}) {
  const path = page === 'today' ? ROOT : `${ROOT}${page}${section ? `/${section}` : ''}`;
  const clean = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return clean.length ? `${path}?${new URLSearchParams(clean.map(([k, v]) => [k, String(v)]))}` : path;
}

// The new address for an old "#" link, or null if the hash isn't one (e.g. an in-page anchor).
export function legacyTarget(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  if (!raw) return null;
  if (raw.startsWith('/')) {
    const [path, query] = raw.split('?');
    return `${ROOT}${path.slice(1)}${query ? `?${query}` : ''}`;
  }
  return LEGACY[raw] ? hrefFor(LEGACY[raw]) : null;
}

// Change page without reloading; App listens for this and for Back/Forward.
export function navigate(page, params) {
  go(hrefFor(page, params));
}
export function go(href) {
  window.history.pushState(null, '', href);
  window.dispatchEvent(new Event('route'));
}
