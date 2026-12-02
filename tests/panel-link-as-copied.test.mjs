// المرحلة ٧، من مراجعة المنطق المستقلة: الرابط يُقسم كما نُسخ، لا عبر محلّل
// URL. فالمحلّل يعرض «/wiki/رف» «%D8%B1…» والنطاق العربي بالـpunycode، فيرى
// المستخدم غير ما نسخ، ويضيع التمييز في الجزء المشفّر.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, minutesAgo, mountPanel, sampleItem } from './helpers/panel-harness.mjs';

test('panel: a link is shown as it was copied, and its match is marked there', async (t) => {
  const { dom, uncaught } = await mountPanel({
    pinned: [],
    history: [
      sampleItem('wiki', { type: 'link', text: 'https://ar.wikipedia.org/wiki/رفّ', createdAt: minutesAgo(1) }),
      sampleItem('idn', { type: 'link', text: 'https://مثال.السعودية/صفحة?س=١', createdAt: minutesAgo(2) }),
      sampleItem('two', { type: 'link', text: 'https://a.example\nnot one link', createdAt: minutesAgo(3) }),
      sampleItem('root', { type: 'link', text: 'https://example.com/', createdAt: minutesAgo(4) }),
    ],
    settings: null,
    axTrusted: true,
  });
  const doc = dom.window.document;
  const title = (id) => doc.querySelector(`.row[data-id="${id}"] .preview-title`);
  const part = (id, cls) => title(id).querySelector(`.${cls}`)?.textContent ?? null;

  await t.test('host and the rest as typed, Arabic and all', () => {
    assert.equal(part('wiki', 'link-host'), 'ar.wikipedia.org');
    assert.equal(part('wiki', 'link-rest'), '/wiki/رفّ');
    assert.equal(part('idn', 'link-host'), 'مثال.السعودية');
    assert.equal(part('idn', 'link-rest'), '/صفحة?س=١');
    assert.equal(part('root', 'link-host'), 'example.com');
    assert.equal(part('root', 'link-rest'), null, 'a bare «/» says nothing');
  });

  await t.test('anything that is not one address on one line is shown as copied', () => {
    assert.equal(title('two').querySelector('.link-host'), null);
    assert.equal(title('two').textContent, 'https://a.example\nnot one link');
  });

  await t.test('a match in an Arabic path is marked', async () => {
    const search = doc.getElementById('search');
    search.value = 'رف';
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await flush(10);
    assert.deepEqual([...title('wiki').querySelectorAll('mark')].map((mark) => mark.textContent), ['رفّ']);
  });

  assert.deepEqual(uncaught, []);
});
