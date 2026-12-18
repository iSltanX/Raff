// JSON and file paths (feature 18). Pure.

/** Whether `text` is one JSON object or array. */
export function isJson(text) {
  const s = String(text ?? '').trim();
  if (!/^[[{]/u.test(s)) return false;
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lays valid JSON out again, moving only the space between tokens: every
 * string and number is copied as written (no re-serialising, so long ids and
 * `1.0` stay as they were). `indent` null gives one line.
 */
function relayout(text, indent) {
  const source = String(text).trim();
  if (!isJson(source)) return null;
  const tokens = source.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/gu);
  let out = '';
  let depth = 0;
  const line = () => (indent === null ? '' : `\n${indent.repeat(depth)}`);
  tokens.forEach((token, i) => {
    if (token === '{' || token === '[') {
      depth += 1;
      const empty = tokens[i + 1] === (token === '{' ? '}' : ']');
      out += token + (empty ? '' : line());
    } else if (token === '}' || token === ']') {
      depth -= 1;
      const empty = tokens[i - 1] === (token === '}' ? '{' : '[');
      out += (empty ? '' : line()) + token;
    } else if (token === ',') out += token + line();
    else if (token === ':') out += indent === null ? ':' : ': ';
    else out += token;
  });
  return out;
}

export const formatJson = (text) => relayout(text, '  ');
export const compactJson = (text) => relayout(text, null);

/**
 * `{ path, name, parent, ext }` when the whole of `text` is one file path, read
 * from the text alone (the file need not exist). `ext` null when there is none.
 */
export function parsePath(text) {
  let path = String(text ?? '').trim();
  const quoted = /^(["'])(.*)\1$/u.exec(path);
  if (quoted) path = quoted[2];
  if (!path || path.length > 1024 || /[\n\r\t<>|*?"]|:\/\//u.test(path)) return null;
  const windows = /^[A-Za-z]:\\/u.test(path);
  const rooted = windows || /^(?:~|\.{1,2})?\/(?![/\s])/u.test(path);
  const relative = !rooted && /^[^\s/\\:]+(?:\/[^\s/\\:]+)+$/u.test(path);
  if (!rooted && !relative) return null;
  const separator = windows ? '\\' : '/';
  const folder = path.endsWith(separator);
  const trimmed = folder ? path.slice(0, -1) : path;
  const cut = trimmed.lastIndexOf(separator);
  const name = trimmed.slice(cut + 1);
  if (!name) return null;
  const parent = trimmed.slice(0, cut) || separator;
  const dot = name.lastIndexOf('.');
  const ext = !folder && dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : null;
  // «/help» is a command, «and/or» a phrase: without a second level or an
  // extension it is not offered.
  if (relative && !/^[A-Za-z][A-Za-z0-9]{0,7}$/u.test(ext ?? '')) return null;
  if (!relative && !ext && !trimmed.slice(1).includes(separator) && !folder) return null;
  return { path, name, parent, ext };
}
