import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { liveQuery } from 'dexie';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, v2Api } from '@v2/lib/api';
import {
  bootstrapKey,
  cancelProfileQueries,
  invalidateProfileQueries,
  libraryIndexOptions,
  offlineDb,
  syncPendingProgress,
  useOfflineProfile,
  useOnline,
} from '@v2/lib/offline-db';
import {
  fontWeights,
  glossaryHighlightOptions,
  readerFonts,
  themes,
  usePrefs,
} from '@v2/lib/prefs';
import type { V2BootstrapResponse, V2ReaderMode } from '@v2/types/api';

const sections = [
  ['reading', '읽기 환경', '읽기 환경과 테마'],
  ['translation', '번역', '번역 모델과 프롬프트'],
  ['profile', '프로필', '프로필과 콘텐츠'],
  ['offline', '오프라인', '오프라인 저장소'],
] as const;
type Section = (typeof sections)[number];
type SectionId = Section[0];

const field =
  'min-w-0 rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm placeholder:text-[var(--ink-3)] focus:border-[var(--shu)] focus:outline-none';
const selectField =
  'min-w-0 rounded-[10px] border border-[var(--rule-strong)] px-3 py-2 text-sm supports-[color:rgb(from_white_r_g_b_/_1)]:bg-[rgb(from_var(--surface-popover,var(--bg-surface))_r_g_b_/_1)]! supports-[color:rgb(from_white_r_g_b_/_1)]:[&_option]:bg-[rgb(from_var(--surface-popover,var(--bg-surface))_r_g_b_/_1)]!';
const control =
  'h-9 shrink-0 whitespace-nowrap rounded-[9px] border border-[var(--rule-strong)] px-3 text-sm font-semibold text-[var(--ink-2)] hover:border-[var(--ink)] aria-pressed:border-[var(--ink)] aria-pressed:bg-[var(--ink)] aria-pressed:text-[var(--bg)]';
const rail = 'no-scrollbar flex min-w-0 flex-nowrap gap-1.5 overflow-x-auto px-0.5 py-1.5';
const warning = 'rounded-[9px] bg-[var(--shu-soft)] px-3 py-2 text-sm text-[var(--ink)]';
const success = 'rounded-[9px] bg-[var(--jade-soft)] px-3 py-2 text-sm text-[var(--ink)]';
const modes: Array<[V2ReaderMode, string]> = [
  ['ko', '번역'],
  ['margin', '번역＋원문'],
  ['ja', '원문'],
];

function SettingsSection({ section, children }: { section: Section; children: ReactNode }) {
  return (
    <section
      id={`settings-${section[0]}`}
      aria-labelledby={`settings-${section[0]}-title`}
      className="v2-surface min-w-0 scroll-mt-[136px] space-y-4 p-4 sm:p-5 lg:scroll-mt-[88px]"
    >
      <h2
        id={`settings-${section[0]}-title`}
        className="border-b border-[var(--rule)] pb-3 font-[family-name:var(--font-serif)] text-lg font-bold"
      >
        {section[2]}
      </h2>
      {children}
    </section>
  );
}

function PreferenceRange({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix = '',
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
}) {
  return (
    <label className="grid min-w-0 gap-2 text-sm font-semibold">
      <span className="flex flex-wrap justify-between gap-1">
        {label}
        <span className="tnum shrink-0 whitespace-nowrap font-[family-name:var(--font-mono)] text-xs text-[var(--ink-2)]">
          {step === 0.01 ? value.toFixed(2) : value}
          {suffix}
        </span>
      </span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full accent-[var(--shu)]"
      />
    </label>
  );
}

function ReadingSettings() {
  const prefs = usePrefs();
  return (
    <SettingsSection section={sections[0]}>
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">지면 테마</legend>
        <div className="grid grid-cols-3 gap-2">
          {themes.map((theme) => (
            <button
              type="button"
              key={theme.id}
              aria-pressed={prefs.theme === theme.id}
              onClick={() => prefs.setTheme(theme.id)}
              style={{
                backgroundColor: theme.color,
                color: theme.id === 'ink' ? '#f2ece1' : '#201a14',
              }}
              className="flex min-h-16 shrink-0 flex-col items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] border border-[var(--ink-2)] px-2 py-2 text-sm font-semibold hover:outline-solid hover:outline-[var(--ink-2)] aria-pressed:outline-2 aria-pressed:outline-offset-2 aria-pressed:outline-[var(--ink-2)]"
            >
              <span
                className="font-[family-name:var(--font-serif)] text-lg leading-none"
                aria-hidden="true"
              >
                가
              </span>
              {theme.label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-semibold">본문 글꼴</legend>
        <div className={rail}>
          {readerFonts.map((font) => (
            <button
              key={font.id}
              type="button"
              className={control}
              aria-pressed={prefs.readerFont === font.id}
              onClick={() => prefs.setReaderFont(font.id)}
            >
              {font.id === 'nanum' ? '나눔바른고딕' : font.label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-semibold">글꼴 굵기</legend>
        <div className={rail}>
          {fontWeights.map(({ id, label, css }) => (
            <button
              key={id}
              type="button"
              className={control}
              aria-pressed={prefs.fontWeight === id}
              onClick={() => prefs.setFontWeight(id)}
            >
              {label} <span className="tnum">{css}</span>
            </button>
          ))}
        </div>
        {prefs.readerFont === 'maruburi' && prefs.fontWeight === 'extrabold' ? (
          <p className="mt-1 text-xs text-[var(--ink-2)]">마루부리는 700 굵기로 표시됩니다.</p>
        ) : null}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <PreferenceRange
          label="글자 크기"
          value={prefs.fontSize}
          onChange={prefs.setFontSize}
          min={15}
          max={23}
          suffix="px"
        />
        <PreferenceRange
          label="줄 간격"
          value={prefs.lineHeight}
          onChange={prefs.setLineHeight}
          min={1.55}
          max={2.25}
          step={0.01}
        />
        <PreferenceRange
          label="본문 너비"
          value={prefs.proseWidth}
          onChange={prefs.setProseWidth}
          min={560}
          max={820}
          suffix="px"
        />
      </div>
      <fieldset>
        <legend className="text-sm font-semibold">리더 보기</legend>
        <div className={rail}>
          {modes.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={control}
              aria-pressed={prefs.readerMode === mode}
              onClick={() => prefs.setReaderMode(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-semibold">본문 용어 강조</legend>
        <div className={rail}>
          {glossaryHighlightOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              className={control}
              aria-pressed={prefs.glossaryHighlight === option.id}
              onClick={() => prefs.setGlossaryHighlight(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="rounded-[12px] border border-[var(--rule)] bg-[var(--bg-subtle)] p-4 sm:p-5">
        <h3 className="mb-3 font-[family-name:var(--font-serif)] text-base font-bold">
          본문 미리보기
        </h3>
        <div
          className="mx-auto space-y-3"
          style={{
            maxWidth: prefs.proseWidth,
            fontSize: prefs.fontSize,
            lineHeight: prefs.lineHeight,
            fontFamily: 'var(--reader-font)',
          }}
        >
          {prefs.readerMode !== 'ja' ? (
            <p lang="ko" style={{ fontWeight: 'var(--reader-weight, 400)' }}>
              비가 그친 골목 끝에서{' '}
              <span className={prefs.glossaryHighlight === 'all' ? 'g-term' : undefined}>
                시오리
              </span>
              는 불이 켜진{' '}
              <span className={prefs.glossaryHighlight !== 'off' ? 'g-term suggested' : undefined}>
                아마지 서점
              </span>
              을 발견했다. 나무 문을 미는 순간, 젖은 공기 사이로 오래된 종이 냄새가 번졌다.
            </p>
          ) : null}
          {prefs.readerMode !== 'ko' ? (
            <p
              lang="ja"
              style={{ fontWeight: 'var(--reader-weight, 400)' }}
              className={
                prefs.readerMode === 'margin'
                  ? 'border-t border-[var(--rule-strong)] pt-3 text-[var(--ink-2)]'
                  : undefined
              }
            >
              雨上がりの路地の先に、栞は明かりのともる小さな書店を見つけた。木の扉を押すと、湿った空気の中に古い紙の匂いが広がった。
            </p>
          ) : null}
        </div>
      </div>
    </SettingsSection>
  );
}

interface TranslationSettings {
  provider: string;
  modelName: string;
  globalPrompt: string | null;
  defaultGlobalPrompt: string;
  favoriteModels: string[];
}
interface ModelCatalog {
  provider: string;
  models: Array<{
    id: string;
    name: string;
    contextLength: number | null;
    promptPrice: string | null;
    completionPrice: string | null;
  }>;
}
type TranslationDraft = { modelName?: string; globalPrompt?: string };

function TranslationPreferences() {
  const client = useQueryClient();
  const [draft, setDraft] = useState<TranslationDraft>({});
  const [search, setSearch] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const settings = useQuery({
    queryKey: ['v2', 'translation-settings'],
    queryFn: ({ signal }) => apiFetch<TranslationSettings>('/api/translation-settings', { signal }),
    networkMode: 'always',
  });
  const catalog = useQuery({
    queryKey: ['v2', 'translation-models'],
    queryFn: ({ signal }) => apiFetch<ModelCatalog>('/api/translation-models', { signal }),
    staleTime: 5 * 60_000,
    networkMode: 'always',
  });
  const save = useMutation({
    networkMode: 'always',
    mutationFn: v2Api.updateTranslationSettings,
    onSuccess: (_, patch) => {
      client.setQueryData<TranslationSettings>(['v2', 'translation-settings'], (data) =>
        data ? { ...data, ...patch } : data
      );
      setDraft({});
      void client.invalidateQueries({ queryKey: ['v2', 'translation-settings'] });
      void client.invalidateQueries({ queryKey: bootstrapKey });
    },
  });
  const saved = settings.data;
  const model = draft.modelName ?? saved?.modelName ?? '';
  const prompt = draft.globalPrompt ?? saved?.globalPrompt ?? '';
  const dirty = saved && (model !== saved.modelName || prompt !== (saved.globalPrompt ?? ''));
  const filter = search.trim().toLocaleLowerCase();
  const favorites = new Set(saved?.favoriteModels);
  const models = catalog.data?.models.filter(
    (item) =>
      (!favoritesOnly || favorites.has(item.id)) &&
      (item.id.toLocaleLowerCase().includes(filter) ||
        item.name.toLocaleLowerCase().includes(filter))
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved || !dirty || save.isPending) return;
    const patch: TranslationDraft = {};
    if (model !== saved.modelName) patch.modelName = model;
    if (prompt !== (saved.globalPrompt ?? '')) patch.globalPrompt = prompt;
    save.mutate(patch);
  }

  return (
    <SettingsSection section={sections[1]}>
      {settings.isPending ? (
        <p role="status" className="text-sm text-[var(--ink-2)]">
          번역 설정을 불러오는 중…
        </p>
      ) : null}
      {settings.error ? (
        <div
          role="alert"
          className={`${warning} flex flex-wrap items-center justify-between gap-2`}
        >
          <p>{settings.error.message}</p>
          <button type="button" className="v2-btn-soft" onClick={() => void settings.refetch()}>
            다시 불러오기
          </button>
        </div>
      ) : null}
      {saved ? (
        <form onSubmit={submit} className="space-y-4">
          <fieldset disabled={save.isPending} className="min-w-0 space-y-2">
            <legend className="mb-2 text-sm font-semibold">기본 번역 모델</legend>
            <p className="flex flex-wrap items-center gap-2 text-sm text-[var(--ink-2)]">
              <span className="v2-status-pill v2-status-dim">{saved.provider}</span>
              <code className="break-all font-[family-name:var(--font-mono)] font-semibold text-[var(--ink)]">
                {model}
              </code>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                className={`${field} min-w-32 grow`}
                aria-label="번역 모델 검색"
                placeholder="모델 ID 또는 이름 검색"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <button
                type="button"
                className={control}
                aria-pressed={favoritesOnly}
                onClick={() => setFavoritesOnly(!favoritesOnly)}
              >
                즐겨찾기만
              </button>
            </div>
            {catalog.isPending ? (
              <p role="status" className="text-sm text-[var(--ink-2)]">
                모델 목록을 불러오는 중…
              </p>
            ) : null}
            {catalog.error ? (
              <div
                role="alert"
                className={`${warning} flex flex-wrap items-center justify-between gap-2`}
              >
                <p>{catalog.error.message}</p>
                <button
                  type="button"
                  className="v2-btn-soft"
                  onClick={() => void catalog.refetch()}
                >
                  모델 다시 불러오기
                </button>
              </div>
            ) : null}
            {models?.length ? (
              <ul className="max-h-60 divide-y divide-[var(--rule)] overflow-y-auto rounded-[10px] border border-[var(--rule)]">
                {models.map((item) => (
                  <li key={item.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm hover:bg-[var(--bg-subtle)]">
                      <input
                        type="radio"
                        name="translation-model"
                        className="mt-0.5 size-4 shrink-0 accent-[var(--ink)]"
                        checked={model === item.id}
                        onChange={() => setDraft((current) => ({ ...current, modelName: item.id }))}
                      />
                      <span className="min-w-0">
                        <code className="break-all font-[family-name:var(--font-mono)] font-semibold">
                          {item.id}
                        </code>
                        {item.name !== item.id || item.contextLength ? (
                          <span className="tnum mt-0.5 block text-xs text-[var(--ink-2)]">
                            {[
                              item.name !== item.id ? item.name : null,
                              item.contextLength
                                ? `${item.contextLength.toLocaleString('ko-KR')} 토큰`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : models ? (
              <p className="text-sm text-[var(--ink-2)]">조건에 맞는 모델이 없습니다.</p>
            ) : null}
          </fieldset>
          <div className="space-y-2 border-t border-[var(--rule)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-sm font-semibold" htmlFor="global-prompt">
                공통 번역 프롬프트
              </label>
              <button
                type="button"
                className="v2-btn-soft"
                disabled={save.isPending}
                onClick={() =>
                  setDraft((current) => ({ ...current, globalPrompt: saved.defaultGlobalPrompt }))
                }
              >
                기본 프롬프트 불러오기
              </button>
            </div>
            <textarea
              id="global-prompt"
              rows={6}
              maxLength={5000}
              className={`${field} w-full resize-y leading-relaxed`}
              value={prompt}
              onChange={(event) =>
                setDraft((current) => ({ ...current, globalPrompt: event.target.value }))
              }
              readOnly={save.isPending}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="v2-btn-primary" disabled={!dirty || save.isPending}>
              {save.isPending ? '저장 중…' : '번역 설정 저장'}
            </button>
            {dirty ? (
              <span className="v2-status-pill v2-status-warn !text-[var(--ink)]">
                저장하지 않은 변경
              </span>
            ) : null}
            {save.isSuccess && !dirty ? (
              <span role="status" className="text-sm text-[var(--ink-2)]">
                저장했습니다.
              </span>
            ) : null}
          </div>
          {save.error ? (
            <p role="alert" className={warning}>
              {save.error.message}
            </p>
          ) : null}
        </form>
      ) : null}
    </SettingsSection>
  );
}

type ReaderSettings = Awaited<ReturnType<typeof v2Api.getSettings>>;

function readerSettingsOptions(profile: string | null) {
  return queryOptions({
    queryKey: ['v2', 'settings', profile] as const,
    queryFn: v2Api.getSettings,
    enabled: profile !== null,
    networkMode: 'always',
  });
}

function ProfilePreferences({ profile, online }: { profile: string | null; online: boolean }) {
  const client = useQueryClient();
  const [displayName, setName] = useState('');
  const bootstrap = useQuery({
    queryKey: bootstrapKey,
    queryFn: v2Api.getBootstrap,
    staleTime: 60_000,
  });
  const settingsOptions = readerSettingsOptions(profile);
  const settingsKey = settingsOptions.queryKey;
  const settings = useQuery(settingsOptions);
  const selectProfile = useMutation({
    mutationFn: async (profileId: string) => {
      await cancelProfileQueries(client);
      return v2Api.switchProfile(profileId);
    },
    onSuccess: async (_, profileId) => {
      await Promise.all([
        client.cancelQueries({ queryKey: bootstrapKey }),
        cancelProfileQueries(client),
      ]);
      client.setQueryData<V2BootstrapResponse>(bootstrapKey, (current) => {
        if (!current) return current;
        const profiles = current.profiles.map((option) => ({
          ...option,
          isActive: option.id === profileId,
        }));
        const activeProfile = profiles.find((option) => option.isActive);
        return activeProfile ? { ...current, profiles, activeProfile } : current;
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: bootstrapKey }),
        invalidateProfileQueries(client, profileId),
        client.prefetchQuery(libraryIndexOptions(profileId)),
        client.prefetchQuery(readerSettingsOptions(profileId)),
      ]);
    },
  });
  const createProfile = useMutation({
    mutationFn: (name: string) =>
      apiFetch('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: name }) }),
    onSuccess: async () => {
      setName('');
      await client.invalidateQueries({ queryKey: bootstrapKey });
    },
  });
  const update = useMutation({
    mutationFn: v2Api.updateSettings,
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: settingsKey });
      const previous = client.getQueryData<ReaderSettings>(settingsKey);
      if (previous) client.setQueryData(settingsKey, { ...previous, ...patch });
      return previous;
    },
    onError: (_, __, previous) => {
      if (previous) client.setQueryData(settingsKey, previous);
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: bootstrapKey });
      void client.invalidateQueries({ queryKey: ['v2', 'library-index'] });
      void client.invalidateQueries({ queryKey: ['v2', 'ranking'] });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: settingsKey });
    },
  });
  const busy = selectProfile.isPending || createProfile.isPending || update.isPending;

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy && online && displayName.trim()) createProfile.mutate(displayName.trim());
  }

  return (
    <SettingsSection section={sections[2]}>
      {bootstrap.error ? (
        <p role="alert" className={warning}>
          {bootstrap.error.message}
        </p>
      ) : null}
      <label className="grid gap-1 text-sm font-semibold">
        활성 프로필
        <select
          className={`${selectField} w-full max-w-xs`}
          value={bootstrap.data?.activeProfile?.id ?? ''}
          disabled={!online || busy || !bootstrap.data}
          onChange={(event) => selectProfile.mutate(event.target.value)}
        >
          <option value="" disabled>
            {bootstrap.isPending ? '프로필 불러오는 중…' : '게스트'}
          </option>
          {bootstrap.data?.profiles.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <form onSubmit={create} className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-32 flex-1 gap-1 text-sm font-semibold sm:max-w-xs">
          새 프로필 이름
          <input
            className={field}
            value={displayName}
            maxLength={120}
            required
            onChange={(event) => setName(event.target.value)}
            readOnly={createProfile.isPending}
          />
        </label>
        <button
          type="submit"
          className="v2-btn-soft"
          disabled={!online || busy || !displayName.trim()}
        >
          {createProfile.isPending ? '만드는 중…' : '프로필 만들기'}
        </button>
      </form>
      {selectProfile.error || createProfile.error ? (
        <p role="alert" className={warning}>
          {(selectProfile.error ?? createProfile.error)?.message}
        </p>
      ) : null}
      {createProfile.isSuccess ? (
        <p role="status" className={success}>
          프로필을 만들었습니다.
        </p>
      ) : null}
      <div className="space-y-3 border-t border-[var(--rule)] pt-4">
        {settings.error ? (
          <p role="alert" className={warning}>
            {settings.error.message}
          </p>
        ) : null}
        {settings.data ? (
          <>
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-[var(--ink)]"
                checked={settings.data.adultContentEnabled}
                disabled={!online || busy}
                onChange={(event) => update.mutate({ adultContentEnabled: event.target.checked })}
              />
              성인 콘텐츠 표시
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              인터페이스 언어
              <select
                className={`${selectField} w-full max-w-xs`}
                value={settings.data.locale}
                disabled={!online || busy}
                onChange={(event) =>
                  update.mutate({ locale: event.target.value as ReaderSettings['locale'] })
                }
              >
                <option value="ko">한국어</option>
                <option value="en">English</option>
              </select>
            </label>
          </>
        ) : settings.isPending ? (
          <p role="status" className="text-sm text-[var(--ink-2)]">
            콘텐츠 설정을 불러오는 중…
          </p>
        ) : null}
        {update.error ? (
          <p role="alert" className={warning}>
            설정 저장 실패 · {update.error.message}
          </p>
        ) : null}
        {update.isSuccess ? (
          <p role="status" className={success}>
            콘텐츠 설정을 저장했습니다.
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}

async function offlineCounts(profile: string) {
  const [keys, pending] = await Promise.all([
    offlineDb.downloadedEpisodes.where('profileId').equals(profile).primaryKeys(),
    offlineDb.pendingProgress.where('profileId').equals(profile).count(),
  ]);
  return { downloaded: new Set(keys.map(([, episodeId]) => episodeId)).size, pending };
}

function OfflinePreferences({ profile, online }: { profile: string | null; online: boolean }) {
  const client = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [counts, setCounts] = useState<Awaited<ReturnType<typeof offlineCounts>>>();
  const [storageError, setStorageError] = useState(false);
  const sync = useMutation({
    mutationFn: async () => {
      if (!profile || !navigator.onLine)
        throw new Error('네트워크에 연결한 뒤 다시 시도해 주세요.');
      const sent = await syncPendingProgress(profile);
      const pending = await offlineDb.pendingProgress.where('profileId').equals(profile).count();
      if (sent > 0) void client.invalidateQueries({ queryKey: ['v2', 'library-index'] });
      return { sent, pending };
    },
  });
  const clear = useMutation({
    mutationFn: async () => {
      if (!profile) return;
      await offlineDb.downloadedEpisodes.where('profileId').equals(profile).delete();
    },
    onSuccess: () => {
      dialogRef.current?.close();
    },
  });

  useEffect(() => {
    if (!profile) return;
    const subscription = liveQuery(() => offlineCounts(profile)).subscribe({
      next: (result) => {
        setCounts(result);
        setStorageError(false);
      },
      error: () => setStorageError(true),
    });
    return () => subscription.unsubscribe();
  }, [profile]);

  return (
    <SettingsSection section={sections[3]}>
      <dl className="tnum grid grid-cols-2 gap-2 sm:gap-3">
        <div className="rounded-[10px] border border-[var(--rule)] bg-[var(--bg-subtle)] p-3">
          <dt className="text-sm text-[var(--ink-2)]">저장된 회차</dt>
          <dd className="font-[family-name:var(--font-mono)] text-lg font-semibold">
            {counts ? `${counts.downloaded.toLocaleString('ko-KR')}화` : '–'}
          </dd>
        </div>
        <div className="rounded-[10px] border border-[var(--rule)] bg-[var(--bg-subtle)] p-3">
          <dt className="text-sm text-[var(--ink-2)]">전송 대기 중인 읽기 기록</dt>
          <dd className="font-[family-name:var(--font-mono)] text-lg font-semibold">
            {counts ? `${counts.pending.toLocaleString('ko-KR')}건` : '–'}
          </dd>
        </div>
      </dl>
      {!online ? (
        <p role="status" className="text-sm text-[var(--ink-2)]">
          오프라인 상태입니다. 연결되면 읽기 기록을 동기화할 수 있습니다.
        </p>
      ) : null}
      {storageError ? (
        <p role="alert" className={warning}>
          오프라인 저장소를 읽을 수 없습니다.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="v2-btn-primary"
          disabled={!profile || !online || sync.isPending || clear.isPending}
          onClick={() => sync.mutate()}
        >
          {sync.isPending ? '동기화 중…' : '지금 동기화'}
        </button>
        <button
          type="button"
          className="v2-btn-soft"
          disabled={!counts?.downloaded || clear.isPending || sync.isPending}
          onClick={() => {
            clear.reset();
            dialogRef.current?.showModal();
          }}
        >
          저장 회차 삭제
        </button>
      </div>
      {sync.error ? (
        <p role="alert" className={warning}>
          {sync.error.message}
        </p>
      ) : null}
      {sync.data ? (
        <p role="status" className={sync.data.pending ? warning : success}>
          {sync.data.pending
            ? `${sync.data.sent}건 동기화 · ${sync.data.pending}건 전송 대기 중`
            : sync.data.sent
              ? `읽기 기록 ${sync.data.sent}건을 동기화했습니다.`
              : '동기화할 읽기 기록이 없습니다.'}
        </p>
      ) : null}
      {clear.isSuccess ? (
        <p role="status" className={success}>
          저장한 회차를 삭제했습니다.
        </p>
      ) : null}
      <dialog
        ref={dialogRef}
        aria-labelledby="clear-storage-title"
        onCancel={(event) => {
          if (clear.isPending) event.preventDefault();
        }}
        className="v2-glass-strong fixed inset-0 z-50 m-auto w-[min(26rem,calc(100%-2rem))] rounded-[16px] border-[var(--rule-strong)]! p-5 text-[var(--ink)] backdrop:bg-black/55"
      >
        <h3
          id="clear-storage-title"
          className="border-b-[1.5px] border-[var(--ink)] pb-3 font-[family-name:var(--font-serif)] text-lg font-bold"
        >
          저장 회차 삭제
        </h3>
        <p className="my-3 text-sm text-[var(--ink-2)]">
          현재 프로필에 다운로드한 회차를 기기에서 삭제할까요?
        </p>
        {clear.error ? (
          <p role="alert" className={warning}>
            {clear.error.message}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="v2-btn-soft"
            autoFocus
            disabled={clear.isPending}
            onClick={() => dialogRef.current?.close()}
          >
            돌아가기
          </button>
          <button
            type="button"
            className="v2-btn-primary"
            disabled={clear.isPending}
            onClick={() => clear.mutate()}
          >
            {clear.isPending ? '삭제 중…' : '삭제'}
          </button>
        </div>
      </dialog>
    </SettingsSection>
  );
}

export function SettingsPage() {
  const [active, setActive] = useState<SectionId>('reading');
  const profile = useOfflineProfile();
  const online = useOnline();

  return (
    <div className="min-w-0 space-y-5 [&_button]:[transition-property:border-color,transform]!">
      <header className="border-b-[1.5px] border-[var(--ink)] pb-4">
        <h1 className="font-[family-name:var(--font-serif)] text-[clamp(1.625rem,3vw,2.25rem)] font-bold leading-tight tracking-tight">
          설정
        </h1>
      </header>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[12rem_minmax(0,1fr)] lg:gap-6">
        <nav
          aria-label="설정 섹션"
          className="v2-glass-strong sticky top-[68px] z-10 min-w-0 rounded-[12px] p-1.5 lg:top-[84px]"
        >
          <div className={`${rail} lg:flex-col lg:overflow-visible`}>
            {sections.map(([id, short, title]) => (
              <a
                key={id}
                href={`#settings-${id}`}
                aria-current={active === id ? 'location' : undefined}
                onClick={() => setActive(id)}
                className="flex h-9 shrink-0 items-center whitespace-nowrap rounded-[8px] px-3 text-sm font-semibold text-[var(--ink-2)] hover:bg-[var(--bg-subtle)] aria-[current=location]:bg-[var(--ink)] aria-[current=location]:text-[var(--bg)] aria-[current=location]:hover:bg-[var(--ink)]"
              >
                <span className="lg:hidden">{short}</span>
                <span className="hidden lg:inline">{title}</span>
              </a>
            ))}
          </div>
        </nav>
        <div className="min-w-0 space-y-5">
          <ReadingSettings />
          <TranslationPreferences />
          <ProfilePreferences profile={profile} online={online} />
          <OfflinePreferences key={profile} profile={profile} online={online} />
        </div>
      </div>
    </div>
  );
}

export default SettingsPage;
