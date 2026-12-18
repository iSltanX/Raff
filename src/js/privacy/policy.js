// «سياسة كل تطبيق» (feature 20, 4.1): the shape Settings edits, as Rust's
// `capture_policy::AppPolicy` keeps it, and the pure steps that change a
// list of them. Rust normalizes again on save; this keeps the window honest
// about what it shows.
//
//   { bundleId, name, capture, storage: 'disk' | 'memory',
//     retention: { kind: 'general' } | { kind: 'days', days } |
//                { kind: 'lock' } | { kind: 'session' } }

export const STORAGES = Object.freeze(['disk', 'memory']);

/** The retentions, in the order offered. `session` is memory's alone. */
export const RETENTIONS = Object.freeze(['general', 'days', 'lock', 'session']);

export const MAX_DAYS = 3650;
export const DEFAULT_DAYS = 30;

/** A new policy for an app: captured, on disk, the general limits — the
 *  same as having none, until the user changes one of the three. */
export function newPolicy(bundleId, name = '') {
  return { bundleId: String(bundleId).trim(), name: String(name ?? '').trim(), capture: true, storage: 'disk', retention: { kind: 'general' } };
}

/** Days as kept: a whole number from 1 to `MAX_DAYS`. */
export function clampDays(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_DAYS;
  return Math.min(MAX_DAYS, Math.max(1, n));
}

/** A policy made consistent: «حتى إنهاء الجلسة» is memory's alone, and
 *  memory has no «general» limits on disk to fall back on. */
export function normalizePolicy(policy) {
  const next = { ...newPolicy(policy.bundleId, policy.name), ...policy };
  next.capture = next.capture !== false;
  next.storage = STORAGES.includes(next.storage) ? next.storage : 'disk';
  const kind = RETENTIONS.includes(next.retention?.kind) ? next.retention.kind : 'general';
  next.retention = kind === 'days' ? { kind, days: clampDays(next.retention.days) } : { kind };
  if (kind === 'session') next.storage = 'memory';
  return next;
}

/** `list` with `policy` in its app's place, or added at the end. */
export function upsertPolicy(list, policy) {
  const next = normalizePolicy(policy);
  const at = (list ?? []).findIndex((p) => p.bundleId === next.bundleId);
  if (at === -1) return [...(list ?? []), next];
  return list.map((p, i) => (i === at ? next : p));
}

export function removePolicy(list, bundleId) {
  return (list ?? []).filter((p) => p.bundleId !== bundleId);
}

/** One change to an app's policy, from Settings' controls. */
export function changePolicy(policy, change) {
  const next = { ...policy, ...change };
  if (change.retentionKind) {
    next.retention = change.retentionKind === 'days' ? { kind: 'days', days: clampDays(change.days ?? policy.retention?.days ?? DEFAULT_DAYS) } : { kind: change.retentionKind };
    delete next.retentionKind;
    delete next.days;
  } else if (change.days !== undefined && policy.retention?.kind === 'days') {
    next.retention = { kind: 'days', days: clampDays(change.days) };
    delete next.days;
  }
  // Leaving memory for disk: «حتى إنهاء الجلسة» cannot follow it there; and
  // memory has no general limits on disk: it lasts until رفّ quits.
  if (change.storage === 'disk' && next.retention.kind === 'session') next.retention = { kind: 'general' };
  if (change.storage === 'memory' && next.retention.kind === 'general') next.retention = { kind: 'session' };
  return normalizePolicy(next);
}

/** The retentions a storage offers. */
export function retentionsFor(storage) {
  return storage === 'memory' ? RETENTIONS.filter((kind) => kind !== 'general') : RETENTIONS.filter((kind) => kind !== 'session');
}

/** What «استبعد هذا التطبيق» acts on for `item`: its app, or `null` when
 *  the copy's source is not known — then the panel says so. */
export function exclusionTarget(item) {
  const bundleId = String(item?.sourceAppBundleId ?? '').trim();
  if (!bundleId) return null;
  return { bundleId, name: String(item.sourceApp ?? '').trim() || bundleId };
}
