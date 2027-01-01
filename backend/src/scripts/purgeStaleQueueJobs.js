// The historical destructive purge has been retired. This entry point now
// reports aggregate, bounded metadata only, even with no arguments.
// Usage: node src/scripts/purgeStaleQueueJobs.js [--dry-run]
// Explicit service URLs are required. Use a read-only database/Redis account.
import 'dotenv/config';
import IORedis from 'ioredis';
import pg from 'pg';
import { auditPdfRetention, createRetentionReaders } from '../pdfRetentionAudit.js';

async function run() {
  if (process.argv.slice(2).some(arg => arg !== '--dry-run')) {
    throw new Error('Only read-only audit mode is supported.');
  }
  if (!process.env.REDIS_URL || !process.env.DATABASE_URL) {
    throw new Error('Explicit REDIS_URL and DATABASE_URL are required.');
  }
  const redis = new IORedis(process.env.REDIS_URL, {
    lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 5000,
    commandTimeout: 5000, retryStrategy: () => null,
  });
  redis.on('error', () => {});
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  try {
    await redis.connect();
    await db.connect();
    await db.query('BEGIN READ ONLY');
    const report = await auditPdfRetention(createRetentionReaders(redis, db));
    await db.query('COMMIT');
    console.log(JSON.stringify({ mode: 'read-only', ...report }, null, 2));
  } finally {
    redis.disconnect();
    await db.end();
  }
}

run().catch(() => {
  // Connection errors and database diagnostics may contain sensitive details.
  console.error('Retention audit failed. No jobs were deleted. Only read-only mode with explicit service URLs is supported.');
  process.exitCode = 1;
});
