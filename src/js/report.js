// The problem-report window (Figma «10» 276:8 · 277:146 · 278:243).
//
// The webview never talks to the network and never holds the image: Rust
// builds and freezes the payload at «التالي: المعاينة», sends exactly those
// bytes (retries reuse its key), and writes every copy to the clipboard
// itself so رفّ does not capture its own write. This file only shows what
// Rust hands back.

import { api } from './store.js';
import { direction, formatNumber, onLanguageChange, plural, t } from './i18n.js';
import { ABOUT, ALERT, ATTACH_IMAGE, CHECK, CLOCK, createIcon } from './icons.js';

window.addEventListener('contextmenu', (e) => {
  const target = e.target;
  if (target?.closest?.('textarea, .json, .report-number-value')) return;
  e.preventDefault();
});

const doc = document;
const el = (id) => doc.getElementById(id);
const MAX_CHARS = 1000;

const views = { compose: el('view-compose'), preview: el('view-preview'), result: el('view-result') };
const buttons = {
  cancel: el('cancel'),
  back: el('back'),
  copy: el('copy-report'),
  retry: el('retry'),
  next: el('next'),
  send: el('send'),
  done: el('done'),
};
const description = el('description');
const counter = el('description-count');
const descriptionError = el('description-error');
const category = el('category');
const statusLine = el('status-line');
const kinds = [...document.querySelectorAll('.kind')];

const footer = el('footer');
const counterHint = Object.assign(document.createElement('span'), { className: 'sr-only' });

let kind = null;
let busy = false;
let attaching = false;
let hasImage = false;
let lastMeta = null; // what is attached, to show again when a pick is cancelled
let retryTimer = null;
/** Until when a rate limit keeps the retry button off; 0 once it has passed. */
let retryBlockedUntil = 0;
let copiedTimer = null;
let shownPreview = null;

// Every line this file writes, by the node it is on, so a change of language
// can say each one again.
const lines = new Map();

/** `words` returns a string, or the nodes and strings the line is made of. */
function say(node, words) {
  lines.set(node, words);
  const said = words();
  if (Array.isArray(said)) node.replaceChildren(...said);
  else node.textContent = said;
}

el('preview-info-icon').replaceChildren(createIcon(ABOUT));
el('success-icon').replaceChildren(createIcon(CHECK));

const categoryLabel = (value) => t(`windows.report.category.${value || 'none'}`);
const kindLabel = (value) => t(`windows.report.kind.${value}`);

// What the backend can say, and what رفّ says about it (`windows.report.error.*`).
const ERRORS = {
  'raff/report-invalid': 'invalid',
  'raff/report-not-prepared': 'not_prepared',
  'raff/copy-failed': 'copy_failed',
  'raff/image-unsupported': 'image_unsupported',
  'raff/image-too-large': 'image_too_large',
  'raff/image-unreadable': 'image_unreadable',
  'raff/image-pasted-file': 'image_pasted_file',
};
const message = (err) => t(`windows.report.error.${ERRORS[String(err)] ?? 'other'}`);

/** Reasons the server gives that have words of their own. */
const REJECTIONS = new Set(['too_large', 'unsupported_media_type', 'invalid_json', 'unknown_product', 'invalid_field']);

const bytesLabel = (n) =>
  n >= 1024 * 1024
    ? t('windows.report.megabytes', { n: formatNumber(n / (1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
    : t('windows.report.kilobytes', { n: formatNumber(Math.max(1, Math.round(n / 1024))) });
// «1200×800»: a picture's size, never grouped like a count.
const pixels = (w, h) => `${formatNumber(w, { useGrouping: false })}×${formatNumber(h, { useGrouping: false })}`;
const typeLabel = (mime) => (mime === 'image/jpeg' ? 'JPEG' : 'PNG');

/** A wait in minutes, with the noun agreeing with the count. */
function minutesPhrase(n) {
  return plural('core.count.minutes', Math.max(1, n));
}

/** A sentence with one Latin fragment kept in its own direction. */
function withLatin(before, latin, after) {
  return [t(before), Object.assign(doc.createElement('bdi'), { textContent: latin }), t(after)];
}

// ─── Views and actions ────────────────────────────────────────────────────

function showView(name) {
  for (const [key, view] of Object.entries(views)) view.hidden = key !== name;
  setStatus(null);
}

for (const button of Object.values(buttons)) button.dataset.baseClass = button.className;

/**
 * Shows these actions; one of them leads. The visible buttons are re-appended
 * in reading order with the primary last, so it ends the row and Tab meets
 * the buttons in the order the eye does.
 */
function showButtons(visible, { primary = null, secondary = null } = {}) {
  const lead = primary ?? visible.find((name) => buttons[name].dataset.baseClass.includes('btn-primary'));
  for (const [name, button] of Object.entries(buttons)) {
    button.hidden = !visible.includes(name);
    if (name === secondary) button.className = 'btn';
    else if (primary === null) button.className = button.dataset.baseClass;
    else button.className = name === primary ? 'btn btn-primary' : button.dataset.baseClass.replace('btn-primary', '').trim();
  }
  const order = [...visible.filter((n) => n !== lead && n !== secondary), ...(secondary ? [secondary] : []), ...(lead ? [lead] : [])];
  for (const name of order) footer.append(buttons[name]);
}

/**
 * The actions after a send that did not land, ordered by what can be done
 * (ت٣٠): one leads at the end of the row, at most one beside it, and
 * «إغلاق» quiet at its start. Copying the report is offered inside the box,
 * unless copying is itself the way forward. «رجوع للتعديل» keeps everything
 * the user wrote and chose.
 */
function showResultActions(lead, second = null) {
  const visible = ['cancel', second, lead].filter(Boolean);
  showButtons(visible, { primary: lead, secondary: second });
  say(buttons.cancel, () => t('windows.report.close'));
  say(buttons.back, () => t('windows.report.back_to_edit'));
  el('copy-inline').hidden = visible.includes('copy');
}

// The line stays rendered: a live region unhidden and filled in the same
// tick is often missed by VoiceOver.
function setStatus(words, { error = false } = {}) {
  say(statusLine, words || (() => ''));
  statusLine.classList.toggle('is-error', error);
}

function closeWindow() {
  window.__TAURI__?.window.getCurrentWindow().close();
}

/** Escape closes only when nothing the user wrote or chose would be lost. */
function nothingToLose() {
  if (!views.result.hidden) return !el('result-success').hidden;
  return views.compose.hidden === false && description.value.trim() === '' && !hasImage;
}

// ─── Compose ──────────────────────────────────────────────────────────────

function selectKind(button, { focus = false } = {}) {
  kind = button.dataset.kind;
  for (const k of kinds) {
    const on = k === button;
    k.setAttribute('aria-checked', String(on));
    k.tabIndex = on ? 0 : -1;
  }
  if (focus) button.focus();
  syncCompose();
}

const checkedKind = () => kinds.find((k) => k.getAttribute('aria-checked') === 'true') ?? kinds[0];

el('kinds').addEventListener('click', (e) => {
  const button = e.target.closest('.kind');
  if (button) selectKind(button);
});

el('kinds').addEventListener('keydown', (e) => {
  const index = kinds.indexOf(document.activeElement);
  if (index < 0) return;
  // A 2×2 grid read in the interface's direction.
  const [forward, backward] = direction() === 'rtl' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft'];
  if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    selectKind(e.key === 'Home' ? kinds[0] : kinds[kinds.length - 1], { focus: true });
    return;
  }
  const step = { [forward]: 1, ArrowDown: 2, [backward]: -1, ArrowUp: -2 }[e.key];
  if (step === undefined) return;
  e.preventDefault();
  selectKind(kinds[(index + step + kinds.length) % kinds.length], { focus: true });
});

function syncCompose() {
  const length = [...description.value.trim()].length;
  const over = length > MAX_CHARS;
  counterHint.textContent = t('windows.report.characters');
  counter.replaceChildren(`${formatNumber(length)} / ${formatNumber(MAX_CHARS)}`, counterHint);
  counter.classList.toggle('is-over', over);
  descriptionError.hidden = !over;
  description.setAttribute('aria-invalid', String(over));
  // A hidden node named here is still read, so the error joins only when shown.
  description.setAttribute('aria-describedby', over ? 'description-count description-error' : 'description-count');
  buttons.next.disabled = busy || attaching || !kind || length === 0 || over;
}

description.addEventListener('input', syncCompose);

function renderAttachment(state, meta = null, error = null) {
  const box = el('attachment');
  box.dataset.state = state;
  const thumb = el('attachment-thumb');
  const art = el('attachment-art');
  thumb.hidden = state !== 'attached';
  art.hidden = state === 'attached';
  art.replaceChildren(state === 'processing' ? '' : createIcon(state === 'error' ? ALERT : ATTACH_IMAGE));
  el('attach-remove').hidden = state !== 'attached';
  el('attach-choose').hidden = state === 'attached' || state === 'processing';
  say(el('attach-choose'), () => t(state === 'error' ? 'windows.report.attach.choose_other' : 'windows.report.attach.choose'));
  const title = el('attachment-title');
  const detail = el('attachment-detail');
  if (state === 'attached') {
    thumb.src = meta.thumb;
    say(title, () => t('windows.report.attach.attached'));
    say(detail, () => `${typeLabel(meta.mime)} · ${bytesLabel(meta.bytes)} · ${pixels(meta.width, meta.height)} · ${t('windows.report.attach.no_metadata')}`);
  } else if (state === 'processing') {
    say(title, () => t('windows.report.attach.processing'));
    say(detail, () => t('windows.report.attach.processing_detail'));
  } else if (state === 'error') {
    say(title, () => t('windows.report.attach.failed'));
    say(detail, () => message(error));
  } else {
    say(title, () => t('windows.report.attach.empty'));
    say(detail, () => withLatin('windows.report.attach.hint_before', '⌘V', 'windows.report.attach.hint_after'));
  }
}

async function attach(request, { fromPaste = false } = {}) {
  if (attaching) return;
  attaching = true;
  const keepFocus = document.activeElement === document.body || el('attachment').contains(document.activeElement);
  renderAttachment('processing');
  syncCompose();
  let state = 'empty';
  try {
    const meta = await request();
    if (meta) {
      state = 'attached';
      hasImage = true;
      renderAttachment('attached', meta);
    } else {
      renderAttachment(hasImage ? 'attached' : 'empty', lastMeta);
      state = hasImage ? 'attached' : 'empty';
      if (fromPaste) setStatus(() => t('windows.report.attach.none_in_clipboard'), { error: true });
    }
    if (meta) lastMeta = meta;
  } catch (err) {
    state = 'error';
    hasImage = false;
    renderAttachment('error', null, err);
  } finally {
    attaching = false;
    syncCompose();
    // The chooser hides while working: hand focus to what replaced it.
    if (keepFocus) el(state === 'attached' ? 'attach-remove' : 'attach-choose').focus();
  }
}

el('attach-choose').addEventListener('click', () => void attach(() => api.reportPickImage()));
el('attach-remove').addEventListener('click', async () => {
  await api.reportRemoveImage().catch(() => {});
  hasImage = false;
  lastMeta = null;
  renderAttachment('empty');
  el('attach-choose').focus();
});

// A deliberate paste of an image anywhere in the compose view attaches it;
// text pastes into the description as usual — including a rich copy that
// carries both, when the description is where the paste lands.
window.addEventListener('paste', (e) => {
  if (views.compose.hidden || attaching) return;
  const types = [...(e.clipboardData?.types ?? [])];
  const isImage = types.includes('Files') || types.some((t) => t.startsWith('image/'));
  if (!isImage) return;
  if (e.target === description && types.includes('text/plain')) return;
  e.preventDefault();
  void attach(() => api.reportPasteImage(), { fromPaste: true });
});

// ─── Preview ──────────────────────────────────────────────────────────────

function fieldRows(target, rows) {
  target.replaceChildren(
    ...rows.flatMap(([label, value, words]) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      if (/^[\x20-\x7e]+$/u.test(label)) dt.className = 'is-latin';
      const dd = document.createElement('dd');
      dd.textContent = value;
      if (words) dd.className = 'is-words';
      return [dt, dd];
    })
  );
}

function renderPreview(p) {
  shownPreview = p;
  say(el('preview-destination'), () =>
    withLatin('windows.report.preview.destination_before', p.endpointHost, 'windows.report.preview.destination_after')
  );
  el('preview-test').hidden = !p.test;
  fieldRows(el('preview-report'), [
    [t('windows.report.preview.kind'), `${p.kind} · ${kindLabel(p.kind)}`, true],
    ...(p.category ? [[t('windows.report.preview.part'), `${p.category} · ${categoryLabel(p.category)}`, true]] : []),
  ]);
  el('preview-description').textContent = p.description;
  el('preview-image-section').hidden = !p.image;
  if (p.image) {
    el('preview-image').src = p.image.thumb;
    el('preview-image-meta').textContent =
      `${p.image.mime} · ${bytesLabel(p.image.bytes)} · ${pixels(p.image.width, p.image.height)} — ${t('windows.report.preview.reencoded')}`;
  }
  fieldRows(el('preview-envelope'), [
    ['product', 'raff'],
    ['app_version', p.appVersion],
    ['os · os_version', `${p.os} · ${p.osVersion}`],
    ['arch', p.arch],
    ['locale', p.locale],
    ['Idempotency-Key', p.idempotencyKey],
  ]);
  el('preview-diagnostics').textContent = p.diagnosticsJson;
}

async function toPreview() {
  if (buttons.next.disabled) return;
  busy = true;
  buttons.next.setAttribute('aria-busy', 'true');
  syncCompose();
  try {
    const preview = await api.reportPrepare(kind, category.value || null, description.value);
    renderPreview(preview);
    showView('preview');
    showButtons(['back', 'copy', 'send']);
    views.preview.scrollTop = 0;
    // The preview itself, not «إرسال»: a held Enter must not send what
    // nobody has read, and the pane must scroll from the keyboard.
    views.preview.focus();
  } catch (err) {
    setStatus(() => message(err), { error: true });
  } finally {
    busy = false;
    buttons.next.removeAttribute('aria-busy');
    syncCompose();
  }
}

buttons.next.addEventListener('click', () => void toPreview());

// ─── Send and results ─────────────────────────────────────────────────────

function setBusy(on) {
  busy = on;
  buttons.send.setAttribute('aria-busy', String(on));
  buttons.retry.setAttribute('aria-busy', String(on));
  for (const name of ['back', 'copy', 'send', 'retry', 'cancel']) buttons[name].disabled = on;
  say(buttons.send, () => t(on ? 'windows.report.sending' : 'windows.report.send'));
  setStatus(on ? () => t('windows.report.sending_status') : null);
}

/** `title`, `text` and `note` are word functions (see `say`). */
function showProblem(tone, icon, title, text, note = () => []) {
  showView('result');
  el('result-success').hidden = true;
  const box = el('result-problem');
  box.hidden = false;
  box.dataset.tone = tone;
  el('result-problem-icon').replaceChildren(createIcon(icon));
  say(el('result-problem-title'), title);
  say(el('result-problem-text'), text);
  say(el('result-note'), note);
  el('result-note').hidden = el('result-note').childNodes.length === 0;
}

/** Moves focus to what just appeared, so it is read and the keyboard follows. */
function focusResult() {
  el(el('result-success').hidden ? 'result-problem-title' : 'result-title').focus();
}

// The countdown lives in the sentence, not on the disabled button, whose grey
// would make the one live fact on screen the hardest to read.
function startRateLimitCountdown(seconds) {
  clearInterval(retryTimer);
  const until = Date.now() + seconds * 1000;
  retryBlockedUntil = until;
  const text = el('result-problem-text');
  const tick = () => {
    if (Date.now() >= until) {
      clearInterval(retryTimer);
      retryBlockedUntil = 0;
      buttons.retry.disabled = false;
      // The wait is over: sending again leads, editing stays beside it.
      if (!views.result.hidden) showResultActions('retry', 'back');
      say(text, () => t('windows.report.limit.over'));
      return;
    }
    buttons.retry.disabled = true;
    const left = Math.max(1, Math.ceil((until - Date.now()) / 60000));
    say(text, () => t('windows.report.limit.wait', { wait: minutesPhrase(left) }));
  };
  tick();
  retryTimer = setInterval(tick, 15000);
}

function renderOutcome(outcome) {
  if (outcome.status === 'sent') {
    showView('result');
    el('result-problem').hidden = true;
    el('result-note').hidden = true;
    el('result-success').hidden = false;
    el('report-number').textContent = `#${outcome.id}`;
    el('copy-number').dataset.id = String(outcome.id);
    showButtons(['done']);
    focusResult();
    return;
  }
  if (outcome.status === 'rejected') {
    const reason = () => t(`windows.report.rejected.${REJECTIONS.has(outcome.error) ? outcome.error : 'other'}`);
    const detail = () =>
      outcome.error === 'invalid_field' && outcome.field ? `${reason()}: \u2066${outcome.field}\u2069.` : reason();
    // Fixable by editing (too large, wrong type, a field): editing leads.
    const fixable = outcome.code === 413 || outcome.code === 415 || outcome.error === 'invalid_field';
    showProblem(
      'danger',
      ALERT,
      () => t('windows.report.rejected.title'),
      () => `${detail()} ${t('windows.report.rejected.no_resend')}`,
      () => withLatin('windows.report.rejected.public_before', 'github.com/iSltanX/Raff', 'windows.report.rejected.public_after')
    );
    if (fixable) showResultActions('back');
    else showResultActions('copy', 'back');
    focusResult();
    return;
  }
  if (outcome.status === 'rateLimited') {
    showProblem('warning', CLOCK, () => t('windows.report.limit.title'), () => '', () => [t('windows.report.limit.note')]);
    // Nothing to send until the wait is over: editing is what can be done.
    showResultActions(null, 'back');
    startRateLimitCountdown(outcome.retryAfterS);
    focusResult();
    return;
  }
  const why = ['timeout', 'network', 'server'].includes(outcome.reason) ? outcome.reason : null;
  showProblem(
    'danger',
    ALERT,
    () => t('windows.report.failed.title'),
    () => `${why ? t(`windows.report.failed.${why}`) : ''} ${t('windows.report.failed.again')}`,
    () => [t('windows.report.failed.note')]
  );
  showResultActions('retry', 'back');
  focusResult();
}

async function send() {
  setBusy(true);
  try {
    renderOutcome(await api.reportSend());
  } catch (err) {
    showProblem('danger', ALERT, () => t('windows.report.failed.title'), () => message(err));
    showResultActions('back');
    focusResult();
  } finally {
    setBusy(false);
    // The countdown owns the button while it runs. One that has already ended
    // — `Retry-After: 0` ends on its first tick — has nothing left to hand it
    // back, so it must not be taken.
    if (
      !buttons.retry.hidden &&
      el('result-problem').dataset.tone === 'warning' &&
      Date.now() < retryBlockedUntil
    ) {
      buttons.retry.disabled = true;
    }
  }
}

buttons.send.addEventListener('click', () => void send());
buttons.retry.addEventListener('click', () => void send());

async function copyReport() {
  try {
    await api.reportCopy();
    setStatus(() => t('windows.report.copied'));
  } catch (err) {
    setStatus(() => message(err), { error: true });
  }
}

buttons.copy.addEventListener('click', () => void copyReport());
el('copy-inline').addEventListener('click', () => void copyReport());

el('copy-number').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  try {
    await api.reportCopyNumber(Number(button.dataset.id));
    say(button, () => t('windows.report.sent.number_copied'));
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => say(button, () => t('windows.report.sent.copy_number')), 2000);
  } catch (err) {
    setStatus(() => message(err), { error: true });
  }
});

buttons.back.addEventListener('click', () => {
  clearInterval(retryTimer);
  retryBlockedUntil = 0;
  el('copy-inline').hidden = true;
  showView('compose');
  showButtons(['cancel', 'next']);
  say(buttons.back, () => t('windows.report.back'));
  say(buttons.cancel, () => t('windows.report.cancel'));
  syncCompose();
  (kind ? checkedKind() : kinds[0]).focus();
});

buttons.cancel.addEventListener('click', closeWindow);
buttons.done.addEventListener('click', closeWindow);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !busy && nothingToLose()) closeWindow();
});

// ─── Words ────────────────────────────────────────────────────────────────

/** The page's fixed words, then every line written since. */
function translate() {
  for (const node of doc.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of doc.querySelectorAll('[data-i18n-placeholder]')) node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder));
  for (const node of doc.querySelectorAll('[data-i18n-alt]')) node.setAttribute('alt', t(node.dataset.i18nAlt));
  doc.title = t('windows.report.title');
  if (shownPreview) renderPreview(shownPreview);
  for (const [node, words] of lines) say(node, words);
  syncCompose();
}
onLanguageChange(translate);
translate();
renderAttachment('empty');
showButtons(['cancel', 'next']);
syncCompose();
