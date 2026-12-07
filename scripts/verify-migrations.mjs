import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { recoverConcurrentMigration } from './migration-recovery.mjs';

const url = process.env.TEST_DATABASE_URL;
if (
  !url ||
  !URL.canParse(url) ||
  !/(?:^|[_-])test(?:[_-]|$)/i.test(new URL(url).pathname.slice(1))
) {
  throw new Error('TEST_DATABASE_URL must name an isolated test database');
}
const schema = `migration_test_${randomUUID().replaceAll('-', '')}`;
const sql = postgres(url, { max: 1 });
try {
  await sql`CREATE SCHEMA ${sql(schema)}`;
  await sql`SET search_path TO ${sql(schema)}`;
  for (const phase of ['fresh', 'index', 'constraint', 'complete', 'invalid']) {
    await sql`CREATE TABLE novels (source_site text, source_id text CONSTRAINT novels_source_id_unique UNIQUE)`;
    if (phase === 'invalid') {
      await sql`ALTER TABLE novels DROP CONSTRAINT novels_source_id_unique`;
      await sql`INSERT INTO novels VALUES ('syosetu', 'same'), ('syosetu', 'same')`;
      await assert.rejects(
        sql`CREATE UNIQUE INDEX CONCURRENTLY novels_site_id_unique_idx ON novels(source_site, source_id)`
      );
      await sql`DELETE FROM novels`;
    } else if (phase !== 'fresh') {
      await sql`CREATE UNIQUE INDEX CONCURRENTLY novels_site_id_unique_idx ON novels(source_site, source_id)`;
      if (phase === 'constraint' || phase === 'complete') {
        await sql`ALTER TABLE novels ADD CONSTRAINT novels_site_id_unique UNIQUE USING INDEX novels_site_id_unique_idx`;
      }
      if (phase === 'complete')
        await sql`ALTER TABLE novels DROP CONSTRAINT novels_source_id_unique`;
    }
    await recoverConcurrentMigration(sql, '0025_source_composite_unique_concurrent');
    await recoverConcurrentMigration(sql, '0025_source_composite_unique_concurrent');
    await sql`INSERT INTO novels VALUES ('syosetu', 'same'), ('kakuyomu', 'same')`;
    await assert.rejects(sql`INSERT INTO novels VALUES ('syosetu', 'same')`);
    const [index] =
      await sql`SELECT indisvalid FROM pg_index WHERE indexrelid = 'novels_site_id_unique'::regclass`;
    assert.equal(index.indisvalid, true);
    await sql`DROP TABLE novels`;
    console.log(`0025 recovery: ${phase} passed`);
  }
  await sql`CREATE TABLE translations(episode_id uuid, created_at timestamptz, target_language text)`;
  await sql`INSERT INTO translations VALUES ('00000000-0000-0000-0000-000000000001', now(), 'ko'), ('00000000-0000-0000-0000-000000000001', now(), 'ko')`;
  await assert.rejects(
    sql`CREATE UNIQUE INDEX CONCURRENTLY translations_episode_created_ko_idx ON translations(episode_id)`
  );
  await sql`DELETE FROM translations`;
  await recoverConcurrentMigration(sql, '0026_translations_ko_partial_idx');
  await sql`CREATE INDEX CONCURRENTLY IF NOT EXISTS translations_episode_created_ko_idx
    ON translations(episode_id, created_at DESC) WHERE target_language = 'ko'`;
  await recoverConcurrentMigration(sql, '0026_translations_ko_partial_idx');
  const [index] = await sql`SELECT indisvalid FROM pg_index
    WHERE indexrelid = 'translations_episode_created_ko_idx'::regclass`;
  assert.equal(index.indisvalid, true);
  console.log('0026 invalid index recovery and valid index retention passed');
} finally {
  await sql`SET search_path TO public`;
  await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
  await sql.end();
}
