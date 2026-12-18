// «حوّله إلى قالب» and «حرّر القالب»: the message's text, with `{name}` where
// it changes, and how each of those fields is filled at use. It starts from
// the pinned item's whole text and is kept apart from it: the item is never
// changed.

import { plural, t } from '../i18n.js';
import { button, element, openDialog } from './dialog.js';
import { DATE_KINDS, FIELD_KINDS, MAX_FIELDS, syncFields, templateLang, todayValue } from './engine.js';

/** The numbers of the racks a field may read: normal ones, while in use. */
async function normalRacks(api) {
  try {
    const answer = await api.getRacks();
    return answer?.enabled ? answer.racks.filter((rack) => rack.kind === 'normal').map((rack) => rack.n) : [];
  } catch {
    return [];
  }
}

/** A field as it is saved: only what its kind uses. */
function definition({ name, kind, rack, withYear }) {
  return {
    name,
    kind,
    ...(kind === 'rack' ? { rack } : {}),
    ...(DATE_KINDS.includes(kind) && withYear ? { withYear: true } : {}),
  };
}

export async function openEditor(item, existing, deps) {
  let text = existing?.body;
  if (text === undefined) {
    try {
      text = String(await deps.api.getItemText(item.id));
    } catch (err) {
      const key = String(err) === 'raff/text-too-long' ? 'templates.error.tooLong' : 'templates.error.read';
      await deps.toast(t(key), 'error');
      return null;
    }
  }
  const racks = await normalRacks(deps.api);
  const doc = deps.doc();
  // What each name was set to, kept while the text is edited.
  const chosen = new Map((existing?.fields ?? []).map((field) => [field.name, { ...field }]));
  let fields = [];

  const dialog = openDialog({
    doc,
    parent: deps.parent(),
    title: t(existing ? 'templates.editor.editTitle' : 'templates.editor.newTitle'),
    fallbackFocus: deps.fallbackFocus(),
    submit: () => void save(),
  });

  const caption = element(doc, 'label', 'tpl-label', t('templates.editor.body'));
  const area = element(doc, 'textarea', 'tpl-input tpl-text');
  area.id = 'tpl-editor-body';
  caption.htmlFor = area.id;
  area.dir = 'auto';
  area.rows = 5;
  area.spellcheck = false;
  area.value = text;

  const maker = element(doc, 'div', 'tpl-maker');
  const nameInput = element(doc, 'input', 'tpl-input');
  nameInput.type = 'text';
  nameInput.dir = 'auto';
  nameInput.maxLength = 40;
  nameInput.dataset.role = 'field-name';
  nameInput.placeholder = t('templates.editor.fieldName');
  nameInput.setAttribute('aria-label', t('templates.editor.fieldName'));
  maker.append(nameInput, button(doc, 'make-field', 'templates.editor.makeField', makeField));
  const hint = element(doc, 'p', 'tpl-note', t('templates.editor.hint'));

  const list = element(doc, 'div', 'tpl-fields');
  const status = element(doc, 'p', 'tpl-note is-warning');
  status.setAttribute('role', 'alert');

  const saveBtn = button(doc, 'save', 'templates.editor.save', () => void save(), 'btn btn-primary');
  saveBtn.setAttribute('aria-keyshortcuts', 'Meta+Enter');
  const cancelBtn = button(doc, 'cancel', 'templates.cancel', () => dialog.close());
  cancelBtn.setAttribute('aria-keyshortcuts', 'Escape');
  if (existing) dialog.foot.append(button(doc, 'remove', 'templates.editor.remove', () => void remove(), 'btn btn-quiet tpl-remove'));
  dialog.foot.append(cancelBtn, saveBtn);
  dialog.body.append(caption, area, maker, hint, list, status);

  /** Turns the selected words (or the caret's place) into a field. */
  function makeField() {
    const { selectionStart: start, selectionEnd: end, value } = area;
    const name = (nameInput.value || value.slice(start, end)).replace(/[{}\r\n]/gu, ' ').trim().slice(0, 40).trim();
    if (!name) {
      nameInput.focus();
      return;
    }
    area.setRangeText(`{${name}}`, start, end, 'end');
    nameInput.value = '';
    redraw();
    area.focus();
  }

  function select(className, label, options, value, onChange) {
    const el = element(doc, 'select', className);
    el.setAttribute('aria-label', label);
    for (const [optionValue, words] of options) {
      const option = element(doc, 'option', '', words);
      option.value = String(optionValue);
      el.append(option);
    }
    el.value = String(value);
    el.addEventListener('change', () => onChange(el.value));
    return el;
  }

  function change(name, patch) {
    chosen.set(name, { ...chosen.get(name), name, ...patch });
    redraw();
    [...list.children].find((row) => row.dataset.name === name)?.querySelector('select')?.focus();
  }

  function fieldRow(field) {
    const row = element(doc, 'div', 'tpl-field');
    row.dataset.name = field.name;
    const name = element(doc, 'span', 'tpl-field-name', field.name);
    name.dir = 'auto';
    // A rack field already made stays offered, so it can be seen and changed.
    const kinds = FIELD_KINDS.filter((kind) => kind !== 'rack' || racks.length || field.kind === 'rack');
    const kind = select(
      'tpl-select',
      t('templates.editor.kindOf', { name: field.name }),
      kinds.map((value) => [value, t(`templates.kind.${value}`)]),
      field.kind,
      (value) => change(field.name, { kind: value, ...(value === 'rack' ? { rack: field.rack ?? racks[0] } : {}) })
    );
    kind.dataset.kind = '';
    row.append(name, kind);
    if (field.kind === 'rack') {
      const numbers = racks.includes(field.rack) ? racks : [field.rack, ...racks];
      const rack = select(
        'tpl-select',
        t('templates.editor.rackOf', { name: field.name }),
        numbers.map((n) => [n, t('templates.editor.rack', { rack: n })]),
        field.rack,
        (value) => change(field.name, { rack: Number(value) })
      );
      rack.dataset.rack = '';
      row.append(rack);
    }
    if (DATE_KINDS.includes(field.kind)) {
      const year = element(doc, 'label', 'tpl-check');
      const box = element(doc, 'input');
      box.type = 'checkbox';
      box.checked = Boolean(field.withYear);
      box.addEventListener('change', () => change(field.name, { withYear: box.checked }));
      year.append(box, element(doc, 'span', '', t('templates.editor.withYear')));
      // Not a <bdi>: in this app that is a left-to-right island (tokens.css),
      // and an Arabic date must keep its day before its month.
      const sample = element(
        doc,
        'span',
        'tpl-note tpl-sample',
        todayValue(field.kind, { now: deps.now(), lang: templateLang(area.value), withYear: field.withYear })
      );
      sample.dir = 'auto';
      row.append(year, sample);
    }
    return row;
  }

  function redraw() {
    fields = syncFields(area.value, [...chosen.values()]);
    for (const field of fields) chosen.set(field.name, field);
    list.replaceChildren(...fields.map(fieldRow));
    const tooMany = fields.length > MAX_FIELDS;
    status.textContent = tooMany
      ? plural('templates.error.tooMany', MAX_FIELDS, { max: MAX_FIELDS })
      : fields.length
        ? ''
        : t('templates.error.noFields');
    saveBtn.disabled = tooMany || !fields.length;
  }

  area.addEventListener('input', redraw);
  redraw();
  area.focus({ preventScroll: true });

  async function save() {
    if (dialog.closed || saveBtn.disabled) return;
    saveBtn.disabled = true;
    try {
      await deps.api.saveTemplate({ itemId: item.id, body: area.value, fields: fields.map(definition) });
    } catch (err) {
      console.error('raff: saving the template failed', err);
      saveBtn.disabled = false;
      status.textContent = t('templates.error.save');
      return;
    }
    dialog.close();
    await deps.toast(t('templates.saved'));
  }

  async function remove() {
    try {
      await deps.api.removeTemplate(item.id);
    } catch (err) {
      console.error('raff: removing the template failed', err);
      status.textContent = t('templates.error.save');
      return;
    }
    dialog.close();
    await deps.toast(t('templates.removed'));
  }

  return dialog;
}
