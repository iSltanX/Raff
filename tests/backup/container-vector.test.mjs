// 5.3: the encrypted backup's container, opened by a second, independent
// implementation. `backup_crypto.rs` seals `container-v1.input.json` into
// exactly `container-v1.json` (its own test checks that byte for byte); here
// Node opens the same file with its own Argon2id and ChaCha20-Poly1305, and
// HChaCha20 written out below from draft-irtf-cfrg-xchacha — so the format
// described in docs/security/backup-encryption.md is the format the code
// writes, not only what the code agrees with itself about.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(path.join(here, 'fixtures', name), 'utf8');
const file = JSON.parse(read('container-v1.json'));
const input = JSON.parse(read('container-v1.input.json'));

/** HChaCha20 (draft-irtf-cfrg-xchacha §2.2): the subkey XChaCha20 uses. */
function hchacha20(key, nonce16) {
  const s = new Uint32Array(16);
  s.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
  for (let i = 0; i < 8; i += 1) s[4 + i] = key.readUInt32LE(i * 4);
  for (let i = 0; i < 4; i += 1) s[12 + i] = nonce16.readUInt32LE(i * 4);
  const rotl = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0;
  const qr = (a, b, c, d) => {
    s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl(s[d] ^ s[a], 16);
    s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl(s[b] ^ s[c], 12);
    s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl(s[d] ^ s[a], 8);
    s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl(s[b] ^ s[c], 7);
  };
  for (let round = 0; round < 10; round += 1) {
    qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
    qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
  }
  const out = Buffer.alloc(32);
  [0, 1, 2, 3, 12, 13, 14, 15].forEach((word, i) => out.writeUInt32LE(s[word], i * 4));
  return out;
}

/** XChaCha20-Poly1305 open: HChaCha20, then ChaCha20-Poly1305 (RFC 8439). */
function xchachaOpen(key, nonce24, aad, sealed) {
  const subkey = hchacha20(key, nonce24.subarray(0, 16));
  const iv = Buffer.concat([Buffer.alloc(4), nonce24.subarray(16)]);
  const decipher = crypto.createDecipheriv('chacha20-poly1305', subkey, iv, { authTagLength: 16 });
  decipher.setAAD(aad, { plaintextLength: sealed.length - 16 });
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
}

/** The header as the design document lays it out: one field a line. */
function associatedData(f) {
  return Buffer.from(
    [
      f.format, f.version,
      f.kdf.algorithm, f.kdf.version, f.kdf.memoryKib, f.kdf.iterations, f.kdf.parallelism, f.kdf.salt,
      f.cipher.algorithm, f.cipher.nonce,
    ].join('\n'),
    'utf8'
  );
}

function derive(password, f) {
  return Buffer.from(
    crypto.argon2Sync('argon2id', {
      message: Buffer.from(password.normalize('NFC'), 'utf8'),
      nonce: Buffer.from(f.kdf.salt, 'base64'),
      parallelism: f.kdf.parallelism,
      tagLength: 32,
      memory: f.kdf.memoryKib,
      passes: f.kdf.iterations,
    })
  );
}

function open(f, password) {
  return xchachaOpen(
    derive(password, f),
    Buffer.from(f.cipher.nonce, 'base64'),
    associatedData(f),
    Buffer.from(f.ciphertext, 'base64')
  );
}

test('HChaCha20 matches draft-irtf-cfrg-xchacha §2.2.1', () => {
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex');
  const nonce = Buffer.from('000000090000004a0000000031415927', 'hex');
  assert.equal(
    hchacha20(key, nonce).toString('hex'),
    '82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc'
  );
});

test('the header says what the design document says', () => {
  assert.equal(file.format, 'raff-backup-encrypted');
  assert.equal(file.version, 1);
  assert.deepEqual(Object.keys(file).sort(), ['cipher', 'ciphertext', 'format', 'kdf', 'version']);
  assert.equal(file.kdf.algorithm, 'argon2id');
  assert.equal(file.kdf.version, 19);
  assert.equal(file.cipher.algorithm, 'xchacha20-poly1305');
  assert.equal(Buffer.from(file.kdf.salt, 'base64').toString('hex'), input.saltHex);
  assert.equal(Buffer.from(file.cipher.nonce, 'base64').toString('hex'), input.nonceHex);
  assert.deepEqual(
    [file.kdf.memoryKib, file.kdf.iterations, file.kdf.parallelism],
    [input.memoryKib, input.iterations, input.parallelism]
  );
});

test('Node opens what Rust sealed, to the very plaintext', () => {
  const plain = open(file, input.password).toString('utf8');
  assert.equal(plain, input.plaintext);
  const payload = JSON.parse(plain);
  assert.equal(payload.format, 'raff-backup');
  assert.equal(payload.version, 2);
});

test('a wrong password, a changed header or a changed byte opens nothing', () => {
  assert.throws(() => open(file, `${input.password}!`));
  assert.throws(() => open({ ...file, kdf: { ...file.kdf, iterations: 4 } }, input.password));
  const sealed = Buffer.from(file.ciphertext, 'base64');
  sealed[3] ^= 1;
  assert.throws(() => open({ ...file, ciphertext: sealed.toString('base64') }, input.password));
});
