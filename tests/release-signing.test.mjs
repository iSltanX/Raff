// ت١١١ and its trial (2026-12-02): a release signed with one stable
// certificate keeps the Accessibility permission across updates, where an
// ad-hoc signature loses it with every build. The icon patch after
// `tauri build` re-signs the bundle, so it must re-sign with the identity the
// bundle was built with — `APPLE_SIGNING_IDENTITY` — or the certificate's
// signature is replaced by an ad-hoc one. Without that variable (CI, any
// other build) it stays ad-hoc, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { resignIdentity } from '../scripts/signing-identity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');

test('the re-sign uses the identity the bundle was built with, or ad-hoc without one', () => {
  assert.equal(resignIdentity({}), '-');
  assert.equal(resignIdentity({ APPLE_SIGNING_IDENTITY: '' }), '-');
  assert.equal(resignIdentity({ APPLE_SIGNING_IDENTITY: '   ' }), '-');
  assert.equal(resignIdentity({ APPLE_SIGNING_IDENTITY: '-' }), '-');
  assert.equal(
    resignIdentity({ APPLE_SIGNING_IDENTITY: '85B7F087075AC1333BA6A4901466F1DAA44AC404' }),
    '85B7F087075AC1333BA6A4901466F1DAA44AC404'
  );
  assert.equal(resignIdentity({ APPLE_SIGNING_IDENTITY: ' Raff Code Signing ' }), 'Raff Code Signing');
});

test('the icon patch re-signs through it, never with a hard-coded ad-hoc identity', () => {
  const script = read('scripts/apply-app-icon.mjs');
  assert.match(script, /import \{ resignIdentity \} from '\.\/signing-identity\.mjs';/u);
  assert.match(script, /run\('codesign', \['--force', '--sign', resignIdentity\(\), '--options', 'runtime', appPath\]\)/u);
  assert.doesNotMatch(script, /'--sign', '-'/u);
});

test('the bundle configuration stays ad-hoc: the certificate is given at release time only', () => {
  // A build without the certificate (CI, a contributor) must still sign.
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(conf.bundle.macOS.signingIdentity, '-');
});
