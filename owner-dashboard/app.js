const $ = id => document.getElementById(id);

const STORAGE_WORKER_KEY = 'aurem_owner_worker_url';
const STORAGE_CLIENT_KEY = 'aurem_owner_client_id';
export const STORAGE_SESSION_KEY = 'aurem_owner_session_v1';
const DEFAULT_WORKER_URL = 'https://aurem-ai-studio-latest.grnpatan8953.workers.dev';
const DEFAULT_CLIENT_ID = '119004603451-bnmu5tolkta41d5fgas0geueekpmf8bj.apps.googleusercontent.com';

// Raw Google ID tokens NEVER touch localStorage; only Worker-issued opaque 7-day sessions are stored.
let sessionToken = '';
let sessionExpiresAtMs = 0;
let ownerEmail = '';
let lastOverview = null;
let fullHistoryCache = null;
let currentPolicyRevision = 0;
let overviewRequestSeq = 0;

let pendingCascadeDeviceId = '';
let pendingCascadeExpectedSubs = [];

let activeReauthChallengeId = '';
let activeReauthNonce = '';
let activeReauthIdToken = '';

const inFlightActions = new Set();

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

export function validateWorkerUrl(raw) {
  const cleaned = String(raw || '').trim().replace(/\/+$/, '');
  if (!cleaned) {
    return { ok: false, error: 'Enter your Owner Control Worker URL first.' };
  }
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return { ok: false, error: 'Invalid Worker URL. Enter a full HTTPS URL such as https://aurem-owner-control.your-subdomain.workers.dev.' };
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(isLocal && parsed.protocol === 'http:')) {
    return { ok: false, error: 'Owner Control Worker URL must use HTTPS (http:// is allowed only for localhost testing).' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, error: 'Worker URL must not contain credentials, query parameters, or fragments.' };
  }
  return { ok: true, base: `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')}` };
}

function getWorkerBase() {
  const res = validateWorkerUrl($('workerUrlInput')?.value || '');
  return res.ok ? res.base : '';
}

function setStatus(msg, tone = '') {
  const el = $('statusNotice');
  if (!el) return;
  el.textContent = msg;
  el.className = 'notice' + (tone ? ' ' + tone : '');
}

function parseJwt(token) {
  try {
    const part = String(token || '').split('.')[1] || '';
    if (!part) return {};
    const norm = part.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 ? norm + '='.repeat(4 - (norm.length % 4)) : norm;
    const json = decodeURIComponent(escape(atob(pad)));
    return JSON.parse(json);
  } catch {
    return {};
  }
}

export function isJwtExpired(token, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token) return true;
  const claims = parseJwt(token);
  const exp = Number(claims.exp || 0);
  if (!exp) return false;
  return exp <= nowSec + 5;
}

export function readStoredSession(storage = typeof localStorage !== 'undefined' ? localStorage : null, nowMs = Date.now()) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const tok = String(parsed?.sessionToken || '').trim();
    const exp = Number(parsed?.expiresAtMs || 0);
    const workerBase = String(parsed?.workerBase || '').trim();
    const email = String(parsed?.ownerEmail || '').trim().toLowerCase();
    if (!tok.startsWith('aurem_sess_') || !exp || exp <= nowMs) {
      storage.removeItem(STORAGE_SESSION_KEY);
      return null;
    }
    return { sessionToken: tok, expiresAtMs: exp, workerBase, ownerEmail: email };
  } catch {
    try { storage.removeItem(STORAGE_SESSION_KEY); } catch {}
    return null;
  }
}

export function saveStoredSession(session, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage || !session?.sessionToken || !String(session.sessionToken).startsWith('aurem_sess_')) return;
  const payload = {
    sessionToken: String(session.sessionToken),
    expiresAtMs: Number(session.expiresAtMs || 0),
    workerBase: String(session.workerBase || ''),
    ownerEmail: String(session.ownerEmail || '').toLowerCase()
  };
  try {
    storage.setItem(STORAGE_SESSION_KEY, JSON.stringify(payload));
  } catch {}
}

export function clearStoredSession(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return;
  try { storage.removeItem(STORAGE_SESSION_KEY); } catch {}
}

function updateAuthShellUi(signedIn) {
  $('ownerAuthBadge')?.classList.toggle('hidden', !signedIn);
  $('gsiAuthContainer')?.classList.toggle('hidden', signedIn);
  if ($('connectionDetails')) {
    $('connectionDetails').open = !signedIn;
  }
  const badge = $('sessionExpiryBadge');
  if (badge) {
    if (signedIn && sessionExpiresAtMs > Date.now()) {
      const daysLeft = Math.max(1, Math.ceil((sessionExpiresAtMs - Date.now()) / (24 * 60 * 60 * 1000)));
      badge.textContent = `Active (${daysLeft}d left)`;
    } else {
      badge.textContent = '7d session';
    }
  }
}

function resetAdminUi(pillLabel = 'SIGN IN REQUIRED') {
  lastOverview = null;
  fullHistoryCache = null;
  currentPolicyRevision = 0;
  pendingCascadeDeviceId = '';
  pendingCascadeExpectedSubs = [];
  clearDisableAllReauth();
  $('dashboardContent')?.classList.add('hidden');
  $('refreshOverviewBtn')?.classList.add('hidden');
  if ($('pendingList')) $('pendingList').innerHTML = '';
  if ($('barcodePermissionsList')) $('barcodePermissionsList').innerHTML = '';
  if ($('permanentList')) $('permanentList').innerHTML = '';
  if ($('approvedList')) $('approvedList').innerHTML = '';
  if ($('disabledList')) $('disabledList').innerHTML = '';
  if ($('restrictedAccountsList')) $('restrictedAccountsList').innerHTML = '';
  if ($('historyList')) $('historyList').innerHTML = '';
  if ($('recentActivityPreview')) $('recentActivityPreview').innerHTML = '';
  const pill = $('globalPill');
  if (pill) {
    pill.textContent = pillLabel;
    pill.className = 'status-pill neutral';
  }
}

function handleSessionExpired(message = 'Owner session expired. Please sign in with Google to continue.') {
  sessionToken = '';
  sessionExpiresAtMs = 0;
  ownerEmail = '';
  clearStoredSession();
  updateAuthShellUi(false);
  resetAdminUi('SESSION EXPIRED');
  setStatus(message, 'warn');
  initGoogleIdentity();
}

function handleUnauthorized(message = 'Access denied: signed-in Google account is not authorized as AUREM Owner.') {
  sessionToken = '';
  sessionExpiresAtMs = 0;
  ownerEmail = '';
  clearStoredSession();
  updateAuthShellUi(false);
  resetAdminUi('UNAUTHORIZED ACCOUNT');
  setStatus(message, 'error');
  initGoogleIdentity();
}

function formatConnectionError(err) {
  if (err?.name === 'TypeError' || /failed to fetch|networkerror|load failed/i.test(String(err?.message || ''))) {
    return 'Cannot reach Owner Control Worker. Verify the Worker URL is deployed, online, and includes this dashboard origin in DASHBOARD_ALLOWED_ORIGINS.';
  }
  return String(err?.message || 'Unexpected error');
}

async function exchangeGoogleTokenForSession(googleJwt) {
  const urlCheck = validateWorkerUrl($('workerUrlInput')?.value || '');
  if (!urlCheck.ok) throw Object.assign(new Error(urlCheck.error), { status: 0, isValidation: true });
  const res = await fetch(`${urlCheck.base}/api/admin/session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${googleJwt}`
    },
    body: '{}'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.sessionToken) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.code || '';
    throw err;
  }
  sessionToken = String(data.sessionToken);
  sessionExpiresAtMs = Number(data.expiresAtMs || 0);
  ownerEmail = String(data.owner?.email || ownerEmail || '').toLowerCase();
  saveStoredSession({
    sessionToken,
    expiresAtMs: sessionExpiresAtMs,
    workerBase: urlCheck.base,
    ownerEmail
  });
  if ($('ownerEmailText')) $('ownerEmailText').textContent = ownerEmail;
  updateAuthShellUi(true);
  return data;
}

async function apiFetch(path, options = {}) {
  const urlCheck = validateWorkerUrl($('workerUrlInput')?.value || '');
  if (!urlCheck.ok) throw Object.assign(new Error(urlCheck.error), { status: 0, isValidation: true });
  if (!sessionToken) throw Object.assign(new Error('Sign in with Google first.'), { status: 401 });
  if (sessionExpiresAtMs && sessionExpiresAtMs <= Date.now()) {
    handleSessionExpired('Your 7-day Owner session expired. Sign in again to continue.');
    throw Object.assign(new Error('Owner session expired.'), { status: 401, handledSession: true });
  }
  const res = await fetch(`${urlCheck.base}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${sessionToken}`
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const renewedHeader = Number(res.headers.get('X-Aurem-Session-Expires-At') || 0);
  if (res.ok && renewedHeader > sessionExpiresAtMs) {
    sessionExpiresAtMs = renewedHeader;
    saveStoredSession({ sessionToken, expiresAtMs: sessionExpiresAtMs, workerBase: urlCheck.base, ownerEmail });
    updateAuthShellUi(true);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.code || '';
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export async function testWorkerHealth(rawUrl) {
  const urlCheck = validateWorkerUrl(rawUrl);
  if (!urlCheck.ok) return { ok: false, error: urlCheck.error };
  try {
    const res = await fetch(`${urlCheck.base}/health`, { method: 'GET', cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.service !== 'aurem-owner-control') {
      return { ok: false, error: `Unexpected response from ${urlCheck.base}/health (HTTP ${res.status}).` };
    }
    return { ok: true, base: urlCheck.base };
  } catch (err) {
    return { ok: false, error: formatConnectionError(err) };
  }
}

export function shouldAcceptRevision(incomingRevision, activeRevision) {
  const nextRev = Number(incomingRevision || 0);
  if (!nextRev || !activeRevision) return true;
  return nextRev >= activeRevision;
}

function fmtDate(iso) {
  return iso ? esc(new Date(iso).toLocaleString()) : '—';
}

function renderHistoryRows(list) {
  const filter = String($('historyFilterSelect')?.value || '').trim().toUpperCase();
  const filtered = filter
    ? list.filter(h => String(h.type || '').toUpperCase().includes(filter))
    : list;
  $('historyTag').textContent = String(filtered.length);
  $('historyList').innerHTML = filtered.length
    ? filtered.map(h => `
        <div class="history-row">
          <strong>${esc(h.type)}</strong> · <span class="muted">${esc(new Date(h.at).toLocaleString())}</span>
          ${h.deviceIdShort ? ` · Device: <b>${esc(h.deviceIdShort)}</b> (${esc(h.deviceLabel || 'Device')})` : ''}
          ${h.actorEmail ? ` · Owner/Actor: ${esc(h.actorEmail)}` : ''}
          ${h.accountEmail ? ` · Account: ${esc(h.accountEmail)}` : ''}
          <div class="muted">${esc(h.detail || '—')}</div>
        </div>
      `).join('')
    : '<p class="muted">No matching access history entries.</p>';
}

export function renderOverview(data) {
  const incomingRev = Number(data?.policyRevision || 1);
  if (!shouldAcceptRevision(incomingRev, currentPolicyRevision)) {
    return false;
  }
  currentPolicyRevision = incomingRev;
  lastOverview = data;

  $('dashboardContent')?.classList.remove('hidden');
  $('refreshOverviewBtn')?.classList.remove('hidden');

  const pill = $('globalPill');
  if (pill) {
    pill.textContent = data.globalDisabled
      ? 'DISABLED — ALL AUREM DEVICES BLOCKED'
      : 'ACTIVE — AUREM ACCESS ENABLED';
    pill.className = 'status-pill ' + (data.globalDisabled ? 'disabled' : 'active');
  }
  $('globalMetaText').textContent = data.globalUpdatedAt
    ? `Policy Rev #${incomingRev} · Last global change: ${new Date(data.globalUpdatedAt).toLocaleString()}${data.globalReason ? ' · ' + data.globalReason : ''}`
    : `Policy Rev #${incomingRev} · Global status is ACTIVE.`;

  $('cntTotal').textContent = String(data.counts?.total || 0);
  $('cntApproved').textContent = String(data.counts?.approved || 0);
  if ($('cntPermanent')) {
    const fallbackPerm = Array.isArray(data.devices) ? data.devices.filter(d => d.status === 'APPROVED' && d.trustLevel === 'PERMANENT').length : 0;
    $('cntPermanent').textContent = String(data.counts?.permanent ?? fallbackPerm);
  }
  $('cntPending').textContent = String(data.counts?.pending || 0);
  $('cntDisabled').textContent = String(data.counts?.disabled || 0);
  $('cntRestricted').textContent = String(data.counts?.restrictedAccounts || 0);
  if ($('cntBarcodePending')) {
    $('cntBarcodePending').textContent = String(data.counts?.barcodePending || 0);
  }
  if ($('policyRevisionTag')) {
    $('policyRevisionTag').textContent = `Policy Rev #${incomingRev}`;
  }

  const devices = Array.isArray(data.devices) ? data.devices : [];
  const pending = devices.filter(d => d.status === 'PENDING');
  const approved = devices.filter(d => d.status === 'APPROVED');
  const permanent = approved.filter(d => d.trustLevel === 'PERMANENT');
  const disabled = devices.filter(d => d.status === 'DISABLED' || d.status === 'REJECTED');
  const restrictedAccounts = Array.isArray(data.restrictedAccounts) ? data.restrictedAccounts : [];

  $('pendingTag').textContent = String(pending.length);
  if ($('permanentTag')) $('permanentTag').textContent = String(permanent.length);
  $('approvedTag').textContent = String(approved.length);
  $('disabledTag').textContent = String(disabled.length);
  if ($('restrictedAccountsTag')) $('restrictedAccountsTag').textContent = String(restrictedAccounts.length);

  const renderLinked = d => {
    const linked = Array.isArray(d.linkedAccounts) ? d.linkedAccounts : (Array.isArray(d.accounts) ? d.accounts : []);
    const linkedLabel = d.status === 'APPROVED'
      ? 'Linked Verified Accounts'
      : 'Historical Verified Accounts (Previously Approved)';
    const linkedLine = linked.length
      ? `${linkedLabel}: ${linked.map(a => `${esc(a.email || a.sub)}${a.sub ? ` <span class="muted">(${esc(String(a.sub).slice(-6))})</span>` : ''}`).join(', ')}`
      : `${linkedLabel}: None`;
    const attemptEmail = d.lastAttemptAccount?.email ? String(d.lastAttemptAccount.email) : '';
    const showAttempt = d.status !== 'APPROVED' && attemptEmail;
    const attemptLine = showAttempt
      ? `<br>Unapproved Sign-In Attempt (${esc(d.status)}): <i>${esc(attemptEmail)} (not added to linked accounts)</i>`
      : '';
    return `${linkedLine}${attemptLine}`;
  };

  const renderFcmLine = d => {
    const fcmState = d.hasFcmToken ? 'FCM Registered' : 'No FCM Token';
    const notifySt = d.lastNotifyStatus
      ? (d.lastNotifyStatus === 'ACCEPTED_BY_FIREBASE'
          ? 'Accepted by Firebase (awaiting device ACK)'
          : esc(d.lastNotifyStatus))
      : 'No push sent';
    const notifyTime = d.lastNotifiedAt ? ` @ ${fmtDate(d.lastNotifiedAt)}` : '';
    const ackPart = d.lastAckAt
      ? ` · Device ACK: Rev #${Number(d.lastAckRevision || 0)} (${fmtDate(d.lastAckAt)})`
      : '';
    return `${fcmState} · Push: ${notifySt}${notifyTime}${ackPart}${d.lastNotifyError ? ` · Note: ${esc(d.lastNotifyError)}` : ''}`;
  };

  const renderDeviceCard = (d, buttonsHtml) => {
    const isPerm = d.status === 'APPROVED' && d.trustLevel === 'PERMANENT';
    const trustBadge = d.status === 'APPROVED'
      ? `<span class="trust-badge ${isPerm ? 'permanent' : ''}">${isPerm ? 'PERMANENT TRUST' : 'STANDARD TRUST'}</span>`
      : '';
    return `
    <div class="device-row">
      <div class="device-info">
        <strong>${esc(d.label || 'Android Device')} · ID ${esc(d.deviceIdShort)} ${trustBadge}</strong>
        <div class="device-meta">
          Status: <b>${esc(d.status)}</b>${d.wasEverApproved && d.status !== 'APPROVED' ? ' · <i>Previously Approved Device</i>' : ''}${d.statusReason ? ' · ' + esc(d.statusReason) : ''}<br>
          ${renderLinked(d)}<br>
          First Registered: ${fmtDate(d.firstSeenAt)} · Last Verified: ${fmtDate(d.lastVerifiedAt || d.lastSeenAt)} · Last Auth: ${fmtDate(d.lastSuccessfulAuthAt)}<br>
          ${renderFcmLine(d)}<br>
          Installs Seen: ${Number(d.installCount || 1)} · App Version: ${esc(d.lastAppVersion || '—')}
        </div>
      </div>
      <div class="device-actions">${buttonsHtml}</div>
    </div>
  `;
  };

  $('pendingList').innerHTML = pending.length
    ? pending.map(d => {
        const linked = Array.isArray(d.linkedAccounts) ? d.linkedAccounts : [];
        const historicalCascadeBtn = (d.wasEverApproved && linked.length > 0)
          ? `<button type="button" class="btn warn small" data-dev-action="REVOKE_CASCADE" data-dev-id="${esc(d.deviceId)}" title="Block device and restrict historical verified accounts">Revoke Device + Historical Accounts</button>`
          : '';
        return renderDeviceCard(d, `
          <button type="button" class="btn success small" data-dev-action="APPROVE" data-dev-id="${esc(d.deviceId)}" title="Allow this device to use AUREM">Approve</button>
          <button type="button" class="btn warn small" data-dev-action="APPROVE_PERMANENT" data-dev-id="${esc(d.deviceId)}" title="Grant durable permanent approval for this verified device">Approve Permanently</button>
          <button type="button" class="btn danger small" data-dev-action="REJECT" data-dev-id="${esc(d.deviceId)}" title="Block this device only (accounts stay active)">Reject Device Only</button>
          ${historicalCascadeBtn}
        `);
      }).join('')
    : '<p class="muted">No pending devices.</p>';

  if ($('permanentList')) {
    $('permanentList').innerHTML = permanent.length
      ? permanent.map(d => renderDeviceCard(d, `
          <button type="button" class="btn ghost small" data-dev-action="APPROVE" data-dev-id="${esc(d.deviceId)}" title="Switch from permanent trust to standard approval">Set Standard</button>
          <button type="button" class="btn danger small" data-dev-action="REVOKE_DEVICE_ONLY" data-dev-id="${esc(d.deviceId)}" title="Immediately revoke permanent trust and block this device">Revoke Permanent Device</button>
          <button type="button" class="btn danger small" data-dev-action="REVOKE_CASCADE" data-dev-id="${esc(d.deviceId)}" title="Revoke permanent device and restrict linked Google accounts">Revoke + Linked Accounts</button>
        `)).join('')
      : '<p class="muted">No permanently approved devices.</p>';
  }

  $('approvedList').innerHTML = approved.length
    ? approved.map(d => {
        const isPerm = d.trustLevel === 'PERMANENT';
        const upgradeBtn = !isPerm
          ? `<button type="button" class="btn warn small" data-dev-action="APPROVE_PERMANENT" data-dev-id="${esc(d.deviceId)}" title="Upgrade this device to durable permanent approval">Approve Permanently</button>`
          : '';
        return renderDeviceCard(d, `
          ${upgradeBtn}
          <button type="button" class="btn ghost small" data-dev-action="REVOKE_DEVICE_ONLY" data-dev-id="${esc(d.deviceId)}" title="Block only this phone; Google accounts remain active">Revoke</button>
          <button type="button" class="btn danger small" data-dev-action="REVOKE_CASCADE" data-dev-id="${esc(d.deviceId)}" title="Block device and choose whether to restrict linked Google accounts">Revoke Device + Linked Accounts</button>
        `);
      }).join('')
    : '<p class="muted">No approved devices.</p>';

  $('disabledList').innerHTML = disabled.length
    ? disabled.map(d => renderDeviceCard(d, `
        <button type="button" class="btn success small" data-dev-action="RESTORE_DEVICE_ONLY" data-dev-id="${esc(d.deviceId)}" title="Restore this device only; account restrictions stay active">Restore Device Only</button>
        <button type="button" class="btn warn small" data-dev-action="RESTORE_CASCADE" data-dev-id="${esc(d.deviceId)}" title="Restore device and clear cascade restrictions from this device">Restore Device + Linked Accounts</button>
      `)).join('')
    : '<p class="muted">No disabled devices.</p>';

  if ($('barcodePermissionsList')) {
    const entries = [];
    const seenKeys = new Set();
    for (const d of devices) {
      const perms = Array.isArray(d.barcodePermissions) ? d.barcodePermissions : [];
      for (const p of perms) {
        const key = `${d.deviceId}:${p.sub || p.email}`;
        seenKeys.add(key);
        entries.push({ device: d, perm: p, implicitNone: false });
      }
      if (d.status === 'APPROVED') {
        const linked = Array.isArray(d.linkedAccounts) ? d.linkedAccounts : [];
        for (const acc of linked) {
          const email = String(acc?.email || '').trim().toLowerCase();
          if (!email || email === 'mindforge8953@gmail.com') continue;
          const key = `${d.deviceId}:${acc.sub || email}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            entries.push({
              device: d,
              perm: {
                sub: acc.sub || '',
                email,
                name: acc.name || '',
                status: 'NONE',
                requestedAt: null,
                updatedAt: null,
                note: '',
                reason: 'No Barcode Generator access granted yet'
              },
              implicitNone: true
            });
          }
        }
      }
    }
    const order = { PENDING: 0, APPROVED: 1, PERMANENT: 2, REVOKED: 3, NONE: 4 };
    entries.sort((a, b) => (order[a.perm.status] ?? 9) - (order[b.perm.status] ?? 9));
    if ($('barcodePermissionsTag')) $('barcodePermissionsTag').textContent = String(entries.length);

    $('barcodePermissionsList').innerHTML = entries.length
      ? entries.map(({ device: d, perm: p }) => {
          const st = String(p.status || 'NONE').toUpperCase();
          const badgeCls = st === 'PERMANENT'
            ? 'permanent'
            : (st === 'APPROVED' ? 'good' : (st === 'PENDING' ? 'warn' : (st === 'REVOKED' ? 'bad' : '')));
          const btns = `
            ${st !== 'APPROVED' ? `<button type="button" class="btn success small" data-barcode-action="APPROVE_BARCODE" data-dev-id="${esc(d.deviceId)}" data-acc-sub="${esc(p.sub)}" data-acc-email="${esc(p.email)}">Approve Barcode</button>` : ''}
            ${st !== 'PERMANENT' ? `<button type="button" class="btn warn small" data-barcode-action="APPROVE_BARCODE_PERMANENT" data-dev-id="${esc(d.deviceId)}" data-acc-sub="${esc(p.sub)}" data-acc-email="${esc(p.email)}">Approve Permanently</button>` : ''}
            ${st === 'APPROVED' || st === 'PERMANENT' || st === 'PENDING' ? `<button type="button" class="btn danger small" data-barcode-action="REVOKE_BARCODE" data-dev-id="${esc(d.deviceId)}" data-acc-sub="${esc(p.sub)}" data-acc-email="${esc(p.email)}">Revoke Barcode Only</button>` : ''}
          `;
          return `
            <div class="device-row">
              <div class="device-info">
                <strong>${esc(p.email || p.sub)} · ${esc(d.label || 'Android Device')} [${esc(d.deviceIdShort)}] <span class="trust-badge ${badgeCls}">BARCODE: ${esc(st)}</span></strong>
                <div class="device-meta">
                  Device Status: <b>${esc(d.status)}</b>${p.requestedAt ? ` · Requested: ${fmtDate(p.requestedAt)}` : ''}${p.updatedAt ? ` · Updated: ${fmtDate(p.updatedAt)}` : ''}<br>
                  ${p.note ? `User Note: ${esc(p.note)} · ` : ''}${esc(p.reason || '')}
                </div>
              </div>
              <div class="device-actions">${btns}</div>
            </div>
          `;
        }).join('')
      : '<p class="muted">No employee Barcode Generator permissions or requests yet.</p>';
  }

  if ($('restrictedAccountsList')) {
    $('restrictedAccountsList').innerHTML = restrictedAccounts.length
      ? restrictedAccounts.map(acc => {
          const sources = Array.isArray(acc.sources) ? acc.sources : [];
          const hasDirect = sources.some(s => s.type === 'direct');
          const hasCascade = sources.some(s => s.type === 'device_cascade');
          const sourceDates = sources.map(s => s.at).filter(Boolean).sort();
          const dateRestricted = sourceDates[0] || acc.updatedAt;
          const primaryReason = sources.map(s => s.reason).filter(Boolean)[0] || 'Restricted by owner';
          const badges = sources.map(s => `
            <span class="source-badge ${s.type === 'direct' ? 'direct' : 'cascade'}">
              ${s.type === 'direct'
                ? `Direct restriction (${esc(s.reason || 'Restricted by owner')})`
                : `Device cascade: ${esc(s.sourceDeviceLabel || 'Device')} [${esc(s.sourceDeviceShort || '')}] (${esc(s.reason || 'Revoked')})`}
            </span>
          `).join('');
          return `
            <div class="device-row">
              <div class="device-info">
                <strong>${esc(acc.email || acc.sub || acc.key)} <span class="status-tag-active">RESTRICTED</span></strong>
                <div class="device-meta">
                  Google Subject: ${esc(acc.sub || 'Pending verified sign-in')} · Date Restricted: ${fmtDate(dateRestricted)} · Updated: ${fmtDate(acc.updatedAt)}<br>
                  Reason: ${esc(primaryReason)}
                </div>
                <div class="source-badges">${badges}</div>
              </div>
              <div class="device-actions">
                ${hasDirect
                  ? `<button type="button" class="btn success small" data-acc-restore="${esc(acc.key)}" data-acc-clear-all="false">RESTORE (Remove Direct)</button>`
                  : ''}
                ${hasCascade
                  ? `<button type="button" class="btn warn small" data-acc-restore="${esc(acc.key)}" data-acc-clear-all="true">RESTORE GOOGLE ACCOUNT (Clear All)</button>`
                  : ''}
              </div>
            </div>
          `;
        }).join('')
      : '<p class="muted">No restricted Google accounts.</p>';
  }

  const history = Array.isArray(data.history) ? data.history : [];
  fullHistoryCache = null;
  if ($('recentActivityPreview')) {
    const recent = history.slice(0, 4);
    $('recentActivityPreview').innerHTML = recent.length
      ? recent.map(h => `
          <div class="recent-preview-item">
            <b>${esc(h.type)}</b> · ${fmtDate(h.at)}${h.deviceIdShort ? ` · ${esc(h.deviceLabel || 'Device')} [${esc(h.deviceIdShort)}]` : ''}${h.accountEmail ? ` · ${esc(h.accountEmail)}` : ''}
          </div>
        `).join('')
      : '<span class="muted">No recent events recorded yet.</span>';
  }
  renderHistoryRows(history);
  return true;
}

function handleApiError(prefix, err) {
  if (err?.handledSession) return;
  if (err?.status === 401) {
    handleSessionExpired('Your Google Sign-In session expired or is invalid. Please sign in again.');
    return;
  }
  if (err?.status === 403 && err?.code !== 'REAUTH_REQUIRED') {
    handleUnauthorized(err.message || 'Only mindforge8953@gmail.com may access Owner Control.');
    return;
  }
  setStatus(`${prefix}: ${formatConnectionError(err)}`, 'error');
}

async function withActionLock(lockKey, btnEl, fn) {
  if (inFlightActions.has(lockKey)) return;
  inFlightActions.add(lockKey);
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.setAttribute('aria-busy', 'true');
  }
  try {
    return await fn();
  } finally {
    inFlightActions.delete(lockKey);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.removeAttribute('aria-busy');
    }
  }
}

async function loadOverview() {
  const seq = ++overviewRequestSeq;
  return withActionLock('overview', $('refreshOverviewBtn'), async () => {
    try {
      setStatus('Loading AUREM Owner Control state…');
      const data = await apiFetch('/api/admin/overview');
      if (seq !== overviewRequestSeq) return;
      renderOverview(data);
      setStatus(`Connected as authorized AUREM owner (${ownerEmail}).`, 'good');
    } catch (err) {
      handleApiError('Owner Control error', err);
    }
  });
}

async function loadFullHistory() {
  return withActionLock('history', $('loadFullHistoryBtn'), async () => {
    try {
      const data = await apiFetch('/api/admin/history');
      if (Array.isArray(data.history)) {
        fullHistoryCache = data.history;
        renderHistoryRows(data.history);
        setStatus(`Loaded ${data.history.length} audit history record(s).`, 'good');
      }
    } catch (err) {
      handleApiError('History load failed', err);
    }
  });
}

async function runDeviceAction(deviceId, action, reason = '', extraBody = {}, triggerBtn = null) {
  return withActionLock(`dev:${deviceId}:${action}`, triggerBtn, async () => {
    try {
      const data = await apiFetch('/api/admin/device/action', {
        method: 'POST',
        body: { deviceId, action, reason, ...extraBody }
      });
      renderOverview(data);
      setStatus(`Device action ${action} applied (Policy Rev #${data.policyRevision || '?'}).`, 'good');
      return { ok: true };
    } catch (err) {
      if (err?.status === 409 && err?.code === 'LINKED_ACCOUNTS_CHANGED' && err?.payload?.overview) {
        renderOverview(err.payload.overview);
        openRevokeCascadeModal(deviceId, err.message);
        return { ok: false, stalePreview: true };
      }
      handleApiError('Device action failed', err);
      return { ok: false };
    }
  });
}

async function runAccountAction(payload, triggerBtn = null) {
  return withActionLock(`acc:${payload.action}`, triggerBtn, async () => {
    try {
      const data = await apiFetch('/api/admin/account/action', {
        method: 'POST',
        body: payload
      });
      renderOverview(data);
      setStatus(`Account action ${payload.action} applied (Policy Rev #${data.policyRevision || '?'}).`, 'good');
      return true;
    } catch (err) {
      handleApiError('Account action failed', err);
      return false;
    }
  });
}

async function runBarcodeAction(payload, triggerBtn = null) {
  return withActionLock(`barcode:${payload.deviceId}:${payload.accountSub || payload.accountEmail}:${payload.action}`, triggerBtn, async () => {
    try {
      const data = await apiFetch('/api/admin/barcode/action', {
        method: 'POST',
        body: payload
      });
      renderOverview(data);
      setStatus(`Barcode Generator permission ${payload.action} applied (Policy Rev #${data.policyRevision || '?'}).`, 'good');
      return true;
    } catch (err) {
      handleApiError('Barcode permission action failed', err);
      return false;
    }
  });
}

function getLinkedAccountKeys(linked) {
  return Array.from(
    new Set(
      (Array.isArray(linked) ? linked : [])
        .map(a => String(a?.sub || (a?.email ? `email:${String(a.email).trim().toLowerCase()}` : '')).trim())
        .filter(Boolean)
    )
  ).sort();
}

function openRevokeCascadeModal(deviceId, staleWarning = '') {
  const dev = (lastOverview?.devices || []).find(d => d.deviceId === deviceId);
  if (!dev) return;
  pendingCascadeDeviceId = deviceId;
  const linked = Array.isArray(dev.linkedAccounts) ? dev.linkedAccounts : (Array.isArray(dev.accounts) ? dev.accounts : []);
  pendingCascadeExpectedSubs = getLinkedAccountKeys(linked);

  if ($('revokeCascadeSummary')) {
    const unapprovedNote = (dev.status !== 'APPROVED' && dev.lastAttemptAccount?.email && !linked.some(a => a.email === dev.lastAttemptAccount.email))
      ? ` Unapproved attempt (${dev.lastAttemptAccount.email}) is NOT linked and will NOT be restricted.`
      : '';
    $('revokeCascadeSummary').textContent =
      `Selected Device: ${dev.label || 'Device'} (${dev.deviceIdShort}). Warning: Revoking this device and its historical verified accounts will block this phone AND restrict ${linked.length} verified linked Google account(s) across other phones.${unapprovedNote}`;
  }
  if ($('revokeCascadeAccountsPreview')) {
    $('revokeCascadeAccountsPreview').innerHTML = linked.length
      ? linked.map(a => `<div>• <b>${esc(a.email)}</b> (sub: ${esc(a.sub || '—')})</div>`).join('')
      : '<div class="muted">No verified Google accounts linked to this device yet; only the device will be revoked.</div>';
  }
  const staleEl = $('revokeCascadeStaleNotice');
  if (staleEl) {
    if (staleWarning) {
      staleEl.textContent = staleWarning;
      staleEl.classList.remove('hidden');
    } else {
      staleEl.textContent = '';
      staleEl.classList.add('hidden');
    }
  }
  if ($('revokeCascadeReasonInput')) $('revokeCascadeReasonInput').value = '';
  const modal = $('revokeCascadeModal');
  if (modal && !modal.open) modal.showModal();
}

function clearDisableAllReauth() {
  activeReauthChallengeId = '';
  activeReauthNonce = '';
  activeReauthIdToken = '';
  if ($('disableAllReauthSlot')) $('disableAllReauthSlot').innerHTML = '';
  const st = $('disableAllReauthStatus');
  if (st) {
    st.textContent = 'Awaiting fresh interactive Google confirmation…';
    st.className = 'notice warn';
  }
  updateDisableAllButtonState();
}

export function validateDisableAllReauthToken(freshJwt, sessionToken, expectedNonce) {
  const token = String(freshJwt || '').trim();
  const nonceRequired = String(expectedNonce || '').trim();
  if (!token) {
    return { ok: false, error: 'Google confirmation did not return an ID token.' };
  }
  if (token === String(sessionToken || '').trim()) {
    return { ok: false, error: 'Received session token instead of fresh confirmation. Sign out and sign back in, then try again.' };
  }
  const claims = parseJwt(token);
  const tokenNonce = String(claims.nonce || '').trim();
  if (!nonceRequired || !tokenNonce) {
    return { ok: false, error: 'Google confirmation did not include the required signed challenge nonce. Disable All Devices cannot proceed safely.' };
  }
  if (tokenNonce !== nonceRequired) {
    return { ok: false, error: 'Fresh confirmation nonce did not match the server challenge. Close and reopen this dialog.' };
  }
  return { ok: true, claims };
}

function updateDisableAllButtonState() {
  const btn = $('confirmDisableAllBtn');
  if (!btn) return;
  const typed = String($('disableAllConfirmInput')?.value || '').trim();
  const tokenCheck = validateDisableAllReauthToken(activeReauthIdToken, sessionToken, activeReauthNonce);
  const hasReauth = !!(activeReauthChallengeId && tokenCheck.ok);
  btn.disabled = !(hasReauth && typed === 'DISABLE ALL DEVICES');
}

async function openDisableAllModal() {
  clearDisableAllReauth();
  if ($('disableAllReasonInput')) $('disableAllReasonInput').value = '';
  if ($('disableAllConfirmInput')) $('disableAllConfirmInput').value = '';
  $('disableAllModal')?.showModal();

  try {
    const challenge = await apiFetch('/api/admin/reauth-challenge', { method: 'POST', body: {} });
    activeReauthChallengeId = String(challenge.challengeId || '');
    activeReauthNonce = String(challenge.nonce || '');
    renderDisableAllReauthButton();
  } catch (err) {
    const st = $('disableAllReauthStatus');
    if (st) {
      st.textContent = `Could not start fresh reauthentication challenge: ${formatConnectionError(err)}`;
      st.className = 'notice error';
    }
    handleApiError('Reauthentication setup failed', err);
  }
}

function renderDisableAllReauthButton() {
  const slot = $('disableAllReauthSlot');
  if (!slot || !activeReauthNonce) return;
  const clientId = String($('clientIdInput')?.value || DEFAULT_CLIENT_ID).trim();
  if (!window.google?.accounts?.id) {
    if ($('disableAllReauthStatus')) {
      $('disableAllReauthStatus').textContent = 'Google Identity script not ready. Check internet access and reopen dialog.';
      $('disableAllReauthStatus').className = 'notice error';
    }
    return;
  }
  slot.innerHTML = '';
  // Disable Chrome One Tap auto-select so owner must interactively confirm in Google prompt
  window.google.accounts.id.disableAutoSelect();
  window.google.accounts.id.initialize({
    client_id: clientId,
    auto_select: false,
    nonce: activeReauthNonce,
    callback: response => {
      const freshJwt = String(response?.credential || '');
      const statusEl = $('disableAllReauthStatus');
      const check = validateDisableAllReauthToken(freshJwt, sessionToken, activeReauthNonce);
      if (!check.ok) {
        activeReauthIdToken = '';
        if (statusEl) {
          statusEl.textContent = check.error;
          statusEl.className = 'notice error';
        }
        updateDisableAllButtonState();
        return;
      }
      activeReauthIdToken = freshJwt;
      if (statusEl) {
        statusEl.textContent = `Fresh confirmation verified for ${String(check.claims.email || ownerEmail)} (valid 3 min). Now type DISABLE ALL DEVICES below.`;
        statusEl.className = 'notice good';
      }
      updateDisableAllButtonState();
    }
  });
  window.google.accounts.id.renderButton(slot, {
    theme: 'outline',
    size: 'large',
    text: 'continue_with',
    shape: 'rectangular'
  });
}

function initGoogleIdentity() {
  const clientId = String($('clientIdInput')?.value || DEFAULT_CLIENT_ID).trim();
  const slot = $('gsiButtonSlot');
  if (!window.google?.accounts?.id || !slot) return;
  slot.innerHTML = '';
  window.google.accounts.id.initialize({
    client_id: clientId,
    callback: async response => {
      const googleJwt = String(response?.credential || '');
      const claims = parseJwt(googleJwt);
      ownerEmail = String(claims.email || '').toLowerCase();
      try {
        setStatus('Creating 7-day Worker-validated Owner session…');
        await exchangeGoogleTokenForSession(googleJwt);
        await loadOverview();
      } catch (err) {
        handleApiError('Owner sign-in failed', err);
      }
    }
  });
  window.google.accounts.id.renderButton(slot, {
    theme: 'filled_black',
    size: 'large',
    text: 'signin_with',
    shape: 'pill'
  });
}

function wireEvents() {
  const savedWorker = localStorage.getItem(STORAGE_WORKER_KEY) || DEFAULT_WORKER_URL;
  const savedClient = localStorage.getItem(STORAGE_CLIENT_KEY) || DEFAULT_CLIENT_ID;
  if ($('workerUrlInput')) $('workerUrlInput').value = savedWorker;
  if ($('clientIdInput')) $('clientIdInput').value = savedClient;

  const storedSession = readStoredSession();
  const activeWorkerCheck = validateWorkerUrl(savedWorker);
  if (storedSession && activeWorkerCheck.ok && (!storedSession.workerBase || storedSession.workerBase === activeWorkerCheck.base)) {
    sessionToken = storedSession.sessionToken;
    sessionExpiresAtMs = storedSession.expiresAtMs;
    ownerEmail = storedSession.ownerEmail || '';
    if ($('ownerEmailText')) $('ownerEmailText').textContent = ownerEmail || 'mindforge8953@gmail.com';
    updateAuthShellUi(true);
    loadOverview();
  } else {
    updateAuthShellUi(false);
  }

  $('saveConfigBtn')?.addEventListener('click', async () => {
    const rawUrl = $('workerUrlInput')?.value || '';
    const check = validateWorkerUrl(rawUrl);
    if (!check.ok) {
      setStatus(check.error, 'error');
      return;
    }
    await withActionLock('save-config', $('saveConfigBtn'), async () => {
      localStorage.setItem(STORAGE_WORKER_KEY, check.base);
      if ($('workerUrlInput')) $('workerUrlInput').value = check.base;
      localStorage.setItem(STORAGE_CLIENT_KEY, String($('clientIdInput')?.value || DEFAULT_CLIENT_ID).trim());
      currentPolicyRevision = 0;
      initGoogleIdentity();
      setStatus('Checking Worker /health endpoint…');
      const health = await testWorkerHealth(check.base);
      if (!health.ok) {
        setStatus(health.error, 'error');
        return;
      }
      setStatus(`Worker URL verified (${check.base}).`, 'good');
      if (sessionToken) await loadOverview();
    });
  });

  $('refreshOverviewBtn')?.addEventListener('click', loadOverview);
  $('loadFullHistoryBtn')?.addEventListener('click', loadFullHistory);
  $('historyFilterSelect')?.addEventListener('change', () => {
    const list = fullHistoryCache || lastOverview?.history || [];
    renderHistoryRows(list);
  });
  $('jumpHistoryBtn')?.addEventListener('click', () => {
    $('accessHistorySection')?.scrollIntoView({ behavior: 'smooth' });
  });

  $('ownerSignOutBtn')?.addEventListener('click', async () => {
    const tokenToRevoke = sessionToken;
    const workerBase = getWorkerBase();
    sessionToken = '';
    sessionExpiresAtMs = 0;
    ownerEmail = '';
    clearStoredSession();
    updateAuthShellUi(false);
    resetAdminUi('SIGN IN REQUIRED');
    window.google?.accounts?.id?.disableAutoSelect();
    initGoogleIdentity();
    setStatus('Signed out of Owner Control dashboard.');
    if (tokenToRevoke && workerBase) {
      fetch(`${workerBase}/api/admin/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${tokenToRevoke}` },
        body: '{}'
      }).catch(() => {});
    }
  });

  $('enableAllBtn')?.addEventListener('click', async () => {
    await withActionLock('global-enable', $('enableAllBtn'), async () => {
      try {
        const data = await apiFetch('/api/admin/global', {
          method: 'POST',
          body: { action: 'ENABLE_ALL', reason: 'Enabled by owner via dashboard' }
        });
        renderOverview(data);
        setStatus('Global status set to ACTIVE — AUREM ACCESS ENABLED.', 'good');
      } catch (err) {
        handleApiError('Global enable failed', err);
      }
    });
  });

  $('disableAllBtn')?.addEventListener('click', openDisableAllModal);
  $('disableAllConfirmInput')?.addEventListener('input', updateDisableAllButtonState);

  $('cancelDisableAllBtn')?.addEventListener('click', () => {
    clearDisableAllReauth();
    $('disableAllModal')?.close();
    initGoogleIdentity();
  });

  $('disableAllForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const confirmText = String($('disableAllConfirmInput')?.value || '').trim();
    if (confirmText !== 'DISABLE ALL DEVICES') {
      setStatus('Type exact confirmation text "DISABLE ALL DEVICES".', 'error');
      return;
    }
    const reauthCheck = validateDisableAllReauthToken(activeReauthIdToken, sessionToken, activeReauthNonce);
    if (!activeReauthChallengeId || !reauthCheck.ok) {
      setStatus(reauthCheck.error || 'Complete fresh Google confirmation inside the Disable All dialog first.', 'error');
      return;
    }
    await withActionLock('global-disable', $('confirmDisableAllBtn'), async () => {
      try {
        const data = await apiFetch('/api/admin/global', {
          method: 'POST',
          body: {
            action: 'DISABLE_ALL',
            confirmText,
            challengeId: activeReauthChallengeId,
            reauthIdToken: activeReauthIdToken,
            reason: String($('disableAllReasonInput')?.value || '').trim() || 'Globally disabled by owner'
          }
        });
        clearDisableAllReauth();
        $('disableAllModal')?.close();
        initGoogleIdentity();
        renderOverview(data);
        setStatus('DISABLED — ALL AUREM DEVICES BLOCKED.', 'warn');
      } catch (err) {
        if (err.code === 'REAUTH_REQUIRED') {
          clearDisableAllReauth();
          setStatus(err.message, 'error');
          openDisableAllModal();
        } else {
          $('disableAllModal')?.close();
          initGoogleIdentity();
          handleApiError('Global disable failed', err);
        }
      }
    });
  });

  $('cancelRevokeCascadeBtn')?.addEventListener('click', () => {
    pendingCascadeDeviceId = '';
    pendingCascadeExpectedSubs = [];
    $('revokeCascadeModal')?.close();
  });

  $('revokeCascadeForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const targetId = pendingCascadeDeviceId;
    const expectedSubs = [...pendingCascadeExpectedSubs];
    const reason = String($('revokeCascadeReasonInput')?.value || '').trim();
    if (!targetId) return;
    const res = await runDeviceAction(
      targetId,
      'REVOKE_CASCADE',
      reason,
      { expectedLinkedSubs: expectedSubs },
      $('confirmRevokeCascadeBtn')
    );
    if (!res?.stalePreview) {
      pendingCascadeDeviceId = '';
      pendingCascadeExpectedSubs = [];
      $('revokeCascadeModal')?.close();
    }
  });

  $('directRestrictForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const email = String($('restrictEmailInput')?.value || '').trim();
    const reason = String($('restrictReasonInput')?.value || '').trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setStatus('Enter a valid Google email address to restrict.', 'error');
      return;
    }
    const ok = await runAccountAction({ action: 'RESTRICT_ACCOUNT', email, reason }, $('restrictAccountBtn'));
    if (ok) {
      if ($('restrictEmailInput')) $('restrictEmailInput').value = '';
      if ($('restrictReasonInput')) $('restrictReasonInput').value = '';
    }
  });

  document.body.addEventListener('click', e => {
    const devBtn = e.target.closest('[data-dev-action]');
    if (devBtn) {
      const action = devBtn.dataset.devAction;
      const deviceId = devBtn.dataset.devId;
      if (!deviceId || !action) return;

      if (action === 'REVOKE_CASCADE') {
        openRevokeCascadeModal(deviceId);
        return;
      }
      runDeviceAction(deviceId, action, '', {}, devBtn);
      return;
    }

    const barcodeBtn = e.target.closest('[data-barcode-action]');
    if (barcodeBtn) {
      const action = barcodeBtn.dataset.barcodeAction;
      const deviceId = barcodeBtn.dataset.devId;
      const accountSub = barcodeBtn.dataset.accSub || '';
      const accountEmail = barcodeBtn.dataset.accEmail || '';
      if (!deviceId || !action) return;
      runBarcodeAction({ deviceId, action, accountSub, accountEmail }, barcodeBtn);
      return;
    }

    const accBtn = e.target.closest('[data-acc-restore]');
    if (accBtn) {
      const accountKey = accBtn.dataset.accRestore;
      const clearAllSources = accBtn.dataset.accClearAll === 'true';
      runAccountAction({ action: 'RESTORE_ACCOUNT', accountKey, clearAllSources }, accBtn);
    }
  });
}

if (typeof document !== 'undefined') {
  wireEvents();
  window.addEventListener('load', () => {
    initGoogleIdentity();
    setTimeout(initGoogleIdentity, 700);
  });
}
