// «حماية البيانات» (إصلاحا الاستيراد وبدء الالتقاط): مستخدم جديد يجرّب رفّ
// بأمثلة، ومستخدم حالي يستورد مثبّتاته ورفوفه باقية.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, speaks } from './helpers.mjs';

export default async function protect(lang) {
  const first = await openPage('firstrun', { lang, query: 'capture=off&racks=demo' });
  const writes = ['answer_capture_consent', 'update_settings', 'paste_item', 'copy_item', 'paste_text', 'copy_text'];
  const captureOn = async () => (await first.invoke('get_settings')).settings.captureEnabled;

  test(`${lang}: a new user tries the samples, and nothing is read or saved`, async () => {
    speaks(first, first.doc.body, ['اللغة / Language', 'العربية', 'English']);
    assert.equal(await captureOn(), false);
    await first.click(first.byId('try-samples'));
    const rows = [...first.doc.querySelectorAll('.trial-item')];
    assert.equal(rows.length, 4);
    await first.click(rows[1]);
    assert.equal(first.byId('trial-pasted').textContent, rows[1].textContent);
    speaks(first, first.byId('try-samples').ownerDocument.body, ['اللغة / Language', 'العربية', 'English']);
    for (const cmd of writes) assert.deepEqual(first.sent(cmd), [], cmd);
  });

  test(`${lang}: «later» leaves saving off`, async () => {
    await first.click(first.byId('trial-back'));
    await first.click(first.byId('capture-decline'));
    assert.deepEqual(first.sent('answer_capture_consent'), [{ start: false }]);
    assert.equal(await captureOn(), false);
    assert.deepEqual(first.errors, []);
  });

  test(`${lang}: an existing user imports pinned items alone, and the racks stay`, async () => {
    const page = await openPage('settings', { lang });
    const racks = async () => (await page.invoke('get_racks')).racks.map((r) => [r.n, r.item?.text ?? null]);
    const pinned = async () => (await page.invoke('get_state')).pinned.length;
    const [racksBefore, pinnedBefore, settingsBefore] = [await racks(), await pinned(), (await page.invoke('get_settings')).settings];
    assert.ok(racksBefore.some(([, text]) => text), 'something is on the racks');

    await page.click(page.byId('import-backup'));
    assert.equal(page.byId('backup-unlock-overlay').hidden, false, 'a sealed file asks for its password');
    speaks(page, page.byId('backup-unlock-overlay'));
    await page.type(page.byId('backup-unlock-password'), 'wrong-password');
    await page.click(page.byId('backup-unlock-accept'));
    assert.ok(page.byId('backup-unlock-error').textContent, 'a wrong password is said');
    speaks(page, page.byId('backup-unlock-overlay'));
    await page.type(page.byId('backup-unlock-password'), '12345678');
    await page.click(page.byId('backup-unlock-accept'));

    const overlay = page.byId('import-overlay');
    assert.equal(overlay.hidden, false, 'the preview, before anything is written');
    assert.deepEqual(page.sent('import_backup'), []);
    speaks(page, overlay);
    assert.equal(page.byId('import-racks').getAttribute('aria-checked'), 'false', 'local racks by default');
    await page.click(page.byId('import-preferences'));
    await page.click(page.byId('import-accept'));

    assert.equal(page.sent('import_backup').length, 1);
    assert.equal(page.sent('import_backup')[0].pinned, true);
    assert.deepEqual(page.sent('update_settings'), [], 'no preference or rack setting written');
    assert.equal(await pinned(), pinnedBefore + 1);
    assert.deepEqual(await racks(), racksBefore);
    assert.deepEqual((await page.invoke('get_settings')).settings, settingsBefore);
    speaks(page, page.byId('backup-status'));
    assert.deepEqual(page.errors, []);
  });
}
