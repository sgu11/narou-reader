import { NextRequest, NextResponse } from 'next/server';
import { desc, isNotNull, sql } from 'drizzle-orm';
import { ensureDefaultUser } from '@/lib/auth/default-user';
import { getServerModelSettings } from '@/modules/translation/application/server-model-settings';
import { getDb } from '@/lib/db/client';
import { translationSettings, translations } from '@/lib/db/schema';
import {
  env,
  resolveInstanceModel,
  resolveRuntimeWorkloadProfile,
  resolveWorkloadProfile,
} from '@/lib/env';
import { logger } from '@/lib/logger';
import {
  episodePipelineFor,
  isEpisodeWorkerModel,
} from '@/modules/translation/domain/episode-pipeline';
import { DEFAULT_GLOBAL_PROMPT } from '@/modules/translation/domain/default-prompt';
import { isSupportedTranslationModel } from '@/modules/translation/infra/model-catalog';
import {
  isModelForTranslationProvider,
  resolveOpenCodeGoReasoning,
  type TranslationRuntimeProviderKind,
} from '@/modules/translation/domain/provider-routing';
import {
  buildCpaRequestContract,
  CpaModelContractError,
} from '@/modules/translation/infra/cpa-contract';
import { rateLimit } from '@/lib/rate-limit';

const WORKLOAD_KEYS = [
  'translate',
  'title',
  'summary',
  'extraction',
  'compare',
  'bootstrap',
] as const;
type WorkloadKey = (typeof WORKLOAD_KEYS)[number];

export function sanitizeWorkloadOverrides(
  raw: unknown
): Partial<Record<WorkloadKey, string>> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Partial<Record<WorkloadKey, string>> = {};
  for (const key of WORKLOAD_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === 'string' && v.trim().length > 0) {
      out[key] = v.trim();
    }
  }
  return out;
}

/** Updates reject malformed overrides that reads can ignore in legacy stored settings. */
export function parseWorkloadOverridesForUpdate(
  raw: unknown
): { ok: true; value: Partial<Record<WorkloadKey, string>> | null } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'workloadOverrides must be an object or null' };
  }

  const record = raw as Record<string, unknown>;
  const allowed = new Set<string>(WORKLOAD_KEYS);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      return { ok: false, error: `Unknown workload override key: ${key}` };
    }
    if (typeof record[key] !== 'string' || !record[key].trim()) {
      return {
        ok: false,
        error: `Workload override ${key} must be a non-empty model name string`,
      };
    }
  }

  return { ok: true, value: sanitizeWorkloadOverrides(record) ?? {} };
}

export async function GET() {
  try {
    const db = getDb();
    const settings = await getServerModelSettings();

    let favoriteModels = settings?.favoriteModels ?? [];
    if (favoriteModels.length === 0) {
      const recentRows = await db
        .select({
          modelName: translations.modelName,
          completedAt: sql<Date>`max(${translations.completedAt})`,
        })
        .from(translations)
        .where(isNotNull(translations.completedAt))
        .groupBy(translations.modelName)
        .orderBy(desc(sql`max(${translations.completedAt})`))
        .limit(3);
      const seeded = recentRows
        .map((r) => r.modelName)
        .filter(
          (m): m is string =>
            typeof m === 'string' &&
            m.length > 0 &&
            isModelForTranslationProvider(m, env.TRANSLATION_PROVIDER)
        );
      if (seeded.length > 0) {
        favoriteModels = seeded;
        try {
          const settingsOwner = await ensureDefaultUser();
          await db
            .insert(translationSettings)
            .values({
              userId: settingsOwner,
              modelName: resolveInstanceModel(),
              favoriteModels: seeded,
            })
            .onConflictDoUpdate({
              target: translationSettings.userId,
              set: { favoriteModels: seeded, updatedAt: new Date() },
              setWhere: sql`cardinality(${translationSettings.favoriteModels}) = 0`,
            });
        } catch (err) {
          logger.warn('Auto-seed favorite models failed (non-fatal)', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const storedWorkloadOverrides = sanitizeWorkloadOverrides(settings?.workloadOverrides) ?? {};
    const providerPreference = env.TRANSLATION_PROVIDER;
    const modelName = resolveInstanceModel(settings?.modelName);

    return NextResponse.json({
      provider: providerPreference,
      modelName,
      globalPrompt: settings.globalPrompt,
      defaultGlobalPrompt: DEFAULT_GLOBAL_PROMPT,
      favoriteModels,
      workloadOverrides: storedWorkloadOverrides,
      workloadDefaults: Object.fromEntries(
        WORKLOAD_KEYS.map((key) => [key, storedWorkloadOverrides[key] ?? modelName])
      ),
      workloadProfiles: Object.fromEntries(
        WORKLOAD_KEYS.map((key) => {
          const workloadModel = storedWorkloadOverrides[key] ?? modelName;
          const profile = resolveRuntimeWorkloadProfile(key, workloadModel, providerPreference);
          if (providerPreference === 'opencode-go') {
            const museEpisode =
              key === 'translate' &&
              episodePipelineFor(providerPreference, workloadModel) === 'opencode-go-muse-v2';
            const reasoning = resolveOpenCodeGoReasoning(
              workloadModel,
              museEpisode && profile.reasoning === 'off' ? 'medium' : profile.reasoning
            );
            return [
              key,
              {
                ...profile,
                reasoning,
                providerEffectiveReasoning: reasoning,
                maxTokens: museEpisode ? Math.max(profile.maxTokens, 32_768) : profile.maxTokens,
              },
            ];
          }
          return [key, profile];
        })
      ),
    });
  } catch (err) {
    logger.error('Failed to fetch translation settings', {
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Failed to fetch translation settings' }, { status: 500 });
  }
}

const MAX_MODEL_NAME_LENGTH = 200;
const MAX_GLOBAL_PROMPT_LENGTH = 5000;
const MAX_FAVORITES = 20;

export async function PUT(req: NextRequest) {
  const limited = await rateLimit(req, { limit: 10, windowSeconds: 60 }, 'translation-settings');
  if (limited) return limited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Request body must be an object' }, { status: 400 });
    }

    const record = body as Record<string, unknown>;
    const { modelName, globalPrompt, favoriteModels, workloadOverrides } = record;

    const providerField = Object.prototype.hasOwnProperty.call(record, 'provider')
      ? record.provider
      : Object.prototype.hasOwnProperty.call(record, 'providerPreference')
        ? record.providerPreference
        : undefined;
    const hasProviderField =
      providerField !== undefined ||
      Object.prototype.hasOwnProperty.call(record, 'provider') ||
      Object.prototype.hasOwnProperty.call(record, 'providerPreference');
    const effectiveProvider = env.TRANSLATION_PROVIDER;
    if (hasProviderField && providerField !== effectiveProvider) {
      return NextResponse.json(
        { error: `Only ${effectiveProvider} is available on this instance` },
        { status: 400 }
      );
    }
    const db = getDb();
    const storedSettings = await getServerModelSettings();

    if (typeof modelName === 'string' && modelName.length > MAX_MODEL_NAME_LENGTH) {
      return NextResponse.json(
        { error: `Model name too long (max ${MAX_MODEL_NAME_LENGTH} characters)` },
        { status: 400 }
      );
    }
    if (globalPrompt !== undefined && typeof globalPrompt !== 'string') {
      return NextResponse.json({ error: 'Global prompt must be a string' }, { status: 400 });
    }
    if (typeof globalPrompt === 'string' && globalPrompt.length > MAX_GLOBAL_PROMPT_LENGTH) {
      return NextResponse.json(
        { error: `Global prompt too long (max ${MAX_GLOBAL_PROMPT_LENGTH} characters)` },
        { status: 400 }
      );
    }

    const normalizedModelName =
      typeof modelName === 'string' && modelName.trim().length > 0 ? modelName.trim() : undefined;
    const effectiveModel = normalizedModelName ?? resolveInstanceModel(storedSettings?.modelName);
    const routingTouched = hasProviderField || normalizedModelName !== undefined;

    let effectiveWorkloadOverrides =
      sanitizeWorkloadOverrides(storedSettings?.workloadOverrides) ?? {};

    const update: {
      provider?: TranslationRuntimeProviderKind;
      modelName?: string;
      favoriteModels?: string[];
      workloadOverrides?: Partial<Record<WorkloadKey, string>> | null;
      globalPrompt?: string;
    } = {};
    if (typeof globalPrompt === 'string') update.globalPrompt = globalPrompt;
    if (Array.isArray(favoriteModels)) {
      const cleaned = Array.from(
        new Set(
          favoriteModels
            .filter((m): m is string => typeof m === 'string')
            .map((m) => m.trim())
            .filter(
              (m) =>
                m.length > 0 &&
                m.length <= MAX_MODEL_NAME_LENGTH &&
                isModelForTranslationProvider(m, effectiveProvider)
            )
        )
      ).slice(0, MAX_FAVORITES);
      update.favoriteModels = cleaned;
    }
    if (workloadOverrides !== undefined) {
      const parsedOverrides = parseWorkloadOverridesForUpdate(workloadOverrides);
      if (!parsedOverrides.ok) {
        return NextResponse.json({ error: parsedOverrides.error }, { status: 400 });
      }
      const sanitized = parsedOverrides.value;
      if (sanitized) {
        effectiveWorkloadOverrides = sanitized;
      } else {
        effectiveWorkloadOverrides = {};
      }
    }

    if (routingTouched || workloadOverrides !== undefined) {
      if (
        !isEpisodeWorkerModel(
          effectiveWorkloadOverrides.translate ?? effectiveModel,
          effectiveProvider
        )
      ) {
        return NextResponse.json(
          { error: 'Choose a supported episode worker model' },
          { status: 400 }
        );
      }
      if (effectiveModel.length > MAX_MODEL_NAME_LENGTH) {
        return NextResponse.json(
          { error: `Model name too long (max ${MAX_MODEL_NAME_LENGTH} characters)` },
          { status: 400 }
        );
      }
      if (!(await isSupportedTranslationModel(effectiveModel, effectiveProvider))) {
        return NextResponse.json(
          {
            error: `Unknown translation model for provider ${effectiveProvider}: ${effectiveModel}`,
          },
          { status: 400 }
        );
      }
      for (const value of Object.values(effectiveWorkloadOverrides)) {
        if (value && value.length > MAX_MODEL_NAME_LENGTH) {
          return NextResponse.json(
            { error: `Workload model name too long (max ${MAX_MODEL_NAME_LENGTH})` },
            { status: 400 }
          );
        }
        if (value && !(await isSupportedTranslationModel(value, effectiveProvider))) {
          return NextResponse.json(
            {
              error: `Unknown translation model in workload override for provider ${effectiveProvider}: ${value}`,
            },
            { status: 400 }
          );
        }
      }

      if (effectiveProvider === 'cpa') {
        try {
          for (const key of WORKLOAD_KEYS) {
            const profile = resolveWorkloadProfile(key);
            buildCpaRequestContract({
              workload: key,
              modelName: effectiveWorkloadOverrides[key] ?? effectiveModel,
              messages: [],
              reasoning: profile.reasoning,
              temperature: 0,
              maxTokens: profile.maxTokens,
            });
          }
        } catch (error) {
          if (error instanceof CpaModelContractError) {
            return NextResponse.json({ error: error.message }, { status: 400 });
          }
          throw error;
        }
      }
    }

    if (routingTouched || workloadOverrides !== undefined) {
      update.provider = effectiveProvider;
      update.modelName = effectiveModel;
      update.workloadOverrides = Object.keys(effectiveWorkloadOverrides).length
        ? effectiveWorkloadOverrides
        : null;
    }

    if (Object.keys(update).length > 0) {
      const settingsOwner = await ensureDefaultUser();
      await db
        .insert(translationSettings)
        .values({
          userId: settingsOwner,
          provider: effectiveProvider,
          modelName: resolveInstanceModel(),
          ...update,
        })
        .onConflictDoUpdate({
          target: translationSettings.userId,
          set: { ...update, updatedAt: new Date() },
        });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    logger.error('Failed to update translation settings', {
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Failed to update translation settings' }, { status: 500 });
  }
}
