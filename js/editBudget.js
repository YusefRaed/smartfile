const TOKEN_KEY = 'sf_tokens';
const readTokens = () => {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); }
  catch { return null; }
};

async function request(path, method = 'GET', body = undefined, retry = true) {
  const tokens = readTokens();
  const headers = { 'Content-Type': 'application/json' };
  if (tokens?.access) headers.Authorization = `Bearer ${tokens.access}`;
  const options = { method, headers };
  if (body !== undefined) options.body = JSON.stringify(body);

  let response = await fetch(`/api${path}`, options);
  if (response.status === 401 && retry && tokens?.refresh && path !== '/auth/refresh') {
    const refreshResponse = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: tokens.refresh })
    });
    if (refreshResponse.ok) {
      const data = await refreshResponse.json();
      localStorage.setItem(TOKEN_KEY, JSON.stringify({ ...tokens, ...data.tokens }));
      return request(path, method, body, false);
    }
    localStorage.removeItem(TOKEN_KEY);
  }

  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    let message = `Request failed (${response.status}).`;
    if (contentType.includes('application/json')) {
      const data = await response.json();
      message = data.error || message;
    } else {
      message = (await response.text()) || message;
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  return contentType.includes('application/json') ? response.json() : response;
}


// ----- PDF Editor: VIP-only tools and the free "Edit text" allowance -----
import { EDITOR } from './config.js';
const apiGet = (path) => request(path, 'GET');
const apiPost = (path, body) => request(path, 'POST', body);

export const isUnlimited = (role) => role === 'vip' || role === 'admin';
export const isLockedMode = (role, mode) => !isUnlimited(role) && EDITOR.vipModes.includes(mode);
export const modeFeature = { draw: 'Draw and sign', highlight: 'Highlight', underline: 'Underline', strike: 'Strike out', image: 'Delete picture', erase: 'Erase area' };

// Cost of one edit step in a text line: characters removed plus characters added (the unchanged start and end do not count).
export function stepCost(before, after) {
  let p = 0;
  const max = Math.min(before.length, after.length);
  while (p < max && before[p] === after[p]) p++;
  let s = 0;
  while (s < max - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  return (before.length - p - s) + (after.length - p - s);
}

// The allowance of this account. Undo, redo and "Reset this page" never give characters back.
export function createBudget(role) {
  const unlimited = isUnlimited(role);
  let left = unlimited ? Infinity : EDITOR.freeChars, limit = unlimited ? Infinity : EDITOR.freeChars, resetsAt = null, queue = Promise.resolve();
  const listeners = new Set();
  const emit = () => listeners.forEach((f) => f());
  const apply = (b) => { if (!b || b.unlimited) return; limit = b.limit; left = b.left; resetsAt = b.resets_at; emit(); };
  return {
    unlimited,
    get left() { return left; }, get limit() { return limit; }, get resetsAt() { return resetsAt; },
    onChange(f) { listeners.add(f); },
    async load() { if (!unlimited) { try { apply(await apiGet('/editor/budget')); } catch { /* keep the local default */ } } },
    // true when the step fits; the caller must undo the typing when it returns false
    canSpend(n) { return unlimited || n <= left; },
    spend(n) {
      if (unlimited || n <= 0) return;
      left = Math.max(0, left - n); emit();
      queue = queue.then(() => apiPost('/editor/budget', { chars: n })).then(apply).catch((e) => { if (e?.status === 409) { left = 0; emit(); } });
    },
  };
}
