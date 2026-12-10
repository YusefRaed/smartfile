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

const apiGet = (path) => request(path, 'GET');
const apiPost = (path, body) => request(path, 'POST', body);

import { assertRole } from './domain.js';
export const listPlans=()=>apiGet('/plans');
export async function subscriptionInfo(user){assertRole(user);return apiGet('/billing');}
export async function checkout(user,code){assertRole(user);return apiPost('/billing/checkout',{code});}
export async function cancelSubscription(user){assertRole(user);return apiPost('/billing/cancel',{});}
