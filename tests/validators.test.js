import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEmail, validatePassword, validateJob, safeEqual, checkSecrets, setupLimit, JOB_OPS, PLACEHOLDER_SECRET } from '../server/validators.js';

test('email: accepts a normal address and lowercases it', () => assert.equal(validateEmail('  User@Example.COM ').value, 'user@example.com'));
test('email: rejects missing @, spaces and short domains', () => {
  for (const bad of ['plain', 'a b@c.com', 'a@b', 'a@b.c', '', null]) assert.ok(validateEmail(bad).error, String(bad));
});
test('email: rejects addresses longer than 254 characters', () => assert.ok(validateEmail('a'.repeat(250) + '@x.com').error));
test('password: needs 8+ characters with a letter and a number', () => {
  assert.ok(validatePassword('short1').error);
  assert.ok(validatePassword('longpassword').error);
  assert.ok(validatePassword('12345678').error);
  assert.equal(validatePassword('Passw0rdOK').value, 'Passw0rdOK');
});
test('password: rejects more than 128 characters', () => assert.ok(validatePassword('a1'.repeat(65)).error));

test('job: valid compress request passes', () => assert.equal(validateJob({ operation: 'compress', format: 'pdf', options: { level: 'high' }, size_bytes: 1000 }, 10), null));
test('job: unknown operation or wrong input format is rejected', () => {
  assert.equal(validateJob({ operation: 'hack', format: 'pdf', size_bytes: 1 }, 10).status, 400);
  assert.equal(validateJob({ operation: 'word_to_pdf', format: 'pdf', size_bytes: 1 }, 10).status, 400);
});
test('job: compression level and OCR language are validated', () => {
  assert.equal(validateJob({ operation: 'compress', format: 'pdf', options: { level: 'extreme' }, size_bytes: 1 }, 10).status, 400);
  assert.equal(validateJob({ operation: 'ocr', format: 'pdf', options: { language: 'fra' }, size_bytes: 1 }, 10).status, 400);
  assert.equal(validateJob({ operation: 'ocr', format: 'pdf', options: { language: 'eng+ara' }, size_bytes: 1 }, 10), null);
});
test('job: size limit returns 413 and negative sizes are invalid', () => {
  assert.equal(validateJob({ operation: 'edit_pdf', format: 'pdf', size_bytes: 11 * 1048576 }, 10).status, 413);
  assert.equal(validateJob({ operation: 'edit_pdf', format: 'pdf', size_bytes: -5 }, 10).status, 413);
  assert.equal(validateJob({ operation: 'edit_pdf', format: 'pdf', size_bytes: 'abc' }, 10).status, 413);
  assert.equal(validateJob({ operation: 'edit_pdf', format: 'pdf', size_bytes: 20 * 1048576 }, 25), null);
});
test('job: PDF editor operations are accepted for PDFs only', () => {
  assert.deepEqual(JOB_OPS.organize_pdf, ['pdf']);
  assert.deepEqual(JOB_OPS.edit_pdf, ['pdf']);
});

test('setup key: compared in constant time and exact', () => {
  assert.equal(safeEqual('my-key', 'my-key'), true);
  assert.equal(safeEqual('my-key', 'my-kez'), false);
  assert.equal(safeEqual('', undefined), true);
  assert.equal(safeEqual('x', undefined), false);
});
test('secrets: missing or placeholder JWT_SECRET stops the server', () => {
  assert.ok(checkSecrets({ DATABASE_URL: 'x' }).fatal.length > 0);
  assert.ok(checkSecrets({ DATABASE_URL: 'x', JWT_SECRET: PLACEHOLDER_SECRET }).fatal.length > 0);
  assert.ok(checkSecrets({ JWT_SECRET: 'a'.repeat(40) }).fatal.length > 0);
});
test('secrets: strong config passes, short JWT or missing setup key only warn', () => {
  const ok = checkSecrets({ DATABASE_URL: 'x', JWT_SECRET: 'a'.repeat(40), SETUP_KEY: 'longenoughkey' });
  assert.deepEqual(ok, { fatal: [], warnings: [] });
  const weak = checkSecrets({ DATABASE_URL: 'x', JWT_SECRET: 'short-secret' });
  assert.equal(weak.fatal.length, 0);
  assert.equal(weak.warnings.length, 2);
});
test('admin setup limit defaults to 2 and stays within 1..10', () => {
  assert.equal(setupLimit({}), 2);
  assert.equal(setupLimit({ MAX_SETUP_ADMINS: '3' }), 3);
  assert.equal(setupLimit({ MAX_SETUP_ADMINS: '99' }), 10);
  assert.equal(setupLimit({ MAX_SETUP_ADMINS: 'abc' }), 2);
});
