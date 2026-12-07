import { bilingualSource, bilingualTranslation } from './bilingual-fixture';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { randomUUID } from 'crypto';
import * as schema from '@/lib/db/schema';
import { getDefaultUserId } from '@/lib/auth/default-user';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://shosetu:shosetu@localhost:5432/shosetu_reader';
const seedLongEpisodeList = process.env.PW_SEED_LONG_EPISODE_LIST === '1';

async function seed() {
  const sql = postgres(DATABASE_URL, { max: 1 });
  const db = drizzle(sql, { schema });

  console.log('🌱 Cleaning existing test data...');
  await sql`DELETE FROM reading_progress WHERE user_id IN (SELECT id FROM users WHERE email = 'test@example.com')`;
  await sql`DELETE FROM subscriptions WHERE novel_id IN (SELECT id FROM novels WHERE source_id = 'n1234ab')`;
  await sql`DELETE FROM translations WHERE episode_id IN (SELECT id FROM episodes WHERE novel_id IN (SELECT id FROM novels WHERE source_id = 'n1234ab'))`;
  await sql`DELETE FROM episodes WHERE novel_id IN (SELECT id FROM novels WHERE source_id = 'n1234ab')`;
  await sql`DELETE FROM novels WHERE source_id = 'n1234ab'`;
  await sql`DELETE FROM users WHERE email = 'test@example.com'`;
  console.log('✓ Cleaned existing data');

  console.log('🌱 Seeding test data...');

  const userId = randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    email: 'test@example.com',
    displayName: 'Test User',
    preferredUiLocale: 'en',
    preferredReaderLanguage: 'ko',
    theme: 'dark',
  });
  console.log(`✓ Created user: ${userId}`);

  await db
    .insert(schema.users)
    .values({
      id: getDefaultUserId(),
      email: 'anonymous@shosetu-reader.local',
      displayName: 'Reader',
    })
    .onConflictDoNothing();
  await db
    .insert(schema.translationSettings)
    .values({
      userId: getDefaultUserId(),
      modelName: process.env.OPENROUTER_DEFAULT_MODEL || 'muse-spark-1.3-contributor',
    })
    .onConflictDoNothing();

  const novelId = randomUUID();
  const totalEpisodes = seedLongEpisodeList ? 317 : 5;
  await db.insert(schema.novels).values({
    id: novelId,
    sourceSite: 'syosetu',
    sourceId: 'n1234ab',
    sourceUrl: 'https://ncode.syosetu.com/n1234ab/',
    titleJa: 'テスト小説',
    titleKo: '테스트 소설',
    authorName: 'テスト作者',
    summaryJa: 'これはテスト小説です。',
    summaryKo: '이것은 테스트 소설입니다.',
    totalEpisodes,
  });
  console.log(`✓ Created novel: ${novelId}`);

  const episodes = [];
  for (let i = 1; i <= totalEpisodes; i++) {
    const episodeId = randomUUID();
    const numericTitle = String(i === 87 ? 88 : i);
    const sourceText = seedLongEpisodeList
      ? longListSource(i)
      : i === 1
        ? Array.from({ length: 60 }, (_, line) =>
            `${line + 1} これはテスト小説。翻訳と漢字、ひらがな・カタカナ。Office affinity 123。`.repeat(
              2
            )
          ).join('\n')
        : i === 2
          ? bilingualSource
          : i === 3
            ? '祭りの日が来た。\n\n市場へ出かけた。\n友人を待っていた。'
            : `これは第${i}章のテストコンテンツです。`.repeat(10);
    episodes.push(episodeId);
    await db.insert(schema.episodes).values({
      id: episodeId,
      novelId,
      sourceEpisodeId: `ep${i}`,
      episodeNumber: i,
      titleJa: seedLongEpisodeList ? (i === 1 ? '１' : numericTitle) : `第${i}章 テスト`,
      sourceUrl: `https://ncode.syosetu.com/n1234ab/${i}/`,
      rawTextJa: sourceText,
      normalizedTextJa: sourceText,
      fetchStatus: 'fetched',
      rawHtmlChecksum: `checksum-${i}`,
      publishedAt: new Date(2024, 0, i),
    });
  }
  console.log(`✓ Created ${episodes.length} episodes`);

  await db.insert(schema.novelGlossaryEntries).values({
    novelId,
    termJa: 'テスト',
    termKo: '테스트',
    category: 'term',
    status: 'confirmed',
    importance: 3,
  });

  const translationCount = seedLongEpisodeList ? totalEpisodes : 3;
  for (let i = 0; i < translationCount; i++) {
    await db.insert(schema.translations).values({
      id: randomUUID(),
      episodeId: episodes[i],
      targetLanguage: 'ko',
      provider: 'openrouter',
      modelName: 'test-model',
      promptVersion: 'v3',
      sourceChecksum: `checksum-${i + 1}`,
      translatedText: seedLongEpisodeList
        ? longListTranslation(i + 1)
        : i === 0
          ? Array.from({ length: 60 }, (_, line) =>
              `${line + 1} 한글 겹받침과 글꼴 테스트. 日本語の漢字、かな。Office affinity 123. `.repeat(
                2
              )
            ).join('\n')
          : i === 1
            ? bilingualTranslation
            : `이것은 제${i + 1}장의 테스트 번역 콘텐츠입니다.`.repeat(10),
      status: 'available',
      completedAt: new Date(),
    });
  }
  console.log(`✓ Created translations for ${translationCount} episodes`);

  await db.insert(schema.readingProgress).values({
    id: randomUUID(),
    userId,
    novelId,
    currentEpisodeId: episodes[1],
    progressPercent: 40,
  });
  console.log('✓ Created reading progress');

  await db.insert(schema.subscriptions).values({
    id: randomUUID(),
    novelId,
  });
  console.log('✓ Created subscription');

  await sql.end();
  console.log('✅ Seed complete!');
}

function longListSource(episodeNumber: number) {
  if (episodeNumber === 250) return '長いエピソードの段落です。\n\n'.repeat(96).trim();
  return episodeNumber === 6
    ? '一つ目の段落。\n\n二つ目の段落。\n三つ目の段落。'
    : `テスト用の第${episodeNumber}章です。`;
}

function longListTranslation(episodeNumber: number) {
  if (episodeNumber === 250) return '긴 에피소드의 문단입니다.\n\n'.repeat(96).trim();
  return `테스트용 제${episodeNumber}화입니다.`;
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
