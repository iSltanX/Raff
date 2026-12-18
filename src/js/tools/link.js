// Links (feature 17): read on this Mac only, never visited. The cleaned link
// is cut out of the original text, so path, kept values, their encoding and
// the `#` anchor come through byte for byte. Pure.

import { SIGNED_PARAMS, TRACKING_PARAMS, TRACKING_PREFIXES } from './link-params.js';

const nameOf = (pair) => {
  const raw = pair.split('=', 1)[0].replace(/\+/gu, ' ');
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
};

const tracked = (name) => TRACKING_PARAMS.includes(name) || TRACKING_PREFIXES.some((p) => name.startsWith(p));

/** The host as written: no user, no port, IDNs left readable. */
function hostOf(url) {
  const authority = url.replace(/^[a-z]+:\/\//iu, '').split(/[/?#\\]/u, 1)[0];
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  return host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':', 1)[0];
}

function markdown(url, host) {
  const target = /[\s()<>]/u.test(url) ? `<${url.replace(/</gu, '%3C').replace(/>/gu, '%3E')}>` : url;
  return `[${host.replace(/([\\[\]])/gu, '\\$1')}](${target})`;
}

/**
 * `{ original, cleaned, removed, signed, preferred, domain, markdown }` when
 * `text` is exactly one web link, else null. `preferred` is the cleaned link,
 * except for a signed or temporary one, which keeps its original.
 */
export function analyzeLink(text) {
  const original = String(text ?? '').trim();
  if (!/^(?:https?:\/\/|www\.)\S+$/iu.test(original)) return null;
  try {
    new URL(/^www\./iu.test(original) ? `https://${original}` : original);
  } catch {
    return null;
  }
  const hashAt = original.indexOf('#');
  const anchor = hashAt < 0 ? '' : original.slice(hashAt);
  const beforeAnchor = hashAt < 0 ? original : original.slice(0, hashAt);
  const queryAt = beforeAnchor.indexOf('?');
  const base = queryAt < 0 ? beforeAnchor : beforeAnchor.slice(0, queryAt);
  const pairs = queryAt < 0 ? [] : beforeAnchor.slice(queryAt + 1).split('&');

  const names = pairs.map(nameOf);
  const removed = names.filter(tracked);
  const kept = pairs.filter((_, i) => !tracked(names[i]));
  const cleaned = removed.length === 0 ? original : base + (kept.length ? `?${kept.join('&')}` : '') + anchor;
  const signed = names.some((name) => SIGNED_PARAMS.includes(name));
  const preferred = signed ? original : cleaned;
  const domain = hostOf(original);
  return { original, cleaned, removed, signed, preferred, domain, markdown: markdown(preferred, domain) };
}
