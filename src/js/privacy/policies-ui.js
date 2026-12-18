// «سياسة كل تطبيق» in Settings › الخصوصية (feature 20, 4.1): the apps with a
// policy of their own, each with its three choices — capture, where it is
// kept, how long — and «راجع ما حُفظ», which counts what is held from it and
// offers to forget it, a decision of its own behind a confirmation.
//
// Drawn here rather than in settings.html, under the group of what is never
// saved; mounted and redrawn by `settings/privacy.js`. App names and bundle
// ids are the apps' own: written as text, never translated.

import { api } from '../store.js';
import { formatNumber, t } from '../i18n.js';
import { askConfirm } from '../settings/dialog.js';
import { el, save, showDataStatus, state } from '../settings/core.js';
import { changePolicy, newPolicy, removePolicy, retentionsFor, upsertPolicy } from './policy.js';

const isolate = (text) => `\u2068${text}\u2069`;

let root = null;
let listEl = null;
let emptyEl = null;
let pickerEl = null;
let addEl = null;
let openEl = null;
let addRowEl = null;
let errorEl = null;
/** What «راجع ما حُفظ» last found, by app, until the next redraw of it. */
const reviewed = new Map();

function node(tag, className, attrs = {}) {
  const made = document.createElement(tag);
  if (className) made.className = className;
  for (const [name, value] of Object.entries(attrs)) made.setAttribute(name, value);
  return made;
}

function text(tag, className, words, attrs = {}) {
  const made = node(tag, className, attrs);
  made.textContent = words;
  return made;
}

const policies = () => state.settings?.appPolicies ?? [];

/** Saves `next` in its app's place. */
function savePolicy(next) {
  return save((current) => ({ appPolicies: upsertPolicy(current?.appPolicies ?? [], next) }));
}

function select(key, options, value, label) {
  const wrap = node('div', 'select-wrap');
  const choice = node('select', 'select', { 'aria-label': label, 'data-policy-key': key });
  for (const [optionValue, words] of options) {
    const option = text('option', '', words, { value: optionValue });
    choice.append(option);
  }
  choice.value = value;
  wrap.append(choice);
  return { wrap, choice };
}

function drawRow(policy) {
  const id = policy.bundleId;
  const name = policy.name || id;
  const row = node('li', 'policy-row', { 'data-bundle-id': id });

  const label = node('div', 'row-label');
  label.append(text('span', 'label-title', name, { dir: 'auto' }), text('span', 'label-sub bundle', id, { dir: 'ltr' }));

  const capture = node('button', 'checkbox', {
    type: 'button',
    role: 'checkbox',
    'aria-checked': String(policy.capture),
    'aria-label': `${t('privacy.policies.capture')}: ${name}`,
    'data-policy-key': `${id}:capture`,
  });
  capture.addEventListener('click', () => savePolicy(changePolicy(policy, { capture: !policy.capture })));
  const captureWrap = node('span', 'policy-capture');
  captureWrap.append(capture, text('span', '', t('privacy.policies.capture'), { 'aria-hidden': 'true' }));

  const storage = select(
    `${id}:storage`,
    ['disk', 'memory'].map((kind) => [kind, t(`privacy.policies.storage.${kind}`)]),
    policy.storage,
    `${t('privacy.policies.storage')}: ${name}`
  );
  storage.choice.disabled = !policy.capture;
  storage.choice.addEventListener('change', () => savePolicy(changePolicy(policy, { storage: storage.choice.value })));

  const retention = select(
    `${id}:retention`,
    retentionsFor(policy.storage).map((kind) => [kind, t(`privacy.policies.retention.${kind}`)]),
    policy.retention.kind,
    `${t('privacy.policies.retention')}: ${name}`
  );
  retention.choice.disabled = !policy.capture;
  retention.choice.addEventListener('change', () => savePolicy(changePolicy(policy, { retentionKind: retention.choice.value })));

  const days = node('input', 'text-input policy-days is-latin', {
    type: 'number',
    min: '1',
    max: '3650',
    step: '1',
    dir: 'ltr',
    inputmode: 'numeric',
    'aria-label': `${t('privacy.policies.days')}: ${name}`,
    'data-policy-key': `${id}:days`,
  });
  days.value = String(policy.retention.days ?? '');
  days.hidden = policy.retention.kind !== 'days' || !policy.capture;
  days.addEventListener('change', () => savePolicy(changePolicy(policy, { days: days.value })));

  const controls = node('div', 'policy-controls');
  controls.append(captureWrap, storage.wrap, retention.wrap, days);

  const review = text('button', 'push-btn', t('privacy.policies.review'), { type: 'button', 'data-policy-key': `${id}:review` });
  review.addEventListener('click', () => void reviewSaved(policy));
  const remove = text('button', 'remove-excluded', '×', {
    type: 'button',
    'aria-label': t('privacy.policies.remove', { app: name }),
    'data-policy-key': `${id}:remove`,
  });
  remove.addEventListener('click', () => save((current) => ({ appPolicies: removePolicy(current?.appPolicies ?? [], id) })));
  const head = node('div', 'policy-head');
  head.append(label, review, remove);

  row.append(head, controls);
  if (policy.storage === 'memory' && policy.capture) row.append(text('p', 'policy-note', t('privacy.policies.memoryNote'), { dir: 'auto' }));
  const found = reviewed.get(id);
  if (found) row.append(drawReview(policy, found));
  return row;
}

/** The counts «راجع ما حُفظ» found, and «احذف ما حُفظ منه» when there is
 *  something to forget. */
function drawReview(policy, saved) {
  const name = policy.name || policy.bundleId;
  const box = node('div', 'policy-saved', { role: 'status' });
  box.append(
    text(
      'span',
      'label-sub',
      t('privacy.policies.saved', {
        app: isolate(name),
        disk: formatNumber(saved.onDisk ?? 0),
        memory: formatNumber(saved.inMemory ?? 0),
        pinned: formatNumber(saved.pinned ?? 0),
      }),
      { dir: 'auto' }
    )
  );
  const count = (saved.onDisk ?? 0) + (saved.inMemory ?? 0);
  if (count > 0) {
    const forget = text('button', 'push-btn is-destructive', t('privacy.policies.forget'), {
      type: 'button',
      'data-policy-key': `${policy.bundleId}:forget`,
    });
    forget.addEventListener('click', () => void forgetSaved(policy, count));
    box.append(forget);
  }
  return box;
}

export async function reviewSaved(policy) {
  try {
    reviewed.set(policy.bundleId, await api.savedFromApp(policy.bundleId));
  } catch {
    showDataStatus(t('privacy.policies.reviewFailed'), { error: true, duration: 6000 });
    return;
  }
  render(`${policy.bundleId}:review`);
}

/** «احذف ما حُفظ منه»: asked first, in words that name the app and the count. */
export async function forgetSaved(policy, count) {
  const overlay = el('confirm-overlay');
  const title = el('confirm-title');
  const body = el('confirm-text');
  const accept = el('confirm-accept');
  const name = isolate(policy.name || policy.bundleId);
  const before = [title.textContent, body.textContent, accept.textContent];
  title.textContent = t('privacy.policies.forgetTitle', { app: name });
  body.textContent = t('privacy.policies.forgetBody', { count: formatNumber(count) });
  accept.textContent = t('privacy.policies.forget');
  let agreed = false;
  try {
    agreed = await askConfirm(overlay);
  } finally {
    [title.textContent, body.textContent, accept.textContent] = before;
  }
  if (!agreed) return false;
  try {
    const gone = await api.forgetFromApp(policy.bundleId);
    showDataStatus(t('privacy.policies.forgot', { count: formatNumber(gone) }));
  } catch {
    showDataStatus(t('settings.status.saveFailed'), { error: true, duration: 6000 });
    return false;
  }
  reviewed.delete(policy.bundleId);
  await reviewSaved(policy);
  return true;
}

async function fillPicker() {
  errorEl.hidden = true;
  let running = [];
  try {
    running = (await api.listRunningApps()) ?? [];
  } catch {
    errorEl.hidden = false;
  }
  const taken = new Set(policies().map((p) => p.bundleId));
  const open = running.filter((app) => app?.bundleId && !taken.has(app.bundleId));
  pickerEl.replaceChildren(
    ...(open.length
      ? open.map((app) => text('option', '', `${app.name} (${app.bundleId})`, { value: app.bundleId, 'data-name': app.name }))
      : [text('option', '', t('privacy.policies.noApps'), { value: '' })])
  );
  addEl.disabled = open.length === 0;
}

/** The group's own styles, once. */
function loadStyles() {
  if (document.querySelector('link[data-privacy-css]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'css/privacy.css';
  link.dataset.privacyCss = '';
  document.head.append(link);
}

/** Builds the group under «لا يُحفظ أبدًا». Once per window. */
export function mountPolicies() {
  const anchor = el('excluded-manager')?.closest('.settings-group');
  if (!anchor || root) return;
  loadStyles();
  root = node('div', 'settings-group', { id: 'policies-group' });
  const title = text('h3', 'group-title', t('privacy.policies.title'), { id: 'policies-title' });
  const rows = node('div', 'settings-rows');

  // «خصّص سياسة»: the apps open now are read when asked for, as the
  // excluded apps' are.
  const head = node('div', 'row');
  openEl = text('button', 'push-btn', t('privacy.policies.add'), {
    type: 'button',
    id: 'policy-open',
    'aria-expanded': 'false',
    'aria-controls': 'policy-add-row',
    'aria-describedby': 'policies-sub',
  });
  openEl.addEventListener('click', () => {
    addRowEl.hidden = !addRowEl.hidden;
    openEl.setAttribute('aria-expanded', String(!addRowEl.hidden));
    if (!addRowEl.hidden) void fillPicker().then(() => pickerEl.focus({ preventScroll: true }));
  });
  const headLabel = node('div', 'row-label');
  headLabel.append(
    text('span', 'label-title', t('privacy.policies.list'), { id: 'policies-list-title', dir: 'auto' }),
    text('span', 'label-sub', t('privacy.policies.sub'), { id: 'policies-sub', dir: 'auto' })
  );
  head.append(openEl, headLabel);

  addRowEl = node('div', 'expandable-region excluded-manager', { id: 'policy-add-row' });
  addRowEl.hidden = true;
  const add = node('div', 'excluded-add');
  const wrap = node('div', 'select-wrap is-latin');
  pickerEl = node('select', 'select is-latin', { id: 'policy-running-apps', 'aria-label': t('privacy.policies.pick') });
  wrap.append(pickerEl);
  addEl = text('button', 'push-btn', t('settings.apps.add'), { type: 'button', id: 'policy-add' });
  addEl.addEventListener('click', () => {
    const option = pickerEl.selectedOptions[0];
    if (!option?.value) return;
    void savePolicy(newPolicy(option.value, option.dataset.name ?? '')).then(() => fillPicker());
  });
  add.append(wrap, addEl);
  errorEl = node('div', 'inline-error', { id: 'policy-running-error', role: 'alert' });
  errorEl.append(text('span', '', t('privacy.policies.runningFailed')));
  errorEl.hidden = true;
  addRowEl.append(add, errorEl);

  const region = node('div', 'policy-region');
  listEl = node('ul', 'policy-list', { id: 'policy-list', 'aria-labelledby': 'policies-list-title' });
  emptyEl = text('p', 'policy-empty', t('privacy.policies.empty'), { id: 'policy-empty', dir: 'auto' });
  region.append(listEl, emptyEl);

  rows.append(head, addRowEl, region);
  root.append(title, rows);
  anchor.after(root);
}

/** Redraws the list from the settings just read, the focus kept on the
 *  control it was on. */
export function render(focusKey = document.activeElement?.dataset?.policyKey) {
  if (!root) return;
  root.querySelector('#policies-title').textContent = t('privacy.policies.title');
  root.querySelector('#policies-list-title').textContent = t('privacy.policies.list');
  root.querySelector('#policies-sub').textContent = t('privacy.policies.sub');
  emptyEl.textContent = t('privacy.policies.empty');
  openEl.textContent = t('privacy.policies.add');
  addEl.textContent = t('settings.apps.add');
  pickerEl.setAttribute('aria-label', t('privacy.policies.pick'));
  const list = policies();
  listEl.replaceChildren(...list.map(drawRow));
  emptyEl.hidden = list.length > 0;
  if (!focusKey) return;
  [...listEl.querySelectorAll('[data-policy-key]')].find((n) => n.dataset.policyKey === focusKey)?.focus({ preventScroll: true });
}
