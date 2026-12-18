// «أرسل إلى طابور» (5.2): several values, one a queue place, through 3.2's
// command. The source rows go with them, so a memory-only one is never taken
// onto a permanent rack (4.1).

import { t } from '../i18n.js';
import { errorMessage, showToast } from '../panel/feedback.js';
import { glintRack, rackName } from '../panel/racks.js';
import { defaultRack, queueRacks } from '../panel/split.js';
import { valuesCount } from '../panel/queue.js';
import { S } from '../panel/state.js';
import { api } from '../store.js';

export const canSend = () => S.racks?.enabled === true && queueRacks().length > 0;

export async function sendValues(values, from) {
  const n = defaultRack(queueRacks(), values.length);
  if (n === null || values.length === 0) return false;
  try {
    await api.addToQueue(n, values, null, { from });
  } catch (err) {
    const noRoom = ['raff/queue-room', 'raff/queue-full', 'raff/batch-invalid'].includes(String(err));
    const words = noRoom ? t('compose.queue.noRoom', { rack: rackName(n), count: String(values.length) }) : errorMessage(err);
    showToast(words, undefined, 'error');
    return false;
  }
  showToast(t('racks.split.added', { count: valuesCount(values.length), rack: rackName(n) }));
  glintRack(n);
  return true;
}

/** Each item's whole text, in the order given (as copied). */
export async function sendItems(items) {
  let values;
  try {
    values = await Promise.all(items.map((item) => api.getItemText(item.id)));
  } catch (err) {
    showToast(errorMessage(err), undefined, 'error');
    return false;
  }
  return sendValues(values, items.map((item) => item.id));
}
