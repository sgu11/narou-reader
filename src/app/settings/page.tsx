'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { TriangleAlert } from 'lucide-react';
import { ModelPicker, useModelCatalog, type ModelOption } from '@/components/model-picker';
import { PageHeader } from '@/components/page-header';
import { EPISODE_WORKER_MODELS } from '@/modules/translation/domain/episode-pipeline';
import { expandModelRoles, readModelRoles } from '@/modules/translation/domain/model-roles';
import { FontStackPicker } from '@/components/settings/font-stack-picker';
import { OfflineStoragePanel } from '@/components/settings/offline-storage-panel';
import { ReaderStepperTrio } from '@/components/settings/reader-stepper-trio';
import { SettingRow } from '@/components/settings/setting-row';
import {
  settingsFormSchema,
  type SettingsFormValues,
} from '@/components/settings/settings-form-schema';
import { SidebarNav, type SettingsSection } from '@/components/settings/sidebar-nav';
import { ThemePicker } from '@/components/settings/theme-picker';
import { useTranslation } from '@/lib/i18n/client';
import {
  isTranslationRuntimeProviderKind,
  type TranslationRuntimeProviderKind,
} from '@/modules/translation/domain/provider-routing';

const VALID_SECTIONS: ReadonlyArray<SettingsSection> = [
  'account',
  'reading',
  'translation',
  'data',
];

const DEFAULT_SETTINGS_FORM_VALUES: SettingsFormValues = {
  adultContentEnabled: true,
};

type ModelRole = 'worker' | 'reviewer' | 'system';

interface SavedTranslationSnapshot {
  modelName: string;
  reviewerModelName: string;
  systemModelName: string;
  globalPrompt: string;
}

export default function SettingsPage() {
  const { t } = useTranslation();
  const searchParams = useSearchParams();
  const requested = searchParams.get('section') as SettingsSection | null;
  const section: SettingsSection =
    requested && VALID_SECTIONS.includes(requested) ? requested : 'reading';

  const [modelName, setModelName] = useState('');
  const [provider, setProvider] = useState<TranslationRuntimeProviderKind>('cpa');
  const [globalPrompt, setGlobalPrompt] = useState('');
  const [defaultGlobalPrompt, setDefaultGlobalPrompt] = useState('');
  const [favoriteModels, setFavoriteModels] = useState<string[]>([]);
  const [reviewerModelName, setReviewerModelName] = useState('');
  const [systemModelName, setSystemModelName] = useState('');
  const [savedSnapshot, setSavedSnapshot] = useState<SavedTranslationSnapshot | null>(null);
  const [openRole, setOpenRole] = useState<ModelRole | null>(null);
  const [profileLoad, setProfileLoad] = useState<'loading' | 'ready' | 'error'>('loading');
  const [adultSaving, setAdultSaving] = useState(false);
  const [adultError, setAdultError] = useState(false);
  const [favoriteError, setFavoriteError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const {
    register: registerSettings,
    reset: resetSettings,
    setValue: setSettingsValue,
    control: settingsControl,
  } = useForm<SettingsFormValues>({
    resolver: zodResolver(settingsFormSchema),
    defaultValues: DEFAULT_SETTINGS_FORM_VALUES,
  });
  const adultContentEnabled = useWatch({ control: settingsControl, name: 'adultContentEnabled' });
  const adultContentField = registerSettings('adultContentEnabled');

  const loadSeqRef = useRef(0);
  const confirmedFavoritesRef = useRef<string[]>([]);
  const pendingFavoriteOpsRef = useRef<string[]>([]);
  const favoriteQueueRef = useRef<Promise<void>>(Promise.resolve());

  const applyFavoriteOps = useCallback((base: string[], ops: string[]) => {
    let next = [...base];
    for (const id of ops) {
      next = next.includes(id) ? next.filter((x) => x !== id) : [...next, id];
    }
    return next;
  }, []);

  const loadProfileSettings = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    pendingFavoriteOpsRef.current = [];
    setProfileLoad('loading');
    setSavedSnapshot(null);
    setOpenRole(null);
    setSaving(false);
    setSaved(false);
    setSaveError(null);
    setAdultSaving(false);
    setAdultError(false);
    setFavoriteError(false);

    try {
      const [translation, preferences] = await Promise.all([
        fetch('/api/translation-settings'),
        fetch('/api/settings'),
      ]);
      if (!translation.ok || !preferences.ok) throw new Error('Settings request failed');
      const [data, profile] = await Promise.all([translation.json(), preferences.json()]);
      if (loadSeqRef.current !== seq) return;

      const nextValues = settingsFormSchema.parse({
        adultContentEnabled:
          profile.adultContentEnabled ?? DEFAULT_SETTINGS_FORM_VALUES.adultContentEnabled,
      });
      const resolvedProvider = isTranslationRuntimeProviderKind(data.provider)
        ? data.provider
        : 'cpa';
      const roles = readModelRoles(data);
      const prompt = data.globalPrompt ?? '';
      const favorites = Array.isArray(data.favoriteModels) ? data.favoriteModels : [];
      setProvider(resolvedProvider);
      setModelName(roles.worker);
      setReviewerModelName(roles.reviewer);
      setSystemModelName(roles.system);
      setGlobalPrompt(prompt);
      setDefaultGlobalPrompt(data.defaultGlobalPrompt ?? '');
      setFavoriteModels(favorites);
      confirmedFavoritesRef.current = favorites;
      setSavedSnapshot({
        modelName: roles.worker,
        reviewerModelName: roles.reviewer,
        systemModelName: roles.system,
        globalPrompt: prompt,
      });
      resetSettings(nextValues);
      setProfileLoad('ready');
    } catch {
      if (loadSeqRef.current === seq) setProfileLoad('error');
    }
  }, [resetSettings]);

  useEffect(() => {
    loadProfileSettings();
    window.addEventListener('profile-changed', loadProfileSettings);
    return () => {
      loadSeqRef.current += 1;
      window.removeEventListener('profile-changed', loadProfileSettings);
    };
  }, [loadProfileSettings]);

  async function toggleAdult(next: boolean) {
    const seq = loadSeqRef.current;
    const previous = adultContentEnabled;
    setAdultSaving(true);
    setAdultError(false);
    setSettingsValue('adultContentEnabled', next);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adultContentEnabled: next }),
      });
      if (!res.ok) throw new Error('Settings update failed');
    } catch {
      if (loadSeqRef.current === seq) {
        setSettingsValue('adultContentEnabled', previous);
        setAdultError(true);
      }
    } finally {
      if (loadSeqRef.current === seq) setAdultSaving(false);
    }
  }

  const saveSettings = useCallback(async () => {
    if (!savedSnapshot) return;
    const seq = loadSeqRef.current;
    setSaving(true);
    setSaved(false);
    setSaveError(null);
    try {
      const response = await fetch('/api/translation-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(globalPrompt !== savedSnapshot.globalPrompt && { globalPrompt }),
          ...((modelName !== savedSnapshot.modelName ||
            reviewerModelName !== savedSnapshot.reviewerModelName ||
            systemModelName !== savedSnapshot.systemModelName) && {
            modelName,
            workloadOverrides: expandModelRoles({
              worker: modelName,
              reviewer: reviewerModelName,
              system: systemModelName,
            }),
          }),
        }),
      });
      if (loadSeqRef.current !== seq) return;
      if (!response.ok) {
        let detail = 'Failed to save translation settings';
        try {
          const payload = await response.json();
          if (typeof payload?.error === 'string' && payload.error.trim()) {
            detail = payload.error;
          }
        } catch {}
        throw new Error(detail);
      }
      if (loadSeqRef.current !== seq) return;
      setSavedSnapshot({
        modelName,
        reviewerModelName,
        systemModelName,
        globalPrompt,
      });
      setSaved(true);
      setTimeout(() => {
        if (loadSeqRef.current === seq) setSaved(false);
      }, 2000);
    } catch (error) {
      if (loadSeqRef.current !== seq) return;
      setSaveError(error instanceof Error ? error.message : 'Failed to save translation settings');
    } finally {
      if (loadSeqRef.current === seq) setSaving(false);
    }
  }, [globalPrompt, modelName, reviewerModelName, savedSnapshot, systemModelName]);

  const toggleFavorite = useCallback(
    (modelId: string) => {
      const seq = loadSeqRef.current;
      pendingFavoriteOpsRef.current = [...pendingFavoriteOpsRef.current, modelId];
      setFavoriteModels(
        applyFavoriteOps(confirmedFavoritesRef.current, pendingFavoriteOpsRef.current)
      );
      setFavoriteError(false);

      favoriteQueueRef.current = favoriteQueueRef.current.then(async () => {
        if (loadSeqRef.current !== seq) return;
        const op = pendingFavoriteOpsRef.current[0];
        if (!op) return;
        const target = applyFavoriteOps(confirmedFavoritesRef.current, [op]);
        try {
          const res = await fetch('/api/translation-settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ favoriteModels: target }),
          });
          if (loadSeqRef.current !== seq) return;
          if (!res.ok) throw new Error('Failed to save favorites');
          confirmedFavoritesRef.current = target;
        } catch {
          if (loadSeqRef.current !== seq) return;
          setFavoriteError(true);
        } finally {
          if (loadSeqRef.current === seq) {
            pendingFavoriteOpsRef.current.shift();
            setFavoriteModels(
              applyFavoriteOps(confirmedFavoritesRef.current, pendingFavoriteOpsRef.current)
            );
          }
        }
      });
    },
    [applyFavoriteOps]
  );

  function applyDefaultPrompt() {
    setGlobalPrompt(defaultGlobalPrompt);
  }

  function discardChanges() {
    if (!savedSnapshot) return;
    setModelName(savedSnapshot.modelName);
    setReviewerModelName(savedSnapshot.reviewerModelName);
    setSystemModelName(savedSnapshot.systemModelName);
    setGlobalPrompt(savedSnapshot.globalPrompt);
    setSaveError(null);
    setOpenRole(null);
  }

  const isDirty =
    savedSnapshot !== null &&
    (modelName !== savedSnapshot.modelName ||
      reviewerModelName !== savedSnapshot.reviewerModelName ||
      systemModelName !== savedSnapshot.systemModelName ||
      globalPrompt !== savedSnapshot.globalPrompt);

  const catalog = useModelCatalog(
    provider,
    profileLoad === 'ready' && (section === 'translation' || isDirty)
  );
  const catalogModels = catalog.models;

  useEffect(() => {
    if (!isDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDirty]);

  const providerLabelMap: Record<TranslationRuntimeProviderKind, string> = useMemo(
    () => ({
      'deepseek-native': t('settings.providerDeepSeekNative'),
      openrouter: t('settings.providerOpenRouter'),
      cpa: t('settings.providerCpa'),
      'opencode-go': t('settings.providerOpenCodeGo'),
    }),
    [t]
  );

  const roleConfigs = useMemo(
    () =>
      [
        {
          role: 'worker' as const,
          value: modelName,
          onChange: setModelName,
          label: t('settings.workerModel'),
          hint: t('settings.workerModelDesc'),
        },
        {
          role: 'reviewer' as const,
          value: reviewerModelName,
          onChange: setReviewerModelName,
          label: t('settings.reviewerModel'),
          hint: t('settings.reviewerModelDesc'),
        },
        {
          role: 'system' as const,
          value: systemModelName,
          onChange: setSystemModelName,
          label: t('settings.systemModel'),
          hint: t('settings.systemModelDesc'),
        },
      ] as const,
    [modelName, reviewerModelName, systemModelName, t]
  );

  const catalogIds = useMemo(() => new Set(catalogModels.map((m) => m.id)), [catalogModels]);

  const catalogBlocked = catalog.loading || catalog.error || catalogModels.length === 0;

  const incompatibleRoles = useMemo(() => {
    if (catalogModels.length === 0) return [];
    return roleConfigs.filter((cfg) => cfg.value && !catalogIds.has(cfg.value));
  }, [catalogModels.length, roleConfigs, catalogIds]);

  const recommendedModel = useMemo(() => {
    if (catalogModels.length === 0) return null;
    const choices =
      provider === 'opencode-go' && incompatibleRoles.some((cfg) => cfg.role === 'worker')
        ? catalogModels.filter(({ id }) => EPISODE_WORKER_MODELS.some((allowed) => allowed === id))
        : catalogModels;
    const favMatch = favoriteModels
      .map((id) => choices.find((m) => m.id === id))
      .find((m): m is ModelOption => Boolean(m));
    return favMatch ?? choices[0] ?? null;
  }, [catalogModels, favoriteModels, incompatibleRoles, provider]);

  function applyCompatibleDefaults() {
    if (!recommendedModel) return;
    for (const roleCfg of incompatibleRoles) {
      roleCfg.onChange(recommendedModel.id);
    }
    setSaveError(null);
  }

  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-8 md:py-10">
        <PageHeader title={t('settings.title')} />

        <div className="grid gap-8 md:grid-cols-[200px_minmax(0,1fr)] xl:gap-12">
          <SidebarNav current={section} />

          <div className="min-w-0">
            {profileLoad === 'loading' ? (
              <p role="status" className="py-2 text-sm text-muted">
                {t('settings.loadingProfile')}
              </p>
            ) : null}
            {profileLoad === 'error' ? (
              <div role="alert" className="py-2 text-sm text-error">
                {t('settings.loadProfileFailed')}{' '}
                <button type="button" className="underline" onClick={loadProfileSettings}>
                  {t('settings.retry')}
                </button>
              </div>
            ) : null}
            {section === 'account' ? (
              <SettingRow label={t('settings.sectionAccount')} hint={t('settings.profilesHint')}>
                <Link href="/profiles" className="btn-pill btn-secondary text-xs">
                  {t('settings.profilesAction')}
                </Link>
              </SettingRow>
            ) : null}

            {section === 'reading' ? (
              <>
                <SettingRow
                  label={t('settings.themeSection')}
                  hint={t('settings.themeSectionDesc')}
                >
                  <ThemePicker />
                </SettingRow>
                <SettingRow
                  label={t('settings.readerSettings')}
                  hint={t('settings.readerSettingsDesc')}
                >
                  <ReaderStepperTrio />
                </SettingRow>
                <SettingRow label={t('settings.fontFamily')} hint={t('settings.fontFamilyDesc')}>
                  <FontStackPicker />
                </SettingRow>
                <SettingRow
                  label={t('settings.adultContent')}
                  hint={t('settings.adultContentDesc')}
                >
                  <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
                    <input
                      type="checkbox"
                      {...adultContentField}
                      checked={adultContentEnabled}
                      disabled={profileLoad !== 'ready' || adultSaving}
                      onChange={(event) => void toggleAdult(event.target.checked)}
                      className="size-4 rounded border-border accent-accent"
                    />
                    {adultContentEnabled
                      ? t('settings.adultContentOn')
                      : t('settings.adultContentOff')}
                  </label>
                  {adultError ? (
                    <p role="alert" className="text-xs text-error">
                      {t('settings.adultSaveFailed')}
                    </p>
                  ) : null}
                </SettingRow>
              </>
            ) : null}

            {section === 'translation' ? (
              <fieldset className="min-w-0" disabled={profileLoad !== 'ready'}>
                <SettingRow
                  label={t('settings.translationProvider')}
                  hint={t('settings.translationProviderDesc')}
                >
                  <div className="space-y-3">
                    <p className="inline-flex rounded-lg border border-border bg-surface px-3.5 py-2 text-sm font-medium text-foreground">
                      {providerLabelMap[provider]}
                    </p>

                    {incompatibleRoles.length > 0 && recommendedModel ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-foreground">
                        <span className="flex min-w-0 items-center gap-2">
                          <TriangleAlert
                            aria-hidden="true"
                            className="size-4 shrink-0 text-warning"
                          />
                          <span>
                            {t('settings.providerIncompatibleNotice', {
                              roles: incompatibleRoles.map((r) => r.label).join(', '),
                              provider: providerLabelMap[provider],
                            })}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={applyCompatibleDefaults}
                          className="btn-pill btn-secondary shrink-0 px-3 py-1 text-xs"
                        >
                          {t('settings.providerApplyCompatible', {
                            model: recommendedModel.name,
                          })}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </SettingRow>

                {roleConfigs.map(({ role, value, onChange, label, hint }) => (
                  <SettingRow key={role} label={label} hint={hint}>
                    <div data-model-role={role}>
                      <ModelPicker
                        key={`${role}-${provider}`}
                        value={value}
                        onChange={onChange}
                        favorites={favoriteModels}
                        allowedModels={
                          role === 'worker' && provider === 'opencode-go'
                            ? [...EPISODE_WORKER_MODELS]
                            : undefined
                        }
                        onToggleFavorite={(id) => void toggleFavorite(id)}
                        provider={provider}
                        label={label}
                        placeholder={t('settings.searchModels')}
                        collapsible
                        open={openRole === role}
                        onOpenChange={(nextOpen) => setOpenRole(nextOpen ? role : null)}
                        catalog={catalog}
                      />
                    </div>
                  </SettingRow>
                ))}
                {favoriteError ? (
                  <p role="alert" className="py-2 text-xs text-error">
                    {t('settings.favoriteSaveFailed')}
                  </p>
                ) : null}

                <SettingRow
                  label={t('settings.globalPrompt')}
                  hint={t('settings.globalPromptDesc')}
                >
                  <div className="space-y-3">
                    <textarea
                      aria-label={t('settings.globalPrompt')}
                      value={globalPrompt}
                      onChange={(e) => setGlobalPrompt(e.target.value)}
                      rows={10}
                      className="w-full rounded-xl border border-border bg-surface px-4 py-3 text-sm leading-relaxed text-foreground placeholder:text-muted focus:border-border-strong focus:outline-none"
                      placeholder={t('settings.globalPromptPlaceholder')}
                    />
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={applyDefaultPrompt}
                        className="btn-pill btn-secondary text-xs"
                      >
                        {t('settings.useDefault')}
                      </button>
                    </div>
                  </div>
                </SettingRow>
              </fieldset>
            ) : null}

            {section === 'data' ? <OfflineStoragePanel /> : null}

            {section === 'translation' || isDirty ? (
              <div
                className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-all ${
                  isDirty
                    ? 'sticky bottom-3 z-20 [body:has(.offline-status-badge)_&]:bottom-14 border-border-strong bg-surface/95 shadow-pop backdrop-blur-sm'
                    : 'border-border bg-surface/60'
                }`}
              >
                <div className="min-w-0 flex-1 text-xs">
                  {saveError ? (
                    <span role="alert" className="font-medium text-error">
                      {saveError}
                    </span>
                  ) : saved && !isDirty ? (
                    <span role="status" className="font-medium text-accent">
                      {t('settings.saved')}
                    </span>
                  ) : isDirty ? (
                    <span role="status" className="font-medium text-foreground">
                      {t('settings.unsavedChanges')}
                    </span>
                  ) : (
                    <span className="text-muted">{t('settings.modelRolesSaveHint')}</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {isDirty ? (
                    <button
                      type="button"
                      onClick={discardChanges}
                      disabled={saving}
                      className="btn-pill btn-secondary text-xs"
                    >
                      {t('settings.discardChanges')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={saveSettings}
                    disabled={
                      !savedSnapshot ||
                      saving ||
                      !modelName ||
                      !reviewerModelName ||
                      !systemModelName ||
                      catalogBlocked ||
                      incompatibleRoles.length > 0
                    }
                    className="btn-pill btn-accent min-w-[5.5rem]"
                  >
                    {saving ? '…' : t('settings.save')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}
