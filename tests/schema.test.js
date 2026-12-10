import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const schema = await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8');
test('PostgreSQL schema defines core relational tables', () => {
  for (const table of ['users','plans','subscriptions','payments','uploaded_files','jobs','feedback','audit_logs','auth_sessions']) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\s*\\(`, 'i'), `${table} table missing`);
  }
});
test('schema uses relational foreign keys and useful indexes', () => {
  assert.match(schema, /REFERENCES users\(id\)/i);
  assert.match(schema, /REFERENCES plans\(id\)/i);
  assert.match(schema, /CREATE INDEX IF NOT EXISTS jobs_user_created_idx/i);
  assert.doesNotMatch(schema, /indexedDB|CREATE TABLE.*kv/i);
});
test('schema has at least six normalised entities and constrains roles', () => {
  const tables = schema.match(/CREATE TABLE IF NOT EXISTS/gi) || [];
  assert.ok(tables.length >= 6);
  assert.match(schema, /role IN \('user','vip','admin'\)/);
  assert.match(schema, /email VARCHAR\(254\) NOT NULL UNIQUE/);
});
