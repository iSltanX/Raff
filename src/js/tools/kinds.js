// Which tools an item gets (features 09, 10, 16–18): each kind its own. Pure.
// The rows carry a long text cut, so a cut one is offered what only its whole
// could decide; the tool then reads it whole and says so if nothing is there.

import { parseColor } from './color.js';
import { isJson, parsePath } from './code.js';
import { extractValues } from './extract.js';
import { analyzeLink } from './link.js';

/** What Rust sends of a long text (PREVIEW_MAX_CHARS). */
export const CUT_AT = 1000;

export const isCut = (text) => [...text].length >= CUT_AT;

/** `asText`: the user said to treat it as text, so only what any text gets. */
export function toolsFor(item, { asText = false } = {}) {
  const out = new Set();
  if (!item) return out;
  if (item.type === 'image') return out.add('ocr');
  const text = String(item.text ?? '');
  if (isCut(text)) {
    if (/^\s*[[{]/u.test(text)) out.add('json');
    return out.add('extract');
  }
  if (!asText && parseColor(text)) out.add('color');
  else if (asText) {
    if (extractValues(text).some((entry) => entry.value !== text.trim())) out.add('extract');
  } else if (analyzeLink(text)) out.add('link');
  else if (isJson(text)) out.add('json');
  else if (parsePath(text)) out.add('path');
  else if (extractValues(text).some((entry) => entry.value !== text.trim())) out.add('extract');
  return out;
}
