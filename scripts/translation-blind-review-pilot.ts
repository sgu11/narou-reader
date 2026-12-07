import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, novelGlossaries, novelGlossaryEntries } from '@/lib/db/schema';
import { env, resolveWorkloadProfile } from '@/lib/env';
import {
  createTranslationProvider,
  resolveProviderKind,
} from '@/modules/translation/infra/translation-provider-factory';
import { translateWithTruncationRecovery } from '@/modules/translation/application/translation-provider-execution';
import { callChatCompletion } from '@/modules/translation/infra/chat-completion';
import { renderGlossaryPrompt } from '@/modules/translation/application/render-glossary-prompt';
import { DEFAULT_GLOBAL_PROMPT } from '@/modules/translation/domain/default-prompt';
import type { TranslationProvider } from '@/modules/translation/domain/provider';

const FLASH_MODEL = 'deepseek/deepseek-v4-flash';
const PRO_MODEL = 'deepseek/deepseek-v4-pro';

const REVIEWER_SYSTEM_PROMPT = [
  '당신은 일본어→한국어 웹소설 번역 평가자다. 원문과 번역 A, B가 제시된다. 어떤 모델이 만들었는지는 알 수 없고 표시 순서는 무작위다.',
  '번역 전체를 빠르게 한 번 훑고 전체 인상만으로 판단하라. 문장 단위 대조, 장문 분석, 재검토는 금지다.',
  '각 번역에 accuracy(원문 충실도), fluency(자연스러움), tone(어조·시점), terminology(용어 표기), literary(문학적 질) 각 1~5 정수를 매기고 더 나은 쪽을 고르면 된다.',
  '문단 구조는 이미 검증되었으므로 평가에서 제외한다.',
  '분석 없이 바로 JSON 객체 하나만 출력하라:',
  '{"better": "A" 또는 "B" 또는 "tie", "scores": {"A": {"accuracy": 1, "fluency": 1, "tone": 1, "terminology": 1, "literary": 1}, "B": {...}}, "justification": "한 문장"}',
].join('\n');

interface DimensionScores {
  accuracy: number;
  fluency: number;
  tone: number;
  terminology: number;
  literary: number;
}

interface TranslationRecord {
  model: string;
  text: string;
  finishReason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

interface ReviewRecord {
  model: string;
  reasoning: string;
  order: ['flash' | 'pro', 'flash' | 'pro'];
  better: 'A' | 'B' | 'tie' | 'error' | null;
  preferred: 'flash' | 'pro' | 'tie' | 'error' | null;
  finishReason: string | null;
  scores: { A: DimensionScores; B: DimensionScores } | null;
  justification: string | null;
  rawContent: string | null;
  error: string | null;
}

interface PilotEpisodeResult {
  episodeNumber: number;
  titleJa: string | null;
  sourceChars: number;
  complete: boolean;
  translations: { flash: TranslationRecord | null; pro: TranslationRecord | null };
  reviews: {
    'flash-reviewer': ReviewRecord | null;
    'pro-reviewer': ReviewRecord | null;
  };
}

interface PilotArtifact {
  novelId: string;
  range: { start: number; end: number };
  generatedAt: string;
  reviewers: Array<{ name: string; model: string; reasoning: string; maxTokens: number }>;
  translators: Array<{ name: string; model: string }>;
  episodes: PilotEpisodeResult[];
}

const DIMENSIONS = ['accuracy', 'fluency', 'tone', 'terminology', 'literary'] as const;

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = value ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function mulberry32(seed: number): () => number {
  return function step() {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], rand: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function extractJsonObject(content: string): Record<string, unknown> | null {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : content;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function parseDimensionSet(value: unknown): DimensionScores | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const result: Partial<DimensionScores> = {};
  for (const dim of DIMENSIONS) {
    const v = record[dim];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 1 || v > 5) return null;
    result[dim] = Math.round(v);
  }
  return result as DimensionScores;
}

function parseScores(value: unknown): { A: DimensionScores; B: DimensionScores } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const a = parseDimensionSet(record.A);
  const b = parseDimensionSet(record.B);
  if (!a || !b) return null;
  return { A: a, B: b };
}

function parseReview(content: string): {
  better: 'A' | 'B' | 'tie' | 'error';
  scores: { A: DimensionScores; B: DimensionScores } | null;
  justification: string | null;
} {
  const parsed = extractJsonObject(content);
  if (!parsed) return { better: 'error', scores: null, justification: null };
  const rawBetter = parsed.better;
  const better =
    rawBetter === 'A' || rawBetter === 'B' || rawBetter === 'tie' ? rawBetter : 'error';
  const scores = parseScores(parsed.scores);
  const justification =
    typeof parsed.justification === 'string' ? parsed.justification.slice(0, 500) : null;
  return { better, scores, justification };
}

function mapPreferred(
  better: 'A' | 'B' | 'tie' | 'error',
  order: ['flash' | 'pro', 'flash' | 'pro']
): 'flash' | 'pro' | 'tie' | 'error' {
  if (better === 'tie') return 'tie';
  if (better === 'error') return 'error';
  return better === 'A' ? order[0] : order[1];
}

async function saveArtifact(
  outPath: string,
  artifact: PilotArtifact,
  entry: PilotEpisodeResult
): Promise<void> {
  await mkdir(dirname(outPath), { recursive: true });
  const index = artifact.episodes.findIndex((e) => e.episodeNumber === entry.episodeNumber);
  if (index >= 0) artifact.episodes[index] = entry;
  else artifact.episodes.push(entry);
  artifact.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
  await writeFile(outPath, JSON.stringify(artifact, null, 2), 'utf8');
}

function printSummary(artifact: PilotArtifact): void {
  const episodesDone = artifact.episodes.filter((e) => e.complete);
  const reviewerNames = ['flash-reviewer', 'pro-reviewer'] as const;
  const lines: string[] = [];
  lines.push('');
  lines.push('==== BLIND REVIEW PILOT SUMMARY ====');
  lines.push(
    'episodes: ' +
      episodesDone.length +
      ' (range ' +
      artifact.range.start +
      '-' +
      artifact.range.end +
      ')'
  );

  for (const translator of ['flash', 'pro'] as const) {
    let inTokens = 0;
    let outTokens = 0;
    for (const ep of episodesDone) {
      const record = ep.translations[translator];
      if (record) {
        inTokens += record.inputTokens ?? 0;
        outTokens += record.outputTokens ?? 0;
      }
    }
    lines.push('translator ' + translator + ': in=' + inTokens + ' out=' + outTokens + ' tokens');
  }
  lines.push('');

  for (const name of reviewerNames) {
    const counts = { flash: 0, pro: 0, tie: 0, error: 0 };
    let aPicked = 0;
    let bPicked = 0;
    const dimensionSums: Record<
      'flash' | 'pro',
      Partial<Record<(typeof DIMENSIONS)[number], { sum: number; n: number }>>
    > = { flash: {}, pro: {} };
    for (const ep of episodesDone) {
      const review = ep.reviews[name];
      if (!review) continue;
      if (review.preferred === 'flash') counts.flash += 1;
      else if (review.preferred === 'pro') counts.pro += 1;
      else if (review.preferred === 'tie') counts.tie += 1;
      else counts.error += 1;
      if (review.better === 'A') aPicked += 1;
      else if (review.better === 'B') bPicked += 1;
      if (review.scores) {
        for (const model of ['flash', 'pro'] as const) {
          const which = review.order[0] === model ? 'A' : 'B';
          const scores = review.scores[which];
          for (const dim of DIMENSIONS) {
            const bucket = dimensionSums[model][dim] ?? { sum: 0, n: 0 };
            bucket.sum += scores[dim];
            bucket.n += 1;
            dimensionSums[model][dim] = bucket;
          }
        }
      }
    }
    const reviewerMeta = artifact.reviewers.find((r) => r.name === name);
    lines.push(
      '-- reviewer: ' +
        name +
        ' (' +
        (reviewerMeta?.model ?? '?') +
        ', reasoning=' +
        (reviewerMeta?.reasoning ?? '?') +
        ') --'
    );
    lines.push(
      '  prefers: flash=' +
        counts.flash +
        ' pro=' +
        counts.pro +
        ' tie=' +
        counts.tie +
        ' error=' +
        counts.error
    );
    lines.push('  position pick: A=' + aPicked + ' B=' + bPicked);
    for (const model of ['flash', 'pro'] as const) {
      const dims: string[] = [];
      for (const dim of DIMENSIONS) {
        const bucket = dimensionSums[model][dim];
        dims.push(dim + '=' + (bucket ? (bucket.sum / bucket.n).toFixed(2) : 'n/a'));
      }
      lines.push('  ' + model + ' mean: ' + dims.join(' '));
    }
    lines.push('');
  }

  let agreed = 0;
  let agreedTie = 0;
  let disagreed = 0;
  let mixed = 0;
  for (const ep of episodesDone) {
    const f = ep.reviews['flash-reviewer'];
    const p = ep.reviews['pro-reviewer'];
    if (!f || !p || f.preferred === 'error' || p.preferred === 'error') {
      mixed += 1;
      continue;
    }
    if (f.preferred === 'tie' && p.preferred === 'tie') agreedTie += 1;
    else if (f.preferred === p.preferred) agreed += 1;
    else if (f.preferred === 'tie' || p.preferred === 'tie') mixed += 1;
    else disagreed += 1;
  }
  lines.push('-- agreement (flash-reviewer vs pro-reviewer) --');
  lines.push('  both same winner: ' + agreed + ' / ' + episodesDone.length);
  lines.push('  both tie: ' + agreedTie);
  lines.push('  disagreement: ' + disagreed);
  lines.push('  tie/mixed: ' + mixed);
  lines.push('');
  console.log(lines.join('\n'));
}

async function main() {
  const novelId = argValue('--novel-id');
  if (!novelId) {
    console.error(
      'Usage: node --import tsx scripts/translation-blind-review-pilot.ts --novel-id <uuid> [--start 1] [--end 30] [--out docs/pilot/blind-review.json] [--delay-ms 1200]'
    );
    process.exit(1);
  }
  const start = parsePositiveInt(argValue('--start'), 1);
  const end = parsePositiveInt(argValue('--end'), 30);
  const outPath = argValue('--out') ?? 'docs/pilot/blind-review.json';
  const delayMs = parsePositiveInt(argValue('--delay-ms'), 1200);
  const resetReviews = process.argv.includes('--reset-reviews');

  const db = getDb();

  const rows = await db
    .select({
      id: episodes.id,
      episodeNumber: episodes.episodeNumber,
      titleJa: episodes.titleJa,
      sourceText: episodes.normalizedTextJa,
    })
    .from(episodes)
    .where(
      and(
        eq(episodes.novelId, novelId),
        gte(episodes.episodeNumber, start),
        lte(episodes.episodeNumber, end)
      )
    )
    .orderBy(asc(episodes.episodeNumber));
  if (rows.length === 0) {
    console.error('No episodes found in range ' + start + '-' + end);
    process.exit(1);
  }

  const [glossaryRow] = await db
    .select({ glossary: novelGlossaries.glossary })
    .from(novelGlossaries)
    .where(eq(novelGlossaries.novelId, novelId))
    .limit(1);
  const styleGuide = glossaryRow?.glossary ?? '';
  const confirmedEntries = await db
    .select({
      termJa: novelGlossaryEntries.termJa,
      termKo: novelGlossaryEntries.termKo,
      reading: novelGlossaryEntries.reading,
      category: novelGlossaryEntries.category,
      notes: novelGlossaryEntries.notes,
      importance: novelGlossaryEntries.importance,
    })
    .from(novelGlossaryEntries)
    .where(
      and(eq(novelGlossaryEntries.novelId, novelId), eq(novelGlossaryEntries.status, 'confirmed'))
    );
  const glossaryPrompt = renderGlossaryPrompt(confirmedEntries, styleGuide);

  const translators = [
    { name: 'flash', model: FLASH_MODEL },
    { name: 'pro', model: PRO_MODEL },
  ] as const;
  const reviewers = [
    { name: 'flash-reviewer', model: FLASH_MODEL, reasoning: 'xhigh', maxTokens: 16000 },
    { name: 'pro-reviewer', model: PRO_MODEL, reasoning: 'high', maxTokens: 16000 },
  ] as const;

  const providers = new Map<string, TranslationProvider>();
  for (const translator of translators) {
    const providerKind = resolveProviderKind({
      modelName: translator.model,
      deepSeekApiKey: env.DEEPSEEK_API_KEY,
      openRouterApiKey: env.OPENROUTER_API_KEY,
      cpaApiKey: env.CPA_KEY,
      openCodeGoApiKey: env.OPENCODE_API_KEY,
      providerPreference: 'auto',
    });
    const profile = resolveWorkloadProfile('translate');
    providers.set(
      translator.name,
      createTranslationProvider(translator.model, DEFAULT_GLOBAL_PROMPT, glossaryPrompt, {
        providerKind,
        runtimeProfile: {
          reasoning: profile.reasoning,
          maxTokens: profile.maxTokens,
          openRouterProviderHint: null,
        },
      })
    );
  }

  let artifact: PilotArtifact;
  try {
    artifact = JSON.parse(await readFile(outPath, 'utf8')) as PilotArtifact;
    artifact.reviewers = reviewers.map((r) => ({
      name: r.name,
      model: r.model,
      reasoning: r.reasoning,
      maxTokens: r.maxTokens,
    }));
    artifact.translators = translators.map((t) => ({ name: t.name, model: t.model }));
    console.log('resuming from ' + outPath + ' (' + artifact.episodes.length + ' entries)');
  } catch {
    artifact = {
      novelId,
      range: { start, end },
      generatedAt: new Date().toISOString(),
      reviewers: reviewers.map((r) => ({
        name: r.name,
        model: r.model,
        reasoning: r.reasoning,
        maxTokens: r.maxTokens,
      })),
      translators: translators.map((t) => ({ name: t.name, model: t.model })),
      episodes: [],
    };
  }
  if (resetReviews) {
    console.log('--reset-reviews: clearing all review records');
    for (const entry of artifact.episodes) {
      entry.reviews = { 'flash-reviewer': null, 'pro-reviewer': null };
      entry.complete = false;
    }
  }
  const byEpisode = new Map(artifact.episodes.map((e) => [e.episodeNumber, e]));

  for (const row of rows) {
    const existing = byEpisode.get(row.episodeNumber);
    const reviewsSettled =
      existing &&
      existing.reviews['flash-reviewer']?.preferred != null &&
      existing.reviews['flash-reviewer']?.preferred !== 'error' &&
      existing.reviews['pro-reviewer']?.preferred != null &&
      existing.reviews['pro-reviewer']?.preferred !== 'error';
    if (existing?.complete && reviewsSettled) {
      console.log('skip ep ' + row.episodeNumber + ' (complete)');
      continue;
    }
    const entry: PilotEpisodeResult = existing ?? {
      episodeNumber: row.episodeNumber,
      titleJa: row.titleJa,
      sourceChars: row.sourceText?.length ?? 0,
      complete: false,
      translations: { flash: null, pro: null },
      reviews: { 'flash-reviewer': null, 'pro-reviewer': null },
    };
    const source = row.sourceText ?? '';
    if (!source.trim()) {
      console.log('skip ep ' + row.episodeNumber + ' (no source text)');
      continue;
    }

    for (const translator of translators) {
      if (entry.translations[translator.name]) continue;
      const provider = providers.get(translator.name);
      if (!provider) throw new Error('missing provider for ' + translator.name);
      try {
        const result = await translateWithTruncationRecovery(
          provider,
          { sourceText: source, sourceLanguage: 'ja', targetLanguage: 'ko' },
          undefined
        );
        entry.translations[translator.name] = {
          model: translator.model,
          text: result.translatedText,
          finishReason: result.finishReason ?? null,
          inputTokens: result.inputTokens ?? null,
          outputTokens: result.outputTokens ?? null,
        };
        console.log(
          'ep ' +
            row.episodeNumber +
            ' ' +
            translator.name +
            ' translated (out=' +
            (result.outputTokens ?? 0) +
            ')'
        );
        await saveArtifact(outPath, artifact, entry);
        await sleep(delayMs);
      } catch (error) {
        console.log(
          'ep ' +
            row.episodeNumber +
            ' ' +
            translator.name +
            ' TRANSLATION ERROR: ' +
            (error instanceof Error ? error.message : String(error))
        );
        await saveArtifact(outPath, artifact, entry);
        await sleep(delayMs);
      }
    }

    for (const reviewer of reviewers) {
      const prior = entry.reviews[reviewer.name];
      if (prior && prior.preferred !== 'error') continue;
      const flashText = entry.translations.flash?.text;
      const proText = entry.translations.pro?.text;
      if (!flashText || !proText) {
        console.log('skip ep ' + row.episodeNumber + ' reviews (translation missing)');
        break;
      }
      const rand = mulberry32(row.episodeNumber * 31 + reviewer.name.length * 7 + 13);
      const shuffledOrder = shuffled(['flash', 'pro'] as const, rand);
      const order: ['flash' | 'pro', 'flash' | 'pro'] = [shuffledOrder[0]!, shuffledOrder[1]!];
      const aText = order[0] === 'flash' ? flashText : proText;
      const bText = order[1] === 'flash' ? flashText : proText;
      const userMessage = [
        '원문:',
        '',
        source,
        '',
        '번역 A:',
        '',
        aText,
        '',
        '번역 B:',
        '',
        bText,
      ].join('\n');

      let review: ReviewRecord | null = null;
      for (let attempt = 0; attempt < 2 && review === null; attempt += 1) {
        try {
          const completion = await callChatCompletion({
            operation: 'pilot.blind-review',
            workload: 'compare',
            modelName: reviewer.model,
            messages: [
              { role: 'system', content: REVIEWER_SYSTEM_PROMPT },
              { role: 'user', content: userMessage },
            ],
            temperature: attempt === 0 ? 0 : 0.3,
            maxTokens: reviewer.maxTokens,
            responseFormat: { type: 'json_object' },
            reasoning: reviewer.reasoning,
            timeoutMs: 300_000,
          });
          const parsed = parseReview(completion.content);
          const parseFailed = parsed.better === 'error';
          if (parseFailed) {
            console.log(
              'ep ' +
                row.episodeNumber +
                ' ' +
                reviewer.name +
                ' empty/unparseable (attempt ' +
                (attempt + 1) +
                ', finish=' +
                (completion.finishReason ?? 'n/a') +
                ')'
            );
            continue;
          }
          review = {
            model: reviewer.model,
            reasoning: reviewer.reasoning,
            order,
            better: parsed.better,
            preferred: mapPreferred(parsed.better, order),
            finishReason: completion.finishReason ?? null,
            scores: parsed.scores,
            justification: parsed.justification,
            rawContent: completion.content.slice(0, 1000),
            error: null,
          };
          console.log(
            'ep ' + row.episodeNumber + ' ' + reviewer.name + ' prefers: ' + review.preferred
          );
        } catch (error) {
          console.log(
            'ep ' +
              row.episodeNumber +
              ' ' +
              reviewer.name +
              ' provider error (attempt ' +
              (attempt + 1) +
              '): ' +
              (error instanceof Error ? error.message : String(error))
          );
          if (attempt === 1) {
            review = {
              model: reviewer.model,
              reasoning: reviewer.reasoning,
              order,
              better: null,
              preferred: 'error',
              finishReason: null,
              scores: null,
              justification: null,
              rawContent: null,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }
      }
      if (review === null) {
        review = {
          model: reviewer.model,
          reasoning: reviewer.reasoning,
          order,
          better: null,
          preferred: 'error',
          finishReason: null,
          scores: null,
          justification: null,
          rawContent: null,
          error: 'review failed after 2 attempts',
        };
      }
      entry.reviews[reviewer.name] = review;
      await saveArtifact(outPath, artifact, entry);
      await sleep(delayMs);
    }

    const flashReview = entry.reviews['flash-reviewer'];
    const proReview = entry.reviews['pro-reviewer'];
    entry.complete =
      entry.translations.flash != null &&
      entry.translations.pro != null &&
      flashReview != null &&
      flashReview.preferred !== 'error' &&
      proReview != null &&
      proReview.preferred !== 'error';
    await saveArtifact(outPath, artifact, entry);
  }

  printSummary(artifact);
  process.exit(0);
}

main().catch((error) => {
  console.error('[blind-review-pilot] failed', error);
  process.exit(1);
});
