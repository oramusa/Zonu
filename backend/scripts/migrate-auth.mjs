import 'dotenv/config';
import fs from 'node:fs/promises';
import pg from 'pg';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL must be configured before applying the authentication migration.');
  process.exitCode = 1;
} else {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const sql = await fs.readFile(new URL('../db/migrations/20261007_auth_version.sql', import.meta.url), 'utf8');
    await pool.query(sql);
    console.log('Authentication migration applied successfully. Existing account data is preserved.');
  } catch {
    console.error('Authentication migration failed. Check database connectivity and migration permissions.');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
