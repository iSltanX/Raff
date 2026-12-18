// «التحكم بالخصوصية» (19، 20، 21، 23): يُخفى المحتوى أثناء العرض، ويفرغ
// الطابور المؤقت عند القفل، وتُستعاد مثبّتات من نسخة محمية بكلمة مرور.
// القفل نفسه يقع في Rust (rack_wipe.rs واختباراته)؛ هنا ما يصل الواجهة منه.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, ownWords, speaks } from './helpers.mjs';

export default async function privacy(lang) {
  const p = await openPage('panel', { lang, query: 'racks=queues&values=SECRET-one,SECRET-two,SECRET-three,SECRET-four' });
  const state = await p.invoke('get_state');
  const texts = [...state.pinned, ...state.history].map((i) => i.text);
  const everywhere = () => ownWords(p.doc.body);

  test(`${lang}: while presenting nothing copied is on screen or in a label`, async () => {
    assert.ok(everywhere().includes(texts[1].slice(0, 20)));
    await p.emit('raff://presentation', { active: true });
    for (const text of texts) assert.ok(!everywhere().includes(text.slice(0, 20)), text);
    assert.doesNotMatch(everywhere(), /SECRET/u);
    await p.emit('raff://presentation', { active: false });
    assert.ok(everywhere().includes(texts[1].slice(0, 20)));
  });

  test(`${lang}: what a lock empties is empty in the panel`, async () => {
    await p.emit('panel://shown');
    const chip = () => p.doc.querySelector('.rack-chip[data-n="3"]');
    assert.match(chip().textContent, /SECRET-one/u);
    await p.invoke('clear_rack', { n: 3 });
    // As Rust announces a wipe (rack_wipe.rs).
    await p.emit('raff://changed');
    const rack = (await p.invoke('get_racks')).racks[2];
    assert.equal(rack.queued, 0);
    assert.doesNotMatch(`${chip().textContent} ${chip().title}`, /SECRET/u);
    assert.deepEqual(p.errors, []);
  });

  test(`${lang}: chosen pinned items come back from a password-protected file`, async () => {
    const page = await openPage('settings', { lang });
    await page.click(page.byId('export-backup'));
    speaks(page, page.byId('backup-export-overlay'));
    for (const part of ['settings', 'transforms']) await page.click(page.byId(`backup-part-${part}`));
    await page.type(page.byId('backup-password'), 'long-password');
    await page.type(page.byId('backup-password-again'), 'long-password');
    await page.click(page.byId('backup-export-accept'));
    assert.deepEqual(page.sent('export_backup')[0].parts, { pinned: true, pictures: false, transforms: false, settings: false });
    speaks(page, page.byId('backup-status'));

    const count = (await page.invoke('get_state')).pinned.length;
    await page.click(page.byId('import-backup'));
    await page.type(page.byId('backup-unlock-password'), '12345678');
    await page.click(page.byId('backup-unlock-accept'));
    await page.click(page.byId('import-preferences'));
    for (const id of ['import-pictures', 'import-transforms']) await page.click(page.byId(id));
    await page.click(page.byId('import-accept'));
    assert.deepEqual(page.sent('import_backup'), [{ token: 'mock-backup', pinned: true, pictures: false, transforms: false }]);
    assert.deepEqual(page.sent('update_settings'), []);
    assert.equal((await page.invoke('get_state')).pinned.length, count + 1);
    assert.deepEqual(page.errors, []);
  });
}
