// Account, sync, parties and admin. Talks to the Ascend server (server/ in this repo).
// The app stays local-first: everything works offline and without an account.
const A = window.Ascend;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const K = { url: 'ascend.server', auth: 'ascend.auth', ver: 'ascend.syncver', face: 'ascend.face.v1', faceDel: 'ascend.face.deleted' };
const get = (k, d = null) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const put = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };

let auth = get(K.auth);            // { access, refresh, user }
let status = '';                   // shown under the account box
let pushTimer = null, pushing = false, dirty = false;
let openParty = null;              // party id shown in detail

/* ---------- HTTP ---------- */
const base = () => (get(K.url) || '').replace(/\/+$/, '');

class ApiError extends Error {
  constructor(status, detail) {
    super(typeof detail === 'string' ? detail : (detail?.message || `Error ${status}`));
    this.status = status; this.detail = detail;
  }
}

async function raw(path, { method = 'GET', body, token } = {}) {
  let res;
  try {
    res = await fetch(base() + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError(0, 'Server unreachable'); }
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    let d = data?.detail ?? data;
    if (Array.isArray(d)) d = d.map(e => e.msg?.replace(/^Value error, /, '')).join('; ');
    throw new ApiError(res.status, d);
  }
  return data;
}

let refreshing = null;
async function refreshTokens() {
  if (!refreshing) refreshing = (async () => {
    try {
      const t = await raw('/auth/refresh', { method: 'POST', body: { refresh_token: auth.refresh } });
      setAuth(t);
    } catch (e) {
      if (e.status === 401) { setAuth(null); status = 'Session expired. Log in again.'; renderAll(); }
      throw e;
    } finally { refreshing = null; }
  })();
  return refreshing;
}

async function api(path, opts = {}) {
  if (!auth) throw new ApiError(401, 'Not logged in');
  try { return await raw(path, { ...opts, token: auth.access }); }
  catch (e) {
    if (e.status !== 401 || !auth) throw e;
    await refreshTokens();
    return raw(path, { ...opts, token: auth.access });
  }
}

function setAuth(t) {
  auth = t ? { access: t.access_token, refresh: t.refresh_token, user: t.user } : null;
  put(K.auth, auth);
}

/* ---------- State sync ---------- */
const isEmpty = s => !s.quests?.length && !s.rewards?.length && !s.xp && !s.points;
const stamp = d => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

async function firstSync() {
  const srv = await api('/me/state');
  const local = A.state();
  if (srv.version === 0) { put(K.ver, 0); await push(); return; }
  if (isEmpty(local) || confirm(`Your account already has data (saved ${stamp(srv.updated_at)}).\n\nOK = use the account's data on this device.\nCancel = replace the account's data with this device's data.`)) {
    applyServer(srv);
  } else {
    put(K.ver, srv.version); await push();
  }
}

function applyServer(srv) {
  A.replaceState(srv.data || {});
  put(K.ver, srv.version);
  dirty = false;
}

async function push() {
  if (!auth || pushing) { dirty = true; return; }
  pushing = true; dirty = false;
  try {
    const r = await api('/me/state', { method: 'PUT', body: { data: A.state(), base_version: get(K.ver, 0) } });
    put(K.ver, r.version);
    status = `Synced ${stamp(r.updated_at)}`;
  } catch (e) {
    if (e.status === 409) {
      // Someone else (another device) saved first. Newest change wins.
      const srv = await api('/me/state');
      if ((srv.data?.updatedAt || 0) > (A.state().updatedAt || 0)) {
        applyServer(srv); A.toast('Updated with newer data from another device');
      } else { put(K.ver, srv.version); dirty = true; }
    } else { status = `Not synced: ${e.message}`; dirty = true; }
  } finally {
    pushing = false;
    renderAccount();
    if (dirty && auth) schedulePush(3000);
  }
}

async function pull() {
  if (!auth) return;
  try {
    const srv = await api('/me/state');
    if (srv.version > get(K.ver, 0)) {
      if (dirty && (A.state().updatedAt || 0) > (srv.data?.updatedAt || 0)) { put(K.ver, srv.version); schedulePush(0); }
      else { applyServer(srv); }
    }
    status = `Synced ${stamp(srv.updated_at || Date.now())}`;
  } catch (e) { status = `Not synced: ${e.message}`; }
  renderAccount();
}

function schedulePush(ms = 1500) { clearTimeout(pushTimer); pushTimer = setTimeout(push, ms); }

/* ---------- Face timeline sync ---------- */
async function syncFace() {
  if (!auth) return;
  try {
    const deleted = new Set(get(K.faceDel, []));
    for (const id of deleted) { await api(`/me/face/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
    put(K.faceDel, []);
    const remote = await api('/me/face');
    const local = get(K.face, []);
    const localIds = new Set(local.map(e => e.id)), remoteIds = new Set(remote.map(e => e.id));
    for (const e of local) if (!remoteIds.has(e.id)) {
      const { id, ...data } = e;
      await api(`/me/face/${encodeURIComponent(id)}`, { method: 'PUT', body: data });
    }
    const merged = [...local, ...remote.filter(e => !localIds.has(e.id))].sort((a, b) => b.ts - a.ts);
    if (merged.length !== local.length) { put(K.face, merged); window.AscendFace?.renderTimeline(); }
  } catch (e) { status = `Face sync failed: ${e.message}`; renderAccount(); }
}
let faceTimer = null;
const scheduleFace = () => { clearTimeout(faceTimer); faceTimer = setTimeout(syncFace, 2000); };

/* ---------- Account UI ---------- */
function renderAccount() {
  const w = $('acctWin');
  if (!auth) {
    w.innerHTML = `<div class="tag">[ Account & sync ]</div>
      <p class="muted">Optional. Sign in to your Ascend server to sync between devices and join parties. Without an account everything stays on this device.</p>
      <input id="srvUrl" placeholder="Server URL, e.g. https://ascend.example.com" value="${esc(get(K.url, ''))}" autocomplete="url" inputmode="url">
      <div class="grid" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0">
        <input id="lgUser" placeholder="Username" autocomplete="username" autocapitalize="none">
        <input id="lgPass" type="password" placeholder="Password" autocomplete="current-password">
      </div>
      <input id="lgInvite" placeholder="Invite or reset code (only to sign up or reset)" autocapitalize="characters" style="margin-bottom:8px">
      <div class="row" style="flex-wrap:wrap">
        <button class="primary" id="btnLogin">Log in</button>
        <button id="btnRegister">Sign up with invite</button>
        <button class="ghost" id="btnReset">Reset password</button>
      </div>
      <p class="muted" id="acctMsg">${esc(status)}</p>`;
    return;
  }
  w.innerHTML = `<div class="tag">[ Account & sync ]</div>
    <div class="row between" style="margin-top:6px"><div><b>${esc(auth.user.username)}</b> <span class="muted">${auth.user.role === 'admin' ? '· admin' : ''}</span></div>
      <button id="btnSync">Sync now</button></div>
    <p class="muted">${esc(base())}</p><p class="muted" id="acctMsg">${esc(status)}</p>
    <details><summary class="muted">Security</summary>
      <div style="display:grid;gap:8px;margin-top:8px">
        <input id="cpOld" type="password" placeholder="Current password" autocomplete="current-password">
        <input id="cpNew" type="password" placeholder="New password (10+ characters)" autocomplete="new-password">
        <div class="row" style="flex-wrap:wrap"><button id="btnChangePw">Change password</button>
          <button class="ghost" id="btnLogoutAll">Log out all devices</button></div>
      </div></details>
    <div class="row" style="justify-content:flex-end;margin-top:8px"><button class="ghost" id="btnLogout">Log out</button></div>`;
}

const msg = t => { const m = $('acctMsg'); if (m) m.textContent = t; };

async function afterLogin(t) {
  setAuth(t); status = 'Signed in. Syncing…'; renderAll();
  try { await firstSync(); await syncFace(); } catch (e) { status = `Not synced: ${e.message}`; }
  renderAll();
}

function readUrl() {
  const url = $('srvUrl').value.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) { msg('Enter the server URL, starting with https://'); return null; }
  if (location.protocol === 'https:' && url.startsWith('http:')) { msg('This app runs on https, so the server must use https too (see the README: tunnel).'); return null; }
  put(K.url, url); return url;
}

async function doLogin() {
  if (!readUrl()) return;
  msg('Logging in…');
  try { await afterLogin(await raw('/auth/login', { method: 'POST', body: { username: $('lgUser').value, password: $('lgPass').value } })); }
  catch (e) { msg(e.message); }
}
async function doRegister() {
  if (!readUrl()) return;
  msg('Creating account…');
  try {
    await afterLogin(await raw('/auth/register', { method: 'POST',
      body: { invite_code: $('lgInvite').value, username: $('lgUser').value, password: $('lgPass').value } }));
  } catch (e) { msg(e.message); }
}
async function doReset() {
  if (!readUrl()) return;
  try {
    await raw('/auth/reset-password', { method: 'POST',
      body: { username: $('lgUser').value, reset_code: $('lgInvite').value, new_password: $('lgPass').value } });
    msg('Password changed. Log in with the new password.');
  } catch (e) { msg(e.message); }
}
async function doLogout(all) {
  try {
    if (all) await api('/auth/logout-all', { method: 'POST' });
    else await raw('/auth/logout', { method: 'POST', body: { refresh_token: auth.refresh } });
  } catch {}
  setAuth(null); put(K.ver, null); status = all ? 'Logged out on all devices.' : 'Logged out. Your data stays on this device.';
  openParty = null; renderAll();
}
async function doChangePw() {
  try {
    await api('/auth/change-password', { method: 'POST', body: { current_password: $('cpOld').value, new_password: $('cpNew').value } });
    setAuth(null); status = 'Password changed. Log in again on every device.'; renderAll();
  } catch (e) { msg(e.message); }
}

/* ---------- Parties UI ---------- */
async function renderParties() {
  const box = $('partyArea');
  if (!auth) { box.innerHTML = ''; return; }
  let parties = [];
  try { parties = await api('/parties'); } catch (e) { box.innerHTML = `<div class="win"><p class="neg">${esc(e.message)}</p></div>`; return; }
  let html = `<div class="win"><div class="tag">[ Parties ]</div>
    ${parties.map(p => `<div class="quest"><div class="info"><div class="title">${esc(p.name)}</div>
      <div class="muted">${p.is_owner ? 'Owner' : 'Member'}</div></div>
      <button data-popen="${p.id}">${openParty === p.id ? 'Hide' : 'Open'}</button></div>`).join('') || '<div class="empty">No party yet.</div>'}
    <div style="display:grid;grid-template-columns:1fr auto;gap:8px;margin-top:10px">
      <input id="pName" placeholder="New party name" maxlength="40"><button id="btnPCreate">Create</button>
      <input id="pCode" placeholder="Join code" autocapitalize="characters"><button id="btnPJoin">Join</button>
    </div></div>`;
  if (openParty) {
    try {
      const d = await api(`/parties/${openParty}`);
      html += `<div class="win"><div class="tag">[ ${esc(d.name)} ]</div>
        <h2 style="margin-top:8px">Leaderboard</h2>
        ${d.leaderboard.map((m, i) => `<div class="quest"><div class="rank" style="color:var(--${['S', 'A', 'B'][i] || 'C'})">${i + 1}</div>
          <div class="info"><div class="title">${esc(m.username)}${m.is_owner ? ' <span class="muted">· owner</span>' : ''}</div>
          <div class="muted">Level ${m.level} · ${m.xp} XP · ${Object.entries(m.stats).map(([k, v]) => `${k} ${v}`).join(' ')}</div></div>
          ${d.is_owner && !m.is_owner ? `<button class="ghost" data-pkick="${m.user_id}" aria-label="Remove">✕</button>` : ''}</div>`).join('')}
        <h2 style="margin-top:14px">Party quests</h2>
        ${d.quests.map(q => `<div class="quest"><div class="rank" style="color:var(--${q.rank})">${q.rank}</div>
          <div class="info"><div class="title">${esc(q.title)}</div><div class="muted">${A.STATS[q.stat]}${q.daily ? ' · daily' : ''}</div></div>
          <button class="ghost" data-paccept='${esc(JSON.stringify(q))}'>+ Quest</button>
          ${q.can_delete ? `<button class="ghost" data-pqdel="${q.id}" aria-label="Delete">✕</button>` : ''}</div>`).join('') || '<div class="empty">No shared quests yet.</div>'}
        <form id="pqForm" style="margin-top:10px">
          <input id="pqTitle" placeholder="Shared quest, e.g. 10k steps" maxlength="80" required>
          <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;margin-top:8px">
            <select id="pqRank">${Object.keys(A.RANKS).map(r => `<option>${r}</option>`).join('')}</select>
            <select id="pqStat">${Object.entries(A.STATS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select>
            <label class="inline"><input type="checkbox" id="pqDaily"> Daily</label>
          </div>
          <div class="row" style="justify-content:flex-end;margin-top:8px"><button class="primary" type="submit">Share quest</button></div>
        </form>
        <div class="row" style="flex-wrap:wrap;margin-top:12px">
          ${d.is_owner ? `<button id="btnPNewCode">New join code</button><button class="ghost" id="btnPDelete">Delete party</button>`
                       : `<button class="ghost" id="btnPLeave">Leave party</button>`}
        </div></div>`;
    } catch (e) { openParty = null; html += `<div class="win"><p class="neg">${esc(e.message)}</p></div>`; }
  }
  box.innerHTML = html;
  const f = $('pqForm');
  if (f) f.onsubmit = async ev => {
    ev.preventDefault();
    try {
      await api(`/parties/${openParty}/quests`, { method: 'POST',
        body: { title: $('pqTitle').value, rank: $('pqRank').value, stat: $('pqStat').value, daily: $('pqDaily').checked } });
      renderParties();
    } catch (e) { A.toast(e.message); }
  };
}

function acceptQuest(q) {
  const S = A.state();
  if (S.quests.some(x => x.title === q.title)) { A.toast('You already have that quest'); return; }
  S.quests.push({ id: A.uid(), title: q.title, rank: q.rank, stat: q.stat, daily: !!q.daily,
    createdDay: A.dayStr(), lastDone: null, streak: 0, done: false });
  A.addLog(`New ${q.daily ? 'daily ' : ''}quest (party): ${q.title}`); A.save(); A.render(); A.toast('Added to Quests');
}

/* ---------- Admin UI ---------- */
async function renderAdmin() {
  const box = $('adminArea');
  if (!auth || auth.user.role !== 'admin') { box.innerHTML = ''; return; }
  try {
    const [users, stats] = await Promise.all([api('/admin/users'), api('/admin/stats')]);
    box.innerHTML = `<div class="win"><div class="tag">[ Admin ]</div>
      <p class="muted">${stats.users} users · ${stats.parties} parties. Admins can manage accounts but can't see anyone's quests or face scans.</p>
      <div class="row" style="flex-wrap:wrap"><button class="primary" data-ainvite="user">New invite</button>
        <button data-ainvite="admin">New admin invite</button></div>
      <h2 style="margin-top:14px">Users</h2>
      ${users.map(u => `<div class="quest"><div class="info"><div class="title">${esc(u.username)}${u.role === 'admin' ? ' <span class="muted">· admin</span>' : ''}</div>
        <div class="muted">${u.is_active ? (u.locked ? 'Locked (failed logins)' : 'Active') : '<span class="neg">Disabled</span>'}</div></div>
        ${u.id === auth.user.id ? '' : `<button class="ghost" data-areset="${u.id}">Reset</button>
          <button class="ghost" data-aactive="${u.id}" data-to="${!u.is_active}">${u.is_active ? 'Disable' : 'Enable'}</button>`}</div>`).join('')}
    </div>`;
  } catch (e) { box.innerHTML = `<div class="win"><p class="neg">${esc(e.message)}</p></div>`; }
}

function renderAll() { renderAccount(); renderParties(); renderAdmin(); }

/* ---------- Events ---------- */
document.body.addEventListener('click', async ev => {
  const t = ev.target.closest('button'); if (!t) return;
  try {
    if (t.id === 'btnLogin') await doLogin();
    else if (t.id === 'btnRegister') await doRegister();
    else if (t.id === 'btnReset') await doReset();
    else if (t.id === 'btnLogout') await doLogout(false);
    else if (t.id === 'btnLogoutAll') { if (confirm('Log out on every device?')) await doLogout(true); }
    else if (t.id === 'btnChangePw') await doChangePw();
    else if (t.id === 'btnSync') { msg('Syncing…'); await push(); await pull(); await syncFace(); }
    else if (t.id === 'btnPCreate') {
      const r = await api('/parties', { method: 'POST', body: { name: $('pName').value } });
      openParty = r.id; A.modal(`<p class="tag">Party created</p><p>Share this join code with your friends:</p><p class="big gold" style="font-size:22px">${esc(r.join_code)}</p><p class="muted">It's shown only once. You can make a new one later.</p>`);
      renderParties(); renderAdmin();
    } else if (t.id === 'btnPJoin') {
      const r = await api('/parties/join', { method: 'POST', body: { code: $('pCode').value } });
      openParty = r.id; A.toast(`Joined ${r.name}`); renderParties();
    } else if (t.dataset.popen) { openParty = openParty === t.dataset.popen ? null : t.dataset.popen; renderParties(); }
    else if (t.dataset.paccept) acceptQuest(JSON.parse(t.dataset.paccept));
    else if (t.dataset.pqdel) { await api(`/parties/${openParty}/quests/${t.dataset.pqdel}`, { method: 'DELETE' }); renderParties(); }
    else if (t.dataset.pkick) { if (confirm('Remove this member?')) { await api(`/parties/${openParty}/members/${t.dataset.pkick}`, { method: 'DELETE' }); renderParties(); } }
    else if (t.id === 'btnPNewCode') {
      const r = await api(`/parties/${openParty}/code`, { method: 'POST' });
      A.modal(`<p class="tag">New join code</p><p class="big gold" style="font-size:22px">${esc(r.join_code)}</p><p class="muted">The old code no longer works.</p>`);
    } else if (t.id === 'btnPLeave') { if (confirm('Leave this party?')) { await api(`/parties/${openParty}/leave`, { method: 'POST' }); openParty = null; renderParties(); } }
    else if (t.id === 'btnPDelete') { if (confirm('Delete this party for everyone?')) { await api(`/parties/${openParty}`, { method: 'DELETE' }); openParty = null; renderParties(); renderAdmin(); } }
    else if (t.dataset.ainvite) {
      const r = await api('/admin/invites', { method: 'POST', body: { role: t.dataset.ainvite, expires_hours: 72 } });
      A.modal(`<p class="tag">${r.role === 'admin' ? 'Admin invite' : 'Invite'}</p><p class="big gold" style="font-size:22px">${esc(r.code)}</p><p class="muted">Single use, valid 72 hours. Shown only once.</p>`);
    } else if (t.dataset.areset) {
      if (!confirm('Create a password reset code? This logs the user out everywhere.')) return;
      const r = await api(`/admin/users/${t.dataset.areset}/reset`, { method: 'POST' });
      A.modal(`<p class="tag">Reset code for ${esc(r.username)}</p><p class="big gold" style="font-size:22px">${esc(r.reset_code)}</p><p class="muted">Valid 24 hours. They enter it under "Reset password" with a new password.</p>`);
    } else if (t.dataset.aactive) {
      await api(`/admin/users/${t.dataset.aactive}`, { method: 'PATCH', body: { is_active: t.dataset.to === 'true' } }); renderAdmin();
    }
  } catch (e) { A.toast(e.message); }
});

document.querySelector('nav button[data-tab="party"]').addEventListener('click', () => { if (auth) { renderParties(); renderAdmin(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && auth) { pull(); syncFace(); } });

window.AscendSync = {
  onSave() { if (auth) { dirty = true; schedulePush(); } },
  onFaceSave() { if (auth) scheduleFace(); },
  onFaceDelete(id) { if (auth) { put(K.faceDel, [...new Set([...get(K.faceDel, []), id])]); scheduleFace(); } },
};

renderAll();
if (auth) { pull(); syncFace(); }
