// The panel's «privacy» area (4.1): «استبعد هذا التطبيق من الحفظ» (feature
// 22), on the item in hand, beside its other actions in the menu the
// preview and ⌘K open. Added here, through the registry it is handed
// (src/js/actions/registry.js), and nowhere else — `src/js/actions/areas.js`
// calls this once when the panel starts.
//
// The exclusion holds from the next copy on. What was kept from the app
// before is left as it is; the toast says how much, and Settings › الخصوصية
// reviews and forgets it, a decision of its own. Undo takes back this
// exclusion and nothing else (`undo_exclude_app`).

import { plural, t } from '../i18n.js';
import { api } from '../store.js';
import { exclusionTarget } from './policy.js';

/** How long the toast offers Undo; the others, as the panel's. */
export const EXCLUDE_TOAST_MS = 8000;
const PIN_TOAST_MS = 3000;
const ACCESS_TOAST_MS = 6000;

/** The panel's feedback, loaded when first needed: this file is read where
 *  there is no page too (the registry's tests). */
const feedback = () => import('../panel/feedback.js');
async function showToast(...args) {
  (await feedback()).showToast(...args);
}
async function announce(words) {
  (await feedback()).announce(words);
}
async function errorMessage(err) {
  return (await feedback()).errorMessage(err);
}

const isolate = (name) => `\u2068${name}\u2069`;

/** What is still kept from the app, in words: on disk, in memory, pinned. */
export function keptWords(saved) {
  const kept = (saved?.onDisk ?? 0) + (saved?.inMemory ?? 0) + (saved?.pinned ?? 0);
  return kept === 0 ? t('privacy.exclude.nothingKept') : plural('privacy.exclude.kept', kept);
}

/** Excludes the app `item` was copied from, with its name, its effect and
 *  Undo said. Resolves to what happened: 'excluded', 'already', 'unknown'
 *  or 'failed'. */
export async function excludeSourceOf(item) {
  const target = exclusionTarget(item);
  if (!target) {
    await showToast(t('privacy.exclude.unknown'), ACCESS_TOAST_MS, 'error');
    return 'unknown';
  }
  const app = isolate(target.name);
  let answer;
  try {
    answer = await api.excludeApp(target.bundleId);
  } catch (err) {
    await showToast(await errorMessage(err), PIN_TOAST_MS, 'error');
    return 'failed';
  }
  if (!answer?.added) {
    await showToast(t('privacy.exclude.already', { app }), ACCESS_TOAST_MS);
    return 'already';
  }
  const said = `${t('privacy.exclude.done', { app })} ${keptWords(answer.saved)}`;
  await showToast(said, EXCLUDE_TOAST_MS, 'success', {
    label: t('privacy.exclude.undo'),
    onClick: () => void undoExclusion(target),
  });
  return 'excluded';
}

/** Undo: the app is captured again from the next copy. */
export async function undoExclusion(target) {
  try {
    const undone = await api.undoExcludeApp(target.bundleId);
    const words = undone ? t('privacy.exclude.undone', { app: isolate(target.name) }) : t('privacy.exclude.undoGone');
    await announce(words);
    await showToast(words, PIN_TOAST_MS, undone ? 'success' : 'error');
    return undone === true;
  } catch (err) {
    await showToast(await errorMessage(err), PIN_TOAST_MS, 'error');
    return false;
  }
}

/** What a rack that writes to disk says to a row kept in memory alone
 *  (4.1), in the panel's words for Rust's refusals. */
export const MEMORY_ONLY_RACK = 'raff/memory-only-rack';

/** Adds this area's actions to `registry`. */
export function register(registry) {
  void feedback()
    .then(({ ERROR_MESSAGES }) => {
      ERROR_MESSAGES[MEMORY_ONLY_RACK] ??= () => t('privacy.rack.memoryOnly');
    })
    .catch(() => {});
  registry.registerAction({
    id: 'privacy:exclude-app',
    group: 'privacy',
    label: (ctx) => {
      const target = exclusionTarget(ctx?.item);
      return target ? t('privacy.exclude.actionNamed', { app: isolate(target.name) }) : t('privacy.exclude.action');
    },
    // One item in hand; without a known source it still shows, and says why
    // it cannot act.
    applies: (ctx) => Boolean(ctx?.item),
    run: (ctx) => excludeSourceOf(ctx.item),
  });
}
