// «اللغة / Language» in «عام» (i18n-contract §1): two choices, each named in
// its own language and never translated. Choosing one saves `language`;
// Rust tells every window (`language-changed`), and this one switches as soon
// as the save is read back, with no reload.

import { normalizeLanguage, setLanguage } from '../i18n.js';
import { arrowIndex, el, save } from './core.js';

let choices = [];

/** The language the settings hold: Arabic where none is (an old file). */
const savedLanguage = (settings) => normalizeLanguage(settings?.language);

function choose(choice) {
  const language = normalizeLanguage(choice.dataset.language);
  return save({ language }).then((saved) => {
    // The read-back already switched the page; this covers a store that
    // does not echo the field (a test page, an old build).
    if (saved) setLanguage(language);
    return saved;
  });
}

/** Wires the language row in a new window. */
export function mount() {
  const group = el('language-segments');
  choices = [...group.querySelectorAll('[data-language]')];
  for (const choice of choices) {
    choice.addEventListener('click', () => void choose(choice));
  }

  group.addEventListener('keydown', (event) => {
    const index = choices.indexOf(event.target.closest?.('[role="radio"]'));
    if (index < 0) return;
    const nextIndex = arrowIndex(event.key, index, choices.length);
    if (nextIndex === null) return;
    event.preventDefault();
    const next = choices[nextIndex];
    next.focus();
    next.click();
  });
}

/** Marks the saved language. */
export function render(state) {
  const active = savedLanguage(state.settings);
  for (const choice of choices) {
    const on = choice.dataset.language === active;
    choice.classList.toggle('is-active', on);
    choice.setAttribute('aria-checked', String(on));
    choice.tabIndex = on ? 0 : -1;
  }
}
