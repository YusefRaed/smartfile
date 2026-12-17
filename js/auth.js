const TOKEN_KEY = 'sf_tokens';
let cachedUser = null;
// /auth/me is asked for by the page shell, the nav and the page itself. One short-lived shared request is enough.
let meCall = null, meAt = 0;
const fetchMe = (fresh = false) => { if (fresh || !meCall || Date.now() - meAt > 4000) { meAt = Date.now(); meCall = apiGet('/auth/me'); meCall.catch(() => { meCall = null; }); } return meCall; };
const forgetMe = () => { meCall = null; };
const readTokens = () => {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); }
  catch { return null; }
};
export const saveTokens = (tokens) => localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
export const clearTokens = () => localStorage.removeItem(TOKEN_KEY);

async function request(path, method = 'GET', body = undefined, retry = true) {
  const tokens = readTokens();
  const headers = { 'Content-Type': 'application/json' };
  if (tokens?.access) headers.Authorization = `Bearer ${tokens.access}`;
  const options = { method, headers };
  if (body !== undefined) options.body = JSON.stringify(body);
  let response = await fetch(`/api${path}`, options);
  if (response.status === 401 && retry && tokens?.refresh && path !== '/auth/refresh') {
    const refreshed = await fetch('/api/auth/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: tokens.refresh })
    });
    if (refreshed.ok) {
      const data = await refreshed.json();
      saveTokens({ ...tokens, ...data.tokens });
      return request(path, method, body, false);
    }
    clearTokens();
  }
  if (!response.ok) {
    const type = response.headers.get('content-type') || '';
    let message = `Request failed (${response.status}).`;
    if (type.includes('application/json')) message = (await response.json()).error || message;
    else message = (await response.text()) || message;
    const error = new Error(message); error.status = response.status; throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}
const apiGet = (path) => request(path, 'GET');
const apiPost = (path, body) => request(path, 'POST', body);

export async function register(email,password){const d=await apiPost('/auth/register',{email,password});saveTokens(d.tokens);cachedUser=d.user;forgetMe();return d.user;}
export async function login(email,password){const d=await apiPost('/auth/login',{email,password});saveTokens(d.tokens);cachedUser=d.user;forgetMe();return d.user;}
export async function logout(){try{const t=JSON.parse(localStorage.getItem('sf_tokens')||'{}');await apiPost('/auth/logout',{refresh:t.refresh});}finally{clearTokens();cachedUser=null;forgetMe();}}
export async function currentUser({ fresh = false } = {}){try{const d=await fetchMe(fresh);cachedUser=d.user;return d.user;}catch(e){if(e.status===401){cachedUser=null;return null;}throw e;}}
export async function me({ fresh = false } = {}){return fetchMe(fresh).then(d=>({user:d.user,limits:d.limits,subscription:d.subscription}));}
export async function adminInfo(){return apiGet('/auth/admin-count');}
export async function adminCount(){return (await adminInfo()).count;}
export async function createAdmin(email,password,setup_key){return (await apiPost('/auth/setup-admin',{email,password,setup_key})).user;}
