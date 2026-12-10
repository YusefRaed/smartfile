// Demo data for grading and local testing:  npm run seed
// Creates demo accounts (admin, vip, user), a VIP subscription, one sample job and feedback message.
// Safe to run more than once. Refuses to run in production unless SEED_DEMO=true.
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.DATABASE_URL) { console.error('Missing DATABASE_URL environment variable.'); process.exit(1); }
if (process.env.NODE_ENV === 'production' && process.env.SEED_DEMO !== 'true') {
  console.error('Refusing to create demo accounts in production. Set SEED_DEMO=true if you really want this.');
  process.exit(1);
}
const password = process.env.SEED_PASSWORD || 'Demo12345';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }, connectionTimeoutMillis: 20000 });
pool.on('error', (e) => console.error('Pool error:', e.message));
const dir = path.dirname(fileURLToPath(import.meta.url));

try {
  await pool.query(await fs.readFile(path.join(dir, 'schema.sql'), 'utf8'));
  const hash = await bcrypt.hash(password, 12);
  const accounts = [['admin@smartfile.demo', 'admin'], ['vip@smartfile.demo', 'vip'], ['user@smartfile.demo', 'user']];
  for (const [email, role] of accounts) {
    await pool.query('INSERT INTO users(email,password_hash,role) VALUES($1,$2,$3) ON CONFLICT (email) DO NOTHING', [email, hash, role]);
  }
  await pool.query(`INSERT INTO subscriptions(user_id,plan_id,status,started_at,expires_at)
    SELECT u.id, p.id, 'active', NOW(), NOW() + INTERVAL '30 days' FROM users u, plans p
    WHERE u.email = 'vip@smartfile.demo' AND p.code = 'monthly' AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id)`);
  await pool.query(`INSERT INTO payments(user_id,subscription_id,amount_cents,currency,status,provider,provider_ref)
    SELECT s.user_id, s.id, 499, 'USD', 'succeeded', 'demo', 'DEMO-SEED' FROM subscriptions s JOIN users u ON u.id = s.user_id
    WHERE u.email = 'vip@smartfile.demo' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id)`);
  await pool.query(`INSERT INTO feedback(user_id,category,message)
    SELECT u.id, 'other', 'Demo feedback: the compression levels are easy to use.' FROM users u
    WHERE u.email = 'user@smartfile.demo' AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.user_id = u.id)`);
  await pool.query(`WITH f AS (
      INSERT INTO uploaded_files(user_id,original_name,format,size_bytes)
      SELECT u.id, 'sample-report.pdf', 'pdf', 2400000 FROM users u
      WHERE u.email = 'user@smartfile.demo' AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.user_id = u.id)
      RETURNING id, user_id)
    INSERT INTO jobs(user_id,uploaded_file_id,operation,options,input_format,output_format,input_size,output_size,download_name,status,completed_at)
    SELECT user_id, id, 'compress', '{"level":"medium"}'::jsonb, 'pdf', 'pdf', 2400000, 900000, 'sample-report-compressed.pdf', 'completed', NOW() FROM f`);
  console.log('Seed complete. Demo accounts (password: %s):', password);
  for (const [email, role] of accounts) console.log(`  ${role.padEnd(5)} ${email}`);
} catch (e) {
  console.error('Seed failed:', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
