export async function recoverConcurrentMigration(sql, tag) {
  if (tag === '0025_source_composite_unique_concurrent') {
    const [constraint] = await sql`
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'novels'::regclass AND conname = 'novels_site_id_unique'
    `;
    if (constraint) {
      await sql`ALTER TABLE novels DROP CONSTRAINT IF EXISTS novels_source_id_unique`;
      return true;
    }
    await repairInvalidIndex(sql, 'novels_site_id_unique_idx');
    await sql`CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS novels_site_id_unique_idx
      ON novels (source_site, source_id)`;
    await sql`ALTER TABLE novels ADD CONSTRAINT novels_site_id_unique
      UNIQUE USING INDEX novels_site_id_unique_idx`;
    await sql`ALTER TABLE novels DROP CONSTRAINT IF EXISTS novels_source_id_unique`;
    return true;
  }
  if (tag === '0026_translations_ko_partial_idx') {
    await repairInvalidIndex(sql, 'translations_episode_created_ko_idx');
  }
  return false;
}

async function repairInvalidIndex(sql, name) {
  const [index] = await sql`
    SELECT i.indisvalid FROM pg_index i
    WHERE i.indexrelid = to_regclass(${name})
  `;
  if (index && !index.indisvalid) {
    await sql`DROP INDEX CONCURRENTLY ${sql(name)}`;
  }
}
