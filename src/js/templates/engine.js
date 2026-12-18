// A template's text and its fields (4.2, feature 12), with no page and no
// Rust: what the fields of a body are, what each starts with at a use, and
// the message they make.
//
// A field is `{name}` in the body — any language, up to 40 characters, on one
// line — asked once however often it appears. `placeholders` in
// src-tauri/src/templates.rs finds the same names.

export const FIELD_KINDS = Object.freeze(['manual', 'gregorianDate', 'hijriDate', 'time', 'clipboard', 'rack']);
export const DATE_KINDS = Object.freeze(['gregorianDate', 'hijriDate']);
export const MAX_FIELDS = 20;

const PLACEHOLDER = /\{([^{}\r\n]{1,40})\}/gu;

/** The field names in `body`, each once, in the order they first appear. */
export function fieldNames(body) {
  const names = new Set();
  for (const match of String(body ?? '').matchAll(PLACEHOLDER)) {
    const name = match[1].trim();
    if (name) names.add(name);
  }
  return [...names];
}

/** The fields of `body`: what each was in `fields`, a new one typed by hand. */
export function syncFields(body, fields = []) {
  const held = new Map(fields.map((field) => [field.name, field]));
  return fieldNames(body).map((name) => ({ ...(held.get(name) ?? { name, kind: 'manual' }) }));
}

/** The language a message is written in, for the dates put into it. */
export function templateLang(body) {
  return /\p{Script=Arabic}/u.test(String(body ?? '')) ? 'ar' : 'en';
}

/**
 * Today's date or the time, as a field of `kind` writes it: 123 digits in
 * both languages, the Hijri date by the Umm al-Qura calendar.
 */
export function todayValue(kind, { now = new Date(), lang = 'ar', withYear = false } = {}) {
  const calendar = kind === 'hijriDate' ? 'islamic-umalqura' : 'gregory';
  const options =
    kind === 'time'
      ? { hour: 'numeric', minute: '2-digit' }
      : { day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}) };
  const text = new Intl.DateTimeFormat(`${lang}-u-ca-${calendar}-nu-latn`, options).format(now);
  // No direction marks inside the message: it is pasted into another app.
  return text.replace(/[\u200e\u200f\u061c]/gu, '');
}

/**
 * What each field starts with at one use, made afresh every time. `sources`
 * is what Rust read just now: `{ clipboard, racks: [{ n, text }] }`. An
 * absent source leaves the field empty, to be typed.
 */
export function initialValues(fields, { now = new Date(), lang = 'ar', sources = {} } = {}) {
  const racks = new Map((sources.racks ?? []).map((rack) => [rack.n, rack.text]));
  return new Map(
    fields.map((field) => {
      let value = '';
      if (field.kind === 'clipboard') value = sources.clipboard ?? '';
      else if (field.kind === 'rack') value = racks.get(field.rack) ?? '';
      else if (field.kind !== 'manual') value = todayValue(field.kind, { now, lang, withYear: field.withYear });
      return [field.name, value];
    })
  );
}

/** `body` with every field's value in its places. One pass, so a value that
 *  holds braces is left as it is; a brace that names no field stays. */
export function fill(body, values) {
  return String(body).replace(PLACEHOLDER, (whole, raw) => {
    const name = raw.trim();
    return values.has(name) ? values.get(name) : whole;
  });
}
