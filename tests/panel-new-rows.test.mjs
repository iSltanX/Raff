// المرحلة ٧: اللوحة الجديدة بلا الرفوف (التقرير §٧.١، والنموذج في Raff-lab/prototypes).
// - الحقل combobox على listbox، والصف option بلا خلايا ولا مربّع نوع.
// - المصدر والوقت ملتصقان بالمحتوى، والرابط نطاقه بالحبر واتجاهه على عنصره.
// - ⌘1–9 ظاهرة دائمًا، والخط الزمني الواحد في ألواح «اليوم» و«أمس» و«أقدم»،
//   والمثبّت في مكانه بعلامة، فيبقى ⌘1 لآخر ما نُسخ.
// - تمييز المطابقة بالأصفر، و«من:» والأيام، والحالات الفارغة.
// - منطقتا إعلان دائمتان: status وalert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, mountPanel, sampleItem, wait } from './helpers/panel-harness.mjs';

const now = Date.now();
const midnight = new Date(now);
midnight.setHours(0, 0, 0, 0);
const YESTERDAY = midnight.getTime() - 6 * 3_600_000;
const OLDER = midnight.getTime() - 5 * 86_400_000;

test('panel: the new rows, day panels, search and announcements', async (t) => {
  const { dom, uncaught } = await mountPanel({
    pinned: [
      sampleItem('p1', { text: 'توقيع البريد الرسمي', isPinned: true, pinnedOrder: 0, createdAt: OLDER, sourceApp: 'Mail' }),
    ],
    history: [
      sampleItem('t1', { text: 'الاجتماع في قاعة الإبداع', createdAt: now - 1000, sourceApp: 'الملاحظات' }),
      sampleItem('l1', {
        type: 'link',
        text: 'https://developer.apple.com/design/human-interface-guidelines',
        createdAt: now - 2000,
        sourceApp: 'Safari',
      }),
      sampleItem('y1', {
        type: 'link',
        text: 'https://github.com/iSltanX/Raff/releases/latest',
        createdAt: YESTERDAY,
        sourceApp: 'Safari',
      }),
      sampleItem('o1', { text: 'رقم الحوالة', createdAt: OLDER - 1000, sourceApp: 'Notes' }),
    ],
    settings: null,
    axTrusted: true,
  });
  const doc = dom.window.document;
  const search = doc.getElementById('search');
  const list = doc.getElementById('list');
  const row = (id) => list.querySelector(`.row[data-id="${id}"]`);
  const ids = () => [...list.querySelectorAll('.row')].map((r) => r.dataset.id);
  const type = async (value) => {
    search.value = value;
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await flush(10);
  };
  const status = doc.getElementById('feedback-announcer');
  const alert = doc.getElementById('alert-announcer');

  await t.test('combobox over a listbox of options, with no cells and no type box', () => {
    assert.equal(search.getAttribute('role'), 'combobox');
    assert.equal(search.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(list.getAttribute('role'), 'listbox');
    assert.equal(list.querySelectorAll('[role="gridcell"], [role="row"]').length, 0);
    for (const r of list.querySelectorAll('.row')) {
      assert.equal(r.getAttribute('role'), 'option', r.dataset.id);
      assert.equal(r.querySelector('.row-kind'), null, `${r.dataset.id}: no type box`);
    }
  });

  await t.test('one timeline in day panels — today, yesterday, older — each a labelled group', () => {
    assert.deepEqual(ids(), ['t1', 'l1', 'y1', 'p1', 'o1']);
    const groups = [...list.querySelectorAll('[role="group"]')];
    const name = (group) => doc.getElementById(group.getAttribute('aria-labelledby'))?.textContent;
    assert.deepEqual(groups.map(name), ['اليوم', 'أمس', 'أقدم']);
    assert.deepEqual(
      groups.map((group) => [...group.querySelectorAll('.row')].map((r) => r.dataset.id)),
      [['t1', 'l1'], ['y1'], ['p1', 'o1']]
    );
    for (const child of list.children) {
      assert.equal(child.getAttribute('role'), 'group', 'a listbox owns groups of options');
    }
  });

  await t.test('a pinned row is marked in place, and says so', () => {
    assert.ok(row('p1').querySelector('.row-meta .row-pin-mark[aria-hidden="true"]'));
    assert.match(row('p1').textContent, /^مثبّت، /u);
    assert.equal(row('t1').querySelector('.row-pin-mark'), null);
  });

  await t.test('source and time sit right after the content, on its line', () => {
    const line = row('t1').querySelector('.row-line');
    assert.ok(line, 'one line holds the content and its meta');
    const title = line.querySelector('.preview-title');
    const meta = line.querySelector('.row-meta');
    assert.equal(title.nextElementSibling, meta, 'the meta follows the content directly');
    assert.equal(meta.querySelector('.row-source').textContent, 'الملاحظات');
    assert.ok(meta.querySelector('.row-time').textContent.length > 0);
  });

  await t.test('a link: its domain in ink, the rest quieter, its direction on the element itself', () => {
    const title = row('l1').querySelector('.preview-title');
    assert.equal(title.getAttribute('dir'), 'ltr');
    assert.equal(title.querySelector('.link-host').textContent, 'developer.apple.com');
    assert.equal(title.querySelector('.link-rest').textContent, '/design/human-interface-guidelines');
  });

  await t.test('⌘1–9 are always shown, in Latin, and the option says its shortcut', () => {
    const rows = [...list.querySelectorAll('.row')];
    rows.forEach((r, index) => {
      const slot = r.querySelector('.row-index');
      assert.equal(slot.textContent, `⌘${index + 1}`);
      assert.equal(slot.getAttribute('dir'), 'ltr');
      assert.equal(slot.getAttribute('aria-hidden'), 'true');
      assert.equal(r.getAttribute('aria-keyshortcuts'), `Meta+${index + 1}`);
    });
  });

  await t.test('each option says its place in the whole list, not in its day panel', () => {
    const rows = [...list.querySelectorAll('.row')];
    rows.forEach((r, index) => {
      assert.equal(r.getAttribute('aria-posinset'), String(index + 1), r.dataset.id);
      assert.equal(r.getAttribute('aria-setsize'), String(rows.length));
    });
  });

  await t.test('the ear hears where the content ends: a comma before the source', () => {
    const meta = row('t1').querySelector('.row-meta');
    assert.equal(meta.firstElementChild.className, 'sr-only');
    assert.equal(meta.firstElementChild.textContent, '، ');
  });

  await t.test('the hover buttons are the mouse’s: out of the tab order and the accessibility tree', () => {
    const actions = row('t1').querySelector('.row-actions');
    assert.equal(actions.getAttribute('aria-hidden'), 'true');
    for (const button of actions.querySelectorAll('button')) assert.equal(button.tabIndex, -1);
  });

  await t.test('two permanent announcement regions, and nothing else announces', () => {
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(alert.getAttribute('role'), 'alert');
    assert.equal(doc.getElementById('preview-announcer'), null, 'the preview speaks through status');
    assert.equal(doc.querySelectorAll('.sr-only[aria-live]').length, 2);
  });

  await t.test('a match is marked in yellow where it is, and the count is announced', async () => {
    await type('الابداع');
    assert.deepEqual(ids(), ['t1']);
    const marks = [...row('t1').querySelectorAll('mark')];
    assert.deepEqual(marks.map((mark) => mark.textContent), ['الإبداع']);
    assert.equal(row('t1').querySelector('.preview-title').textContent, 'الاجتماع في قاعة الإبداع');
    await wait(450);
    assert.equal(status.textContent, 'نتيجة واحدة');
  });

  await t.test('«من:» narrows by the app, and a day word by the day', async () => {
    await type('من: Safari');
    assert.deepEqual(ids(), ['l1', 'y1']);
    // Found by their app: the app is what is marked, and nothing else.
    assert.deepEqual(
      [...list.querySelectorAll('mark')].map((mark) => [mark.closest('.row').dataset.id, mark.parentElement.className, mark.textContent]),
      [['l1', 'row-source', 'Safari'], ['y1', 'row-source', 'Safari']]
    );
    await type('أمس');
    assert.deepEqual(ids(), ['y1']);
    await type('من: Safari github');
    assert.deepEqual(ids(), ['y1']);
    assert.deepEqual([...row('y1').querySelectorAll('mark')].map((mark) => mark.textContent), ['github', 'Safari']);
  });

  await t.test('no results says what was searched and how to search', async () => {
    await type('zzz');
    const view = list.querySelector('.state-view.is-no-results');
    assert.match(view.querySelector('.state-title').textContent, /^لا نتائج تطابق «⁨zzz⁩»$/u);
    assert.match(view.querySelector('.state-sub').textContent, /«من:»/u);
    await wait(450);
    assert.equal(status.textContent, 'لا نتائج');
    await type('');
    assert.deepEqual(ids(), ['t1', 'l1', 'y1', 'p1', 'o1']);
  });

  assert.deepEqual(uncaught, []);
});
