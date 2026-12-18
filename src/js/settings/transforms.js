// «Transforms» in Settings (phase 3.5, feature 07): the saved custom
// transforms, and the editor that makes one. A transform is a name, an
// optional shortcut in the panel (Ctrl+Alt+1-9) and steps in order; a step
// can be turned off, moved or removed, and the whole tried on a text with
// its difference shown before it is saved. The list is kept by Rust
// (`list_transforms`, `save_transforms`), in a file of its own.
//
// The markup is made here: `#settings-tab-transforms` before «About»,
// `#settings-panel-transforms`.

import { getLanguage, t } from '../i18n.js';
import { api } from '../store.js';
import { el, showDataStatus } from './core.js';
import { PRESETS, STEPS, definitionError, newId, normalizeDefinition, runSteps, stepOf } from '../transforms/engine.js';
import { diffWords } from '../transforms/diff.js';
import { renderDiff } from '../transforms/review.js';

export const TAB = Object.freeze({ name: 'transforms', hidden: false });

const STYLE_HREF = 'css/transforms.css';

/** What the tab holds: the list as saved, and the editor's draft. */
const view = {
  list: [],
  draft: null,
  /** The id whose «Delete» waits for a second press. */
  confirming: null,
  confirmTimer: null,
  nodes: null,
};

export const transformsState = view;

function node(doc, tag, className, text) {
  const n = doc.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function btn(doc, key, onClick, className = 'tf-btn') {
  const b = node(doc, 'button', className, t(key));
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

const stepName = (id) => (stepOf(id) ? t(stepOf(id).label) : id);
const summary = (def) =>
  def.steps
    .filter((entry) => entry.enabled !== false)
    .map((entry) => stepName(entry.step))
    .join(t('transforms.picker.then'));

/** Adds the tab and its page to a new window. */
export function mount() {
  const doc = document;
  if (doc.head && !doc.querySelector(`link[href="${STYLE_HREF}"]`)) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = STYLE_HREF;
    doc.head.append(link);
  }
  const tablist = el('settings-tabs');
  const before = el('settings-tab-about');
  const tab = doc.createElement('button');
  tab.type = 'button';
  tab.className = 'settings-tab';
  tab.id = `settings-tab-${TAB.name}`;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', 'false');
  tab.setAttribute('aria-controls', `settings-panel-${TAB.name}`);
  tab.dataset.i18n = 'settings.tabs.transforms';
  tab.textContent = t('settings.tabs.transforms');
  tab.tabIndex = -1;
  tab.hidden = TAB.hidden;
  tablist.insertBefore(tab, before);

  const panel = doc.createElement('section');
  panel.className = 'settings-page';
  panel.id = `settings-panel-${TAB.name}`;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  panel.tabIndex = 0;
  panel.hidden = true;
  el('settings-panel-about').before(panel);

  const root = node(doc, 'div', 'tf-settings');
  panel.append(root);
  view.nodes = { root, tab, panel };
  view.list = [];
  view.draft = null;
  return { tab, panel };
}

/** Reads the saved list and draws the tab. Settings redraw on every change
 *  and on focus: the tab is drawn again only when the list or the language
 *  changed, and the field being typed in keeps the keyboard. */
export async function render() {
  if (!view.nodes) return;
  let list = view.list;
  try {
    const answer = await api.listTransforms();
    list = Array.isArray(answer) ? answer : [];
  } catch {
    // Keep what is drawn: a failed read is no reason to show an empty list.
  }
  const signature = `${getLanguage()}|${JSON.stringify(list)}`;
  view.list = list;
  if (signature === view.signature) return;
  view.signature = signature;
  const field = document.activeElement?.dataset?.field;
  draw();
  if (field) view.nodes.root.querySelector(`[data-field="${field}"]`)?.focus();
}

function draw() {
  const doc = document;
  const { root } = view.nodes;
  root.replaceChildren();
  const heading = node(doc, 'h3', 'group-title', t('transforms.settings.title'));
  heading.id = 'tf-settings-title';
  root.append(heading, node(doc, 'p', 'tf-settings-intro', t('transforms.settings.intro')));

  const list = node(doc, 'ul', 'tf-list');
  list.setAttribute('aria-label', t('transforms.settings.listLabel'));
  if (!view.list.length) root.append(node(doc, 'p', 'tf-settings-intro', t('transforms.settings.empty')));
  for (const def of view.list) {
    const item = node(doc, 'li', 'tf-list-item');
    item.dataset.id = def.id;
    const name = node(doc, 'bdi', 'tf-list-name', def.name);
    const steps = node(doc, 'span', 'tf-list-steps', summary(def));
    item.append(name, steps);
    if (def.shortcut) item.append(node(doc, 'span', 'tf-list-key', t('transforms.settings.shortcutShown', { n: def.shortcut })));
    const edit = btn(doc, 'transforms.settings.edit', () => openEditor(def));
    edit.setAttribute('aria-label', `${t('transforms.settings.edit')} ${def.name}`);
    const confirming = view.confirming === def.id;
    const remove = btn(doc, confirming ? 'transforms.settings.confirmDelete' : 'transforms.settings.delete', () => void removeDef(def), 'tf-btn tf-btn-danger');
    remove.setAttribute('aria-label', `${remove.textContent} ${def.name}`);
    remove.dataset.action = 'delete';
    item.append(edit, remove);
    list.append(item);
  }
  if (view.list.length) root.append(list);
  const add = btn(doc, 'transforms.settings.new', () => openEditor(null), 'tf-btn tf-btn-primary');
  add.dataset.action = 'new';
  root.append(add);
  if (view.draft) root.append(drawEditor());
}

/** Opens the editor on `def`, or on a new transform. */
export function openEditor(def) {
  view.draft = def
    ? { ...normalizeDefinition(def), isNew: false, sample: view.draft?.sample ?? '' }
    : { id: newId(view.list.map((d) => d.id)), name: '', shortcut: null, steps: [], isNew: true, sample: view.draft?.sample ?? '' };
  view.error = '';
  draw();
  view.nodes.root.querySelector('.tf-editor input[type="text"]')?.focus();
}

function closeEditor() {
  view.draft = null;
  view.error = '';
  draw();
  view.nodes.root.querySelector('[data-action="new"]')?.focus();
}

function drawEditor() {
  const doc = document;
  const d = view.draft;
  const editor = node(doc, 'div', 'tf-editor');
  editor.setAttribute('role', 'group');
  const title = node(doc, 'h3', 'group-title', d.isNew ? t('transforms.editor.titleNew') : t('transforms.editor.titleEdit', { name: d.name }));
  title.id = 'tf-editor-title';
  editor.setAttribute('aria-labelledby', title.id);
  editor.append(title);

  // Name and shortcut.
  const nameField = node(doc, 'label', 'tf-field');
  nameField.append(node(doc, 'span', 'tf-field-label', t('transforms.editor.name')));
  const name = doc.createElement('input');
  name.type = 'text';
  name.dir = 'auto';
  name.value = d.name;
  name.maxLength = 60;
  name.dataset.field = 'name';
  name.addEventListener('input', () => {
    d.name = name.value;
  });
  nameField.append(name);

  const keyField = node(doc, 'label', 'tf-field');
  keyField.append(node(doc, 'span', 'tf-field-label', t('transforms.editor.shortcut')));
  const key = doc.createElement('select');
  key.dataset.field = 'shortcut';
  const none = node(doc, 'option', '', t('transforms.editor.noShortcut'));
  none.value = '';
  key.append(none);
  for (let n = 1; n <= 9; n += 1) {
    const option = node(doc, 'option', '', t('transforms.settings.shortcutShown', { n }));
    option.value = String(n);
    key.append(option);
  }
  key.value = d.shortcut ? String(d.shortcut) : '';
  key.addEventListener('change', () => {
    d.shortcut = key.value ? Number(key.value) : null;
  });
  keyField.append(key);
  const row = node(doc, 'div', 'tf-row');
  row.append(nameField, keyField);
  editor.append(row);

  // Start from an example (a new one only).
  if (d.isNew) {
    const startField = node(doc, 'label', 'tf-field');
    startField.append(node(doc, 'span', 'tf-field-label', t('transforms.editor.startFrom')));
    const start = doc.createElement('select');
    start.dataset.field = 'preset';
    const blank = node(doc, 'option', '', t('transforms.editor.blank'));
    blank.value = '';
    start.append(blank);
    for (const preset of PRESETS) {
      const option = node(doc, 'option', '', t(preset.name));
      option.value = preset.id;
      start.append(option);
    }
    start.value = d.preset ?? '';
    start.addEventListener('change', () => {
      const preset = PRESETS.find((p) => p.id === start.value);
      d.preset = start.value;
      d.steps = preset ? preset.steps.map((step) => ({ step, enabled: true })) : [];
      if (preset && !d.name.trim()) d.name = t(preset.name);
      draw();
      view.nodes.root.querySelector('[data-field="preset"]')?.focus();
    });
    startField.append(start);
    editor.append(startField);
  }

  // The steps, in order.
  const stepsTitle = node(doc, 'span', 'tf-field-label', t('transforms.editor.steps'));
  stepsTitle.id = 'tf-steps-title';
  editor.append(stepsTitle);
  const steps = node(doc, 'ol', 'tf-steps');
  steps.setAttribute('aria-labelledby', stepsTitle.id);
  if (!d.steps.length) editor.append(node(doc, 'p', 'tf-settings-intro', t('transforms.editor.noSteps')));
  d.steps.forEach((entry, index) => {
    const li = node(doc, 'li', `tf-step${entry.enabled === false ? ' is-off' : ''}`);
    li.dataset.step = entry.step;
    const label = node(doc, 'label', 'tf-row');
    const box = doc.createElement('input');
    box.type = 'checkbox';
    box.checked = entry.enabled !== false;
    box.dataset.index = String(index);
    box.setAttribute('aria-label', `${t('transforms.editor.enabled')}: ${stepName(entry.step)}`);
    box.addEventListener('change', () => {
      entry.enabled = box.checked;
      li.classList.toggle('is-off', !box.checked);
      updateTry();
    });
    label.append(box, node(doc, 'span', 'tf-step-name', t('transforms.editor.stepLabel', { n: index + 1, step: stepName(entry.step) })));
    const up = btn(doc, 'transforms.editor.up', () => moveStep(index, -1));
    up.disabled = index === 0;
    up.dataset.move = 'up';
    const down = btn(doc, 'transforms.editor.down', () => moveStep(index, 1));
    down.disabled = index === d.steps.length - 1;
    down.dataset.move = 'down';
    const remove = btn(doc, 'transforms.editor.remove', () => removeStep(index));
    remove.dataset.move = 'remove';
    li.append(label, up, down, remove);
    steps.append(li);
  });
  editor.append(steps);

  // Add a step.
  const addRow = node(doc, 'div', 'tf-row');
  const addLabel = node(doc, 'label', 'tf-field');
  addLabel.append(node(doc, 'span', 'tf-field-label', t('transforms.editor.addStep')));
  const pick = doc.createElement('select');
  pick.dataset.field = 'add';
  for (const step of STEPS) {
    const option = node(doc, 'option', '', t(step.label));
    option.value = step.id;
    pick.append(option);
  }
  addLabel.append(pick);
  const addBtn = btn(doc, 'transforms.editor.add', () => {
    d.steps.push({ step: pick.value, enabled: true });
    draw();
    view.nodes.root.querySelector('[data-field="add"]')?.focus();
  });
  addBtn.dataset.action = 'add-step';
  addRow.append(addLabel, addBtn);
  editor.append(addRow);

  // Try it on a text.
  const tryField = node(doc, 'label', 'tf-field');
  tryField.append(node(doc, 'span', 'tf-field-label', t('transforms.editor.try')));
  const sample = doc.createElement('textarea');
  sample.dir = 'auto';
  sample.placeholder = t('transforms.editor.tryPlaceholder');
  sample.value = d.sample;
  sample.dataset.field = 'sample';
  sample.addEventListener('input', () => {
    d.sample = sample.value;
    updateTry();
  });
  tryField.append(sample);
  editor.append(tryField);
  const resultTitle = node(doc, 'span', 'tf-field-label', t('transforms.editor.result'));
  resultTitle.id = 'tf-result-title';
  const result = node(doc, 'div', 'tf-diff');
  result.dir = doc.documentElement.dir === 'ltr' ? 'ltr' : 'rtl';
  result.tabIndex = 0;
  result.setAttribute('role', 'document');
  result.setAttribute('aria-labelledby', resultTitle.id);
  result.dataset.field = 'result';
  editor.append(resultTitle, result);

  const error = node(doc, 'p', 'tf-error', view.error ?? '');
  error.setAttribute('role', 'alert');
  error.dataset.field = 'error';
  const actions = node(doc, 'div', 'tf-row');
  const cancel = btn(doc, 'transforms.editor.cancel', closeEditor);
  cancel.dataset.action = 'cancel';
  const save = btn(doc, 'transforms.editor.save', () => void saveDraft(), 'tf-btn tf-btn-primary');
  save.dataset.action = 'save';
  actions.append(cancel, save);
  editor.append(error, actions);
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeEditor();
    }
  });

  function updateTry() {
    renderDiff(doc, result, diffWords(d.sample, runSteps(d.sample, d.steps)));
  }
  updateTry();
  return editor;
}

function moveStep(index, by) {
  const steps = view.draft.steps;
  const to = index + by;
  if (to < 0 || to >= steps.length) return;
  [steps[index], steps[to]] = [steps[to], steps[index]];
  draw();
  view.nodes.root.querySelector(`.tf-step:nth-child(${to + 1}) [data-move="${by < 0 ? 'up' : 'down'}"]:not(:disabled)`)?.focus();
}

function removeStep(index) {
  view.draft.steps.splice(index, 1);
  draw();
  view.nodes.root.querySelector('[data-field="add"]')?.focus();
}

async function store(list) {
  const saved = await api.saveTransforms(list.map(normalizeDefinition));
  view.list = Array.isArray(saved) ? saved : list;
}

/** Saves the draft into the list; the error stays on the editor if not. */
export async function saveDraft() {
  const d = view.draft;
  if (!d) return false;
  const def = normalizeDefinition(d);
  const problem = definitionError(def, view.list) ?? (d.isNew && view.list.length >= 50 ? 'transforms.error.tooMany' : null);
  if (problem) {
    view.error = t(problem);
    draw();
    view.nodes.root.querySelector('[data-field="name"]')?.focus();
    return false;
  }
  const list = d.isNew ? [...view.list, def] : view.list.map((other) => (other.id === def.id ? def : other));
  try {
    await store(list);
  } catch {
    view.error = t('transforms.error.save');
    draw();
    return false;
  }
  view.draft = null;
  view.error = '';
  draw();
  showDataStatus(t('transforms.settings.saved', { name: def.name }));
  view.nodes.root.querySelector(`.tf-list-item[data-id="${def.id}"] button`)?.focus();
  return true;
}

/** «Delete» asks once more on the same button; the second press deletes. */
async function removeDef(def) {
  if (view.confirming !== def.id) {
    view.confirming = def.id;
    clearTimeout(view.confirmTimer);
    view.confirmTimer = setTimeout(() => {
      view.confirming = null;
      if (view.nodes) draw();
    }, 4000);
    draw();
    view.nodes.root.querySelector(`.tf-list-item[data-id="${def.id}"] [data-action="delete"]`)?.focus();
    return;
  }
  clearTimeout(view.confirmTimer);
  view.confirming = null;
  try {
    await store(view.list.filter((other) => other.id !== def.id));
  } catch {
    showDataStatus(t('transforms.error.save'), { error: true });
    draw();
    return;
  }
  if (view.draft?.id === def.id) view.draft = null;
  draw();
  showDataStatus(t('transforms.settings.deleted', { name: def.name }));
  view.nodes.root.querySelector('[data-action="new"]')?.focus();
}
