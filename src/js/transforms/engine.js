// Custom transforms (feature 07): a name, an optional shortcut, and steps in
// the order they run, each of which can be turned off without being removed.
// They run here, in JavaScript, on the item's whole text, and are pasted
// with `paste_text` (the phase's decision). The steps are the six transforms
// of the seven that need no keyboard tables (`transformText` in logic.js,
// held to the same vectors as paste_arabic.rs) and the cleanup steps of
// text.js. Rust keeps the definitions (transforms_store.rs), in a file of
// their own, and checks them by the same rules as `normalizeDefinition`.

import { transformText } from '../logic.js';
import { arabizePunct, collapseSpaces, joinLines, punctSpaces, removePageNumbers } from './text.js';

const builtin = (id) => (text) => transformText(id, text);

/** Every step, in the order the editor offers them. Labels are i18n keys. */
export const STEPS = Object.freeze([
  { id: 'tashkeel', run: builtin('tashkeel') },
  { id: 'tatweel', run: builtin('tatweel') },
  { id: 'collapse-spaces', run: collapseSpaces },
  { id: 'punct-spaces', run: punctSpaces },
  { id: 'arabize-punct', run: arabizePunct },
  { id: 'join-lines', run: joinLines },
  { id: 'page-numbers', run: removePageNumbers },
  { id: 'latin-digits', run: builtin('latin-digits') },
  { id: 'hindi-digits', run: builtin('hindi-digits') },
  { id: 'bidi-marks', run: builtin('bidi-marks') },
  { id: 'steady', run: builtin('steady') },
].map((step) => Object.freeze({ ...step, label: `transforms.step.${step.id}` })));

export const STEP_IDS = Object.freeze(STEPS.map((step) => step.id));
const byId = new Map(STEPS.map((step) => [step.id, step]));

export function stepOf(id) {
  return byId.get(id) ?? null;
}

/** The limits Rust holds the saved list to (transforms_store.rs). */
export const LIMITS = Object.freeze({ transforms: 50, steps: 20, name: 60 });

/** The three examples the feature names, to start a new transform from. */
export const PRESETS = Object.freeze([
  { id: 'publish', name: 'transforms.preset.publish', steps: ['tashkeel', 'tatweel', 'collapse-spaces'] },
  { id: 'messages', name: 'transforms.preset.messages', steps: ['latin-digits', 'punct-spaces'] },
  { id: 'books', name: 'transforms.preset.books', steps: ['join-lines', 'collapse-spaces'] },
]);

/** `steps` run in order on the whole of `text`; a step turned off is passed
 *  by. An unknown step is passed by too, rather than lose the text. */
export function runSteps(text, steps) {
  let out = String(text ?? '');
  for (const entry of steps ?? []) {
    if (entry?.enabled === false) continue;
    const step = byId.get(entry?.step);
    if (!step) continue;
    const next = step.run(out);
    if (typeof next === 'string') out = next;
  }
  return out;
}

/** Each text the steps make, one after the other: `[text, after 1, ...]`.
 *  The compare view shows the last; a test checks it is the same as applying
 *  the steps by hand. */
export function runTrace(text, steps) {
  const trace = [String(text ?? '')];
  for (const entry of steps ?? []) {
    const last = trace[trace.length - 1];
    trace.push(entry?.enabled === false ? last : runSteps(last, [{ step: entry?.step }]));
  }
  return trace;
}

/** Why a definition cannot be saved, as an i18n key; null when it can. */
export function definitionError(def, others = []) {
  const name = String(def?.name ?? '').trim();
  if (!name) return 'transforms.error.nameEmpty';
  if ([...name].length > LIMITS.name) return 'transforms.error.nameLong';
  if (others.some((other) => other.id !== def.id && String(other.name).trim() === name)) return 'transforms.error.nameTaken';
  const steps = def?.steps ?? [];
  if (!steps.length) return 'transforms.error.noSteps';
  if (steps.length > LIMITS.steps) return 'transforms.error.tooManySteps';
  if (steps.some((entry) => !byId.has(entry?.step))) return 'transforms.error.unknownStep';
  if (def.shortcut != null) {
    if (!Number.isInteger(def.shortcut) || def.shortcut < 1 || def.shortcut > 9) return 'transforms.error.shortcut';
    if (others.some((other) => other.id !== def.id && other.shortcut === def.shortcut)) return 'transforms.error.shortcutTaken';
  }
  return null;
}

/** A definition as it is saved: trimmed, its steps `{ step, enabled }`. */
export function normalizeDefinition(def) {
  const shortcut = Number.isInteger(def?.shortcut) && def.shortcut >= 1 && def.shortcut <= 9 ? def.shortcut : null;
  return {
    id: String(def?.id ?? ''),
    name: String(def?.name ?? '').trim(),
    shortcut,
    steps: (def?.steps ?? []).map((entry) => ({ step: String(entry?.step ?? ''), enabled: entry?.enabled !== false })),
  };
}

/** A new id, not among `taken`. */
export function newId(taken = []) {
  const used = new Set(taken);
  for (let n = 1; ; n += 1) {
    const id = `t${Date.now().toString(36)}${n}`;
    if (!used.has(id)) return id;
  }
}

/** A saved transform as a list of `{ step }` for `runSteps`. */
export function applyDefinition(def, text) {
  return runSteps(text, def?.steps ?? []);
}
