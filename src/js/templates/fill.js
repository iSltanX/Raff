// «املأ القالب»: one field a question, the message as it will be pasted
// below them, then paste. Every use starts afresh — the values live in this
// dialog alone and go with it — and the pinned item and its template stay as
// they are: what is pasted is a worked-out text (`paste_text`).

import { t } from '../i18n.js';
import { S } from '../panel/state.js';
import { button, element, openDialog } from './dialog.js';
import { fill, initialValues, templateLang } from './engine.js';

async function readSources(fields, api) {
  const clipboard = fields.some((field) => field.kind === 'clipboard');
  const racks = fields.filter((field) => field.kind === 'rack').map((field) => field.rack);
  if (!clipboard && !racks.length) return {};
  try {
    return (await api.templateSources(clipboard, racks)) ?? {};
  } catch {
    // Unreadable: every such field is typed by hand.
    return {};
  }
}

/** Where a field's value came from, or why it is to be typed. */
function noteOf(field, value) {
  if (field.kind === 'manual') return '';
  if (field.kind === 'clipboard') return t(value ? 'templates.from.clipboard' : 'templates.empty.clipboard');
  if (field.kind === 'rack') return t(value ? 'templates.from.rack' : 'templates.empty.rack', { rack: field.rack });
  return t(`templates.from.${field.kind}`);
}

async function paste(text, deps) {
  if (S.pasting) return;
  S.pasting = true;
  try {
    const pasted = await deps.api.pasteText(text);
    if (pasted !== true) await deps.toast(t('panel.paste.copied', { keys: '\u2066\u2318V\u2069' }));
  } catch (err) {
    const { errorMessage } = await import('../panel/feedback.js');
    await deps.toast(errorMessage(err), 'error');
  } finally {
    S.pasting = false;
  }
}

export async function openFill(template, deps) {
  const { body, fields } = template;
  const sources = await readSources(fields, deps.api);
  const values = initialValues(fields, { now: deps.now(), lang: templateLang(body), sources });
  const doc = deps.doc();

  const dialog = openDialog({
    doc,
    parent: deps.parent(),
    title: t('templates.fill.title'),
    fallbackFocus: deps.fallbackFocus(),
    submit: () => void send(),
  });

  const form = element(doc, 'div', 'tpl-fields');
  const preview = element(doc, 'div', 'tpl-preview');
  preview.dir = 'auto';
  preview.tabIndex = 0;
  preview.setAttribute('role', 'document');
  preview.setAttribute('aria-label', t('templates.fill.preview'));
  const status = element(doc, 'p', 'tpl-note');
  status.setAttribute('role', 'status');

  const pasteBtn = button(doc, 'paste', 'templates.fill.paste', () => void send(), 'btn btn-primary');
  pasteBtn.setAttribute('aria-keyshortcuts', 'Meta+Enter');
  const cancelBtn = button(doc, 'cancel', 'templates.cancel', () => dialog.close());
  cancelBtn.setAttribute('aria-keyshortcuts', 'Escape');

  const complete = () => [...values.values()].every((value) => value.trim() !== '');

  function redraw() {
    // An empty field keeps its name in the message, where it is missing.
    preview.textContent = fill(body, new Map([...values].filter(([, value]) => value !== '')));
    pasteBtn.disabled = !complete();
    status.textContent = complete() ? '' : t('templates.fill.missing');
  }

  fields.forEach((field, index) => {
    const row = element(doc, 'label', 'tpl-field');
    const name = element(doc, 'span', 'tpl-field-name', field.name);
    name.dir = 'auto';
    const input = element(doc, 'input', 'tpl-input');
    input.type = 'text';
    input.dir = 'auto';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.dataset.field = String(index);
    input.value = values.get(field.name);
    input.addEventListener('input', () => {
      values.set(field.name, input.value);
      redraw();
    });
    row.append(name, input);
    const note = noteOf(field, input.value);
    if (note) row.append(element(doc, 'span', 'tpl-note', note));
    form.append(row);
  });

  dialog.body.append(form, element(doc, 'div', 'tpl-label', t('templates.fill.preview')), preview, status);
  dialog.foot.append(cancelBtn, pasteBtn);
  redraw();
  const inputs = [...form.querySelectorAll('input')];
  (inputs.find((input) => !input.value) ?? pasteBtn).focus({ preventScroll: true });

  async function send() {
    if (dialog.closed || !complete()) return;
    const text = fill(body, values);
    dialog.close({ refocus: false });
    await paste(text, deps);
  }

  return dialog;
}
