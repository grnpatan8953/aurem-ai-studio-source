/* Shared Android Reminder helper for Offer Manager and VKF9 Manager.
 * Uses a single native AlarmManager + BroadcastReceiver + NotificationChannel engine
 * exposed through window.AUREMNative. Honestly reports permission & exact-alarm limits.
 */

export const DEFAULT_REMINDER_TIME = '21:00';

export function hasNativeReminders() {
  return typeof window !== 'undefined' && typeof window.AUREMNative?.scheduleReminder === 'function';
}

export function getReminderPermissionStatus() {
  if (!hasNativeReminders() || typeof window.AUREMNative?.getNotificationPermissionStatus !== 'function') {
    return {
      platform: 'web',
      notificationsEnabled: false,
      needsRuntimePermission: false,
      exactAlarmsAllowed: false,
      message: 'Local OS notifications are available in the AUREM Android app.'
    };
  }
  try {
    const raw = window.AUREMNative.getNotificationPermissionStatus();
    const parsed = JSON.parse(raw || '{}');
    return {
      platform: 'android',
      notificationsEnabled: !!parsed.notificationsEnabled,
      needsRuntimePermission: !!parsed.needsRuntimePermission,
      exactAlarmsAllowed: !!parsed.exactAlarmsAllowed
    };
  } catch {
    return { platform: 'android', notificationsEnabled: false, needsRuntimePermission: false, exactAlarmsAllowed: false };
  }
}

export function requestReminderPermission() {
  if (typeof window !== 'undefined' && typeof window.AUREMNative?.requestNotificationPermission === 'function') {
    try {
      window.AUREMNative.requestNotificationPermission();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function buildReminderTimestampMs(dateStr, timeStr = DEFAULT_REMINDER_TIME) {
  const d = String(dateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const rawTime = String(timeStr || DEFAULT_REMINDER_TIME).trim();
  const tm = /^(\d{2}):(\d{2})$/.exec(rawTime) ? rawTime : DEFAULT_REMINDER_TIME;
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = tm.split(':').map(Number);
  if (!y || m < 1 || m > 12 || day < 1 || day > 31 || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  const dt = new Date(y, m - 1, day, hh, mm, 0, 0);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.getTime();
}

export function formatReminderLabel(dateStr, timeStr = DEFAULT_REMINDER_TIME) {
  const ts = buildReminderTimestampMs(dateStr, timeStr);
  if (!ts) return '';
  const dt = new Date(ts);
  const d = dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
  const t = dt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${d}, ${t}`;
}

export function scheduleSharedReminder({ id, module = 'offers', refId = '', title, body, triggerAtMs }) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, error: 'Missing reminder ID.' };
  const ts = Number(triggerAtMs);
  if (!Number.isFinite(ts) || ts <= Date.now()) {
    return { ok: false, error: 'Choose a future reminder date and time.' };
  }
  if (!hasNativeReminders()) {
    return {
      ok: true,
      id: cleanId,
      mode: 'saved_only',
      notificationsEnabled: false,
      message: 'Reminder time saved in app history (notifications require the AUREM Android app).'
    };
  }
  try {
    const raw = window.AUREMNative.scheduleReminder(JSON.stringify({
      id: cleanId,
      module: String(module || 'offers'),
      refId: String(refId || ''),
      title: String(title || 'AUREM Reminder'),
      body: String(body || 'Tap to open due items.'),
      triggerAtMs: Math.round(ts)
    }));
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : { ok: false, error: 'Unexpected reminder response.' };
  } catch (e) {
    return { ok: false, error: e?.message || 'Failed to schedule reminder.' };
  }
}

export function cancelSharedReminder(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false };
  if (!hasNativeReminders() || typeof window.AUREMNative?.cancelReminder !== 'function') {
    return { ok: true, mode: 'local_only' };
  }
  try {
    const raw = window.AUREMNative.cancelReminder(cleanId);
    return JSON.parse(raw || '{"ok":true}');
  } catch (e) {
    return { ok: false, error: e?.message || 'Failed to cancel reminder.' };
  }
}

export function listSharedReminders() {
  if (!hasNativeReminders() || typeof window.AUREMNative?.listReminders !== 'function') return [];
  try {
    const raw = window.AUREMNative.listReminders();
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
