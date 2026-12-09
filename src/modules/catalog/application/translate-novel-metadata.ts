import { and, eq, isNull } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels, titleTranslationCache } from '@/lib/db/schema';
import { checkTitleDrafts, hasTitleResidue, TITLE_SCRIPT_POLICY } from '@/lib/title-residue';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { callChatCompletion } from '@/modules/translation/infra/chat-completion';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';
import { resolveServerWorkloadRuntime } from '@/modules/translation/application/resolve-server-workload-runtime';
import { lookupCachedSynopses, synopsisCacheKey } from './novel-synopsis-cache';

const foregroundTranslations = new Map<string, Promise<void>>();
const MAX_CONCURRENT = 3;
let inFlight = 0;
const waiters: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (inFlight < MAX_CONCURRENT) {
    inFlight += 1;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  inFlight += 1;
}

function release(): void {
  inFlight -= 1;
  const next = waiters.shift();
  if (next) next();
}

export async function translateNovelMetadata(
  novelId: string,
  guard?: JobExecutionGuard
): Promise<void> {
  if (guard) return translateWithSlot(novelId, guard);
  const inFlight = foregroundTranslations.get(novelId);
  if (inFlight) return inFlight;
  const translation = translateWithSlot(novelId);
  foregroundTranslations.set(novelId, translation);
  try {
    await translation;
  } finally {
    foregroundTranslations.delete(novelId);
  }
}

async function translateWithSlot(novelId: string, guard?: JobExecutionGuard) {
  await acquire();
  try {
    await guard?.assertLease();
    await translateNovelMetadataInner(novelId, guard);
  } finally {
    release();
  }
}

async function translateNovelMetadataInner(
  novelId: string,
  guard?: JobExecutionGuard
): Promise<void> {
  const db = getDb();

  const [novel] = await db
    .select({
      titleJa: novels.titleJa,
      summaryJa: novels.summaryJa,
      titleKo: novels.titleKo,
      summaryKo: novels.summaryKo,
    })
    .from(novels)
    .where(eq(novels.id, novelId))
    .limit(1);

  if (!novel) return;

  const needsTitle = !novel.titleKo || hasTitleResidue(novel.titleJa, novel.titleKo);
  let sourceSummary = novel.summaryJa?.trim() && !novel.summaryKo?.trim() ? novel.summaryJa : null;
  if (!needsTitle && !sourceSummary) return;

  const save = async (titleKo?: string, summaryKo?: string) => {
    await db.transaction(async (tx) => {
      await guard?.assertLease(tx);
      if (titleKo) {
        const [saved] = await tx
          .update(novels)
          .set({ titleKo, updatedAt: new Date() })
          .where(
            and(
              eq(novels.id, novelId),
              eq(novels.titleJa, novel.titleJa),
              novel.titleKo === null ? isNull(novels.titleKo) : eq(novels.titleKo, novel.titleKo)
            )
          )
          .returning({ id: novels.id });
        if (saved) {
          const [cached] = await tx
            .select()
            .from(titleTranslationCache)
            .where(eq(titleTranslationCache.titleJa, novel.titleJa));
          if (!cached) {
            await tx
              .insert(titleTranslationCache)
              .values({ titleJa: novel.titleJa, titleKo })
              .onConflictDoNothing();
          } else if (hasTitleResidue(novel.titleJa, cached.titleKo)) {
            await tx
              .update(titleTranslationCache)
              .set({ titleKo })
              .where(
                and(
                  eq(titleTranslationCache.titleJa, novel.titleJa),
                  eq(titleTranslationCache.titleKo, cached.titleKo)
                )
              );
          }
        }
      }
      if (sourceSummary && summaryKo) {
        const [saved] = await tx
          .update(novels)
          .set({ summaryKo, updatedAt: new Date() })
          .where(
            and(
              eq(novels.id, novelId),
              eq(novels.summaryJa, sourceSummary),
              novel.summaryKo === null
                ? isNull(novels.summaryKo)
                : eq(novels.summaryKo, novel.summaryKo)
            )
          )
          .returning({ id: novels.id });
        if (saved && sourceSummary.length <= 1000)
          await tx
            .insert(titleTranslationCache)
            .values({ titleJa: synopsisCacheKey(sourceSummary), titleKo: summaryKo })
            .onConflictDoNothing();
      }
    });
  };
  if (sourceSummary) {
    const cached = (await lookupCachedSynopses([sourceSummary])).get(sourceSummary);
    if (cached) {
      await save(undefined, cached);
      sourceSummary = null;
    }
  }
  if (
    (!needsTitle && !sourceSummary) ||
    (!env.DEEPSEEK_API_KEY && !env.OPENROUTER_API_KEY && !env.CPA_KEY && !env.OPENCODE_API_KEY)
  )
    return;

  const prompt = buildPrompt(novel.titleJa, sourceSummary);
  const runtime = await resolveServerWorkloadRuntime({ workload: 'title' });
  if (novel.titleKo && !sourceSummary) {
    const checked = await checkTitleDrafts(
      [{ source: novel.titleJa, draft: novel.titleKo }],
      runtime,
      guard
    );
    const corrected = checked.get(novel.titleJa);
    if (corrected) await save(corrected);
    return;
  }
  const modelName = runtime.modelName;
  let completion: Awaited<ReturnType<typeof callChatCompletion>>;
  try {
    await guard?.assertLease();
    completion = await callChatCompletion({
      operation: 'catalog.metadata-translation',
      workload: 'title',
      providerKind: runtime.providerKind,
      modelName,
      messages: [
        {
          role: 'system',
          content:
            'You are a translator. Translate Japanese novel metadata to Korean. ' +
            'Respond ONLY with a JSON object: {"titleKo": "...", "summaryKo": "..."}. ' +
            'Use an established Korean form or consistent natural Hangul transliteration for names; transliterate katakana skill/item names and translate kanji terms semantically. ' +
            TITLE_SCRIPT_POLICY +
            ' Translate naturally.',
        },
        { role: 'user', content: prompt },
      ],
      temperature: 0.2,
      reasoning: runtime.profile.reasoning,
      maxTokens: 2048,
      responseFormat: { type: 'json_object' },
      timeoutMs: 60_000,
    });
  } catch (err) {
    if (err instanceof JobLeaseLostError) throw err;
    logger.warn('Failed to translate novel metadata', {
      novelId,
      err: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const content = completion.content;
  if (!content) return;

  try {
    const jsonStr = content
      .replace(/```json?\n?/g, '')
      .replace(/```/g, '')
      .trim();
    const parsed = JSON.parse(jsonStr);

    const summary = typeof parsed?.summaryKo === 'string' ? parsed.summaryKo.trim() : undefined;
    if (summary && sourceSummary) await save(undefined, summary);
    if (needsTitle && typeof parsed?.titleKo === 'string' && parsed.titleKo.trim()) {
      const checked = await checkTitleDrafts(
        [{ source: novel.titleJa, draft: parsed.titleKo }],
        runtime,
        guard
      );
      const title = checked.get(novel.titleJa);
      if (title) await save(title);
    }
  } catch (error) {
    if (error instanceof JobLeaseLostError) throw error;
    logger.warn('Failed to parse translated novel metadata response', {
      novelId,
    });
  }
}

function buildPrompt(titleJa: string, summaryJa: string | null): string {
  let prompt = `Title: ${titleJa}`;
  if (summaryJa) {
    const summary = summaryJa.length > 1000 ? summaryJa.slice(0, 1000) + '...' : summaryJa;
    prompt += `\n\nSummary:\n${summary}`;
  }
  return prompt;
}
