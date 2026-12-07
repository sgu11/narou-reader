/**
 * Lightweight migration runner — reads drizzle journal and applies
 * pending SQL files directly via postgres. No drizzle-kit/esbuild needed.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { recoverConcurrentMigration } from './scripts/migration-recovery.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  if (process.env.NODE_ENV === 'production') {
    console.error('DATABASE_URL is not set; refusing to boot the server without migrations.');
    process.exit(1);
  }
  console.error('DATABASE_URL is not set, skipping migrations.');
  process.exit(0);
}

const DRIZZLE_DIR = path.resolve('drizzle');
const JOURNAL_PATH = path.join(DRIZZLE_DIR, 'meta', '_journal.json');
const MIGRATIONS_TABLE = '__drizzle_migrations';

const sql = postgres(DATABASE_URL, { max: 1, connect_timeout: 10 });

try {
  // Session lock covers journal reads, non-transactional DDL and recording.
  // max:1 keeps this lock and every migration on the same connection.
  await sql`SELECT pg_advisory_lock(1936224116, 1)`;
  // Ensure migrations tracking table exists
  await sql`
    CREATE TABLE IF NOT EXISTS ${sql(MIGRATIONS_TABLE)} (
      id SERIAL PRIMARY KEY,
      hash TEXT NOT NULL,
      created_at BIGINT
    )
  `;

  // Realign SERIAL sequence with max(id). Prior runs that inserted explicit ids
  // (drizzle-orm/migrator) leave the sequence behind, causing PK collisions here.
  await sql.unsafe(`
    SELECT setval(
      pg_get_serial_sequence('${MIGRATIONS_TABLE}', 'id'),
      COALESCE((SELECT MAX(id) FROM ${MIGRATIONS_TABLE}), 0) + 1,
      false
    )
  `);

  // Read journal
  const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf-8'));
  const entries = journal.entries;

  // Get already-applied migrations. This runner records entry.tag as hash,
  // while drizzle-orm/migrator records a SHA-256 of the SQL content — accept
  // either so databases written by the official migrator are not re-applied.
  const applied = await sql`SELECT hash FROM ${sql(MIGRATIONS_TABLE)}`;
  const appliedSet = new Set(applied.map((r) => r.hash));

  let count = 0;
  for (const entry of entries) {
    if (appliedSet.has(entry.tag)) continue;

    const sqlFile = path.join(DRIZZLE_DIR, `${entry.tag}.sql`);
    const content = fs.readFileSync(sqlFile, 'utf-8');
    const contentHash = crypto.createHash('sha256').update(content).digest('hex');
    if (appliedSet.has(contentHash)) continue;

    // Some statements (CREATE INDEX CONCURRENTLY) cannot run inside a transaction.
    // Files may opt out via a header directive on its own line: -- migrate:no-transaction
    const noTransaction = /^[ \t]*--[ \t]*migrate:no-transaction[ \t]*$/m.test(content);

    // Split on drizzle statement breakpoints
    const statements = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);

    console.log(
      `  Applying migration: ${entry.tag} (${statements.length} statements${noTransaction ? ', no-transaction' : ''})`
    );

    if (noTransaction) {
      const recovered = await recoverConcurrentMigration(sql, entry.tag);
      if (!recovered) {
        for (const stmt of statements) {
          await sql.unsafe(stmt);
        }
      }
      await sql`INSERT INTO ${sql(MIGRATIONS_TABLE)} (hash, created_at) VALUES (${entry.tag}, ${entry.when})`;
    } else {
      await sql.begin(async (tx) => {
        for (const stmt of statements) {
          await tx.unsafe(stmt);
        }
        await tx`INSERT INTO ${tx(MIGRATIONS_TABLE)} (hash, created_at) VALUES (${entry.tag}, ${entry.when})`;
      });
    }

    count++;
  }

  if (count === 0) {
    console.log('  No pending migrations.');
  } else {
    console.log(`  Applied ${count} migration(s).`);
  }
} catch (err) {
  console.error('Migration failed:', err.message);
  process.exit(1);
} finally {
  await sql.end();
}
