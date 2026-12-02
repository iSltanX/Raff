// Audit 021 ج2 / IMP-08: the search field is a combobox over the list of
// options. `aria-expanded` says whether that list is there to move into —
// options on screen — not whether one of them happens to be selected.
// Phase 7: a listbox (the re-imagined panel), which owns options and their
// groups and nothing else; the «end of results» line is for the eye, hidden
// from the accessibility tree, and the count is announced instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, mountPanel, sampleItem } from './helpers/panel-harness.mjs';

test('the combobox tells what its listbox holds', async () => {
  const { dom } = await mountPanel({
    pinned: [],
    history: [sampleItem('h1', { text: 'تفاحة' }), sampleItem('h2', { text: 'برتقالة' })],
    settings: null,
    axTrusted: true,
  });
  const doc = dom.window.document;
  const search = doc.getElementById('search');
  const list = doc.getElementById('list');
  const type = async (value) => {
    search.value = value;
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await flush(10);
  };

  assert.equal(doc.querySelectorAll('.row.selected').length, 0, 'idle: nothing selected');
  assert.equal(search.getAttribute('aria-expanded'), 'true', 'yet the rows are there');

  await type('تفاحة');
  const end = list.querySelector('.results-end');
  assert.ok(end, 'the end-of-results line');
  assert.equal(end.getAttribute('aria-hidden'), 'true');
  assert.equal(list.getAttribute('role'), 'listbox');
  assert.equal(list.hasAttribute('aria-rowcount'), false);
  for (const child of list.children) {
    if (child === end) continue;
    assert.equal(child.getAttribute('role'), 'group', `${child.className} is a group of options`);
    for (const option of child.querySelectorAll('.row')) assert.equal(option.getAttribute('role'), 'option');
  }

  // Spaces are no search: no closing line for «nothing».
  await type('   ');
  assert.equal(list.querySelector('.results-end'), null);

  await type('لا شيء يطابق');
  assert.equal(list.querySelectorAll('.row[data-id]').length, 0);
  assert.equal(search.getAttribute('aria-expanded'), 'false', 'nothing to move into');
});
