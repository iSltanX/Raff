// The documents come in two equal versions (6.2): the same sections in the same
// order, a switch link at the top of each, links that lead somewhere, and an
// example in the guide for every feature of the plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => readFileSync(path.join(project, file), 'utf8');

const PAIRS = [
  ['README.md', 'README.en.md'],
  ['PRIVACY.md', 'PRIVACY.en.md'],
  ['docs/guide/ar.md', 'docs/guide/en.md'],
];

/** Prose only: fenced code is neither a heading nor a link. */
const prose = (file) => read(file).replace(/^ *(>\s*)?```[\s\S]*?```/gmu, '');
const headings = (file) => [...prose(file).matchAll(/^(#{1,6}) +(.+)$/gmu)].map((m) => ({ level: m[1].length, text: m[2] }));

/** GitHub's anchor for a heading: letters, marks, digits, spaces and hyphens. */
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/<[^>]+>/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /gu, '-');

const links = (file) => [
  ...[...prose(file).matchAll(/\]\(([^)\s]+)\)/gu)].map((m) => m[1]),
  ...[...prose(file).matchAll(/(?:href|src|srcset)="([^"]+)"/gu)].map((m) => m[1]),
];

for (const [ar, en] of PAIRS) {
  test(`${ar} and ${en} have the same sections`, () => {
    assert.deepEqual(
      headings(ar).map((h) => h.level),
      headings(en).map((h) => h.level),
      `${ar}: ${headings(ar).length} headings, ${en}: ${headings(en).length}`
    );
  });

  test(`${ar} and ${en} switch to each other at the top`, () => {
    for (const [from, to] of [[ar, en], [en, ar]]) {
      const top = read(from).split('\n').slice(0, 12).join('\n');
      const target = path.relative(path.dirname(from), to);
      assert.ok(top.includes(`](${target})`), `${from} has no switch to ${target} at its top`);
    }
  });

  test(`every link in ${ar} and ${en} leads somewhere`, () => {
    for (const file of [ar, en]) {
      for (const link of links(file)) {
        if (/^(https?|mailto):/u.test(link)) continue;
        const [target, fragment] = link.split('#');
        const found = target ? path.join(path.dirname(file), target) : file;
        assert.ok(existsSync(path.join(project, found)), `${file}: ${link} is missing`);
        if (fragment) {
          const anchors = [...headings(found).map((h) => slug(h.text)), ...[...read(found).matchAll(/<a id="([^"]+)"/gu)].map((m) => m[1])];
          assert.ok(anchors.includes(decodeURIComponent(fragment)), `${file}: no «${fragment}» in ${found}`);
        }
      }
    }
  });
}

test('the guide has an example for every feature, in both languages', () => {
  for (const file of ['docs/guide/ar.md', 'docs/guide/en.md']) {
    const marker = file.endsWith('ar.md') ? /\*مثال:\*/u : /\*Example:\*/u;
    // A feature's section runs from its anchors to the next heading after it.
    const sections = read(file).split(/(?=^<a id="f\d\d"><\/a>$)/mu);
    const seen = new Set();
    let pending = [];
    for (const section of sections) {
      const ids = [...section.matchAll(/<a id="f(\d\d)"><\/a>/gu)].map((m) => Number(m[1]));
      if (!ids.length) continue;
      pending.push(...ids);
      const heading = section.search(/^###? /mu);
      if (heading < 0) continue; // two anchors over one section
      const body = section.slice(heading).split('\n').slice(1).join('\n').split(/^#{2,3} /mu)[0];
      assert.match(body, marker, `${file}: no example for ${pending.join(', ')}`);
      pending.forEach((id) => seen.add(id));
      pending = [];
    }
    const missing = Array.from({ length: 25 }, (_, i) => i + 1).filter((id) => !seen.has(id));
    assert.deepEqual(missing, [], `${file}: features with no section`);
  }
});
