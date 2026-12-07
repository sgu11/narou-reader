'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { TranslationProviderPreference } from '@/modules/translation/domain/provider-routing';
import { useTranslation } from '@/lib/i18n/client';

export interface ModelOption {
  id: string;
  name: string;
  contextLength: number | null;
  promptPrice: string | null;
  completionPrice: string | null;
}

const catalogRequests = new Map<TranslationProviderPreference, Promise<ModelOption[]>>();

function loadCatalog(provider: TranslationProviderPreference): Promise<ModelOption[]> {
  const existing = catalogRequests.get(provider);
  if (existing) return existing;
  const endpoint =
    provider === 'auto'
      ? '/api/translation-models'
      : `/api/translation-models?provider=${encodeURIComponent(provider)}`;
  const request = fetch(endpoint)
    .then((response) => {
      if (!response.ok) throw new Error(`Model catalog request failed (${response.status})`);
      return response.json();
    })
    .then((data) => {
      if (!Array.isArray(data.models)) throw new Error('Invalid model catalog');
      return data.models as ModelOption[];
    })
    .finally(() => {
      catalogRequests.delete(provider);
    });
  catalogRequests.set(provider, request);
  return request;
}

const EMPTY_MODELS: ModelOption[] = [];

export function useModelCatalog(provider: TranslationProviderPreference, enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ provider, attempt, enabled }), [provider, attempt, enabled]);
  const [result, setResult] = useState<{
    request: typeof request;
    models: ModelOption[];
    error: boolean;
  } | null>(null);

  useEffect(() => {
    if (!request.enabled) return;
    let cancelled = false;
    loadCatalog(request.provider).then(
      (models) => {
        if (!cancelled) setResult({ request, models, error: false });
      },
      () => {
        if (!cancelled) setResult({ request, models: EMPTY_MODELS, error: true });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [request]);

  const current = result?.request === request ? result : null;
  const retry = useCallback(() => setAttempt((previous) => previous + 1), []);
  return {
    models: current?.models ?? EMPTY_MODELS,
    loading: enabled && !current,
    error: current?.error ?? false,
    retry,
  };
}

interface Props {
  value: string;
  onChange: (modelName: string) => void;
  favorites: string[];
  onToggleFavorite?: (modelName: string) => void;
  allowedModels?: string[];
  maxVisible?: number;
  placeholder?: string;
  label?: string;
  provider?: TranslationProviderPreference;
  collapsible?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  catalog?: ReturnType<typeof useModelCatalog>;
  onCatalogLoaded?: (models: ModelOption[]) => void;
}

export function ModelPicker({
  value,
  onChange,
  favorites,
  onToggleFavorite,
  allowedModels,
  maxVisible = 50,
  placeholder,
  label,
  provider = 'auto',
  collapsible = false,
  open,
  onOpenChange,
  catalog,
  onCatalogLoaded,
}: Props) {
  const standaloneCatalog = useModelCatalog(provider, !catalog);
  const { models, loading, error, retry } = catalog ?? standaloneCatalog;
  const [search, setSearch] = useState('');
  const [internalOpen, setInternalOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { t } = useTranslation();

  const isControlled = open !== undefined;
  const isOpen = collapsible ? (isControlled ? open : internalOpen) : true;

  function setExpanded(next: boolean) {
    if (!isControlled) setInternalOpen(next);
    onOpenChange?.(next);
  }

  useEffect(() => {
    if (!loading) onCatalogLoaded?.(models);
  }, [loading, models, onCatalogLoaded]);

  const pool = useMemo(() => {
    if (!allowedModels) return models;
    const allow = new Set(allowedModels);
    return models.filter((m) => allow.has(m.id));
  }, [models, allowedModels]);

  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  const { favoriteRows, otherRows } = useMemo(() => {
    const fav: ModelOption[] = [];
    const other: ModelOption[] = [];
    for (const m of pool) {
      if (favoriteSet.has(m.id)) fav.push(m);
      else other.push(m);
    }
    const favOrdered = favorites
      .map((id) => fav.find((m) => m.id === id))
      .filter((m): m is ModelOption => !!m);
    return { favoriteRows: favOrdered, otherRows: other };
  }, [pool, favoriteSet, favorites]);

  const query = search.trim().toLowerCase();
  const filteredOther = query
    ? otherRows.filter(
        (m) => m.id.toLowerCase().includes(query) || m.name.toLowerCase().includes(query)
      )
    : otherRows;
  const filteredFavorites = query
    ? favoriteRows.filter(
        (m) => m.id.toLowerCase().includes(query) || m.name.toLowerCase().includes(query)
      )
    : favoriteRows;

  const selectedModel = useMemo(() => pool.find((m) => m.id === value) ?? null, [pool, value]);
  const isIncompatible =
    !loading &&
    !error &&
    provider !== 'auto' &&
    pool.length > 0 &&
    Boolean(value) &&
    !selectedModel;
  const displayName = selectedModel?.name ?? (value ? (value.split('/').pop() ?? value) : '—');
  const searchPlaceholder = placeholder ?? t('settings.searchModels');

  function handleSelect(modelId: string) {
    onChange(modelId);
    if (collapsible) {
      setExpanded(false);
      setSearch('');
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }

  const errorBanner = error ? (
    <div role="alert" className="text-xs text-muted">
      {t('settings.loadModelsFailed')}{' '}
      <button
        type="button"
        className="underline"
        onClick={() => {
          if (collapsible) setExpanded(true);
          retry();
        }}
      >
        {t('settings.retry')}
      </button>
    </div>
  ) : null;

  const pickerBody = (
    <div className="space-y-2">
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        className="w-full rounded-lg border border-border bg-surface px-3.5 py-2 text-sm text-foreground placeholder:text-muted focus:border-border-strong focus:outline-none"
      />

      {loading ? (
        <p className="text-xs text-muted">{t('settings.loadingModels')}</p>
      ) : error ? (
        errorBanner
      ) : (
        <div
          className={`${collapsible ? 'max-h-72' : 'max-h-80'} overflow-y-auto rounded-lg border border-border bg-background/40`}
        >
          {filteredFavorites.length > 0 && (
            <>
              <div className="sticky top-0 z-10 bg-surface-strong px-3 py-1.5 text-xs font-medium tracking-wide text-muted">
                {t('settings.favoritesHeading')}
              </div>
              {filteredFavorites.map((m) => (
                <ModelRow
                  key={m.id}
                  model={m}
                  active={value === m.id}
                  favorite
                  onClick={() => handleSelect(m.id)}
                  onToggleFavorite={onToggleFavorite}
                />
              ))}
              <div className="border-t border-border" />
            </>
          )}

          {filteredOther.slice(0, maxVisible).map((m) => (
            <ModelRow
              key={m.id}
              model={m}
              active={value === m.id}
              favorite={false}
              onClick={() => handleSelect(m.id)}
              onToggleFavorite={onToggleFavorite}
            />
          ))}

          {filteredOther.length === 0 && filteredFavorites.length === 0 && (
            <p className="px-4 py-3 text-xs text-muted">{t('settings.noModelsFound')}</p>
          )}
          {filteredOther.length > maxVisible && (
            <p className="px-4 py-2 text-xs text-muted">
              {t('settings.refineSearchCount', {
                visible: maxVisible,
                total: filteredOther.length,
              })}
            </p>
          )}
        </div>
      )}
    </div>
  );

  if (!collapsible) {
    return pickerBody;
  }

  return (
    <div className="space-y-2.5">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        onClick={() => setExpanded(!isOpen)}
        className={`flex w-full items-center justify-between gap-3 rounded-xl border bg-surface px-4 py-3 text-left transition-colors hover:border-border-strong hover:bg-surface-strong/60 focus-visible:outline-2 focus-visible:outline-accent ${
          isOpen
            ? 'border-accent/60 bg-surface-strong/40'
            : isIncompatible
              ? 'border-warning/60'
              : 'border-border'
        }`}
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          {label ? <span className="sr-only">{label}: </span> : null}
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
            {isIncompatible ? (
              <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning">
                {t('settings.providerIncompatibleBadge')}
              </span>
            ) : null}
          </div>
          <span className="code-label block truncate">{value || '—'}</span>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-secondary">
          <span>{t(isOpen ? 'settings.modelPickerClose' : 'settings.modelPickerChange')}</span>
          <ChevronDown
            aria-hidden="true"
            className={`size-4 text-muted transition-transform ${isOpen ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {!isOpen && error ? errorBanner : null}
      {isOpen ? pickerBody : null}
    </div>
  );
}

function ModelRow({
  model,
  active,
  favorite,
  onClick,
  onToggleFavorite,
}: {
  model: ModelOption;
  active: boolean;
  favorite: boolean;
  onClick: () => void;
  onToggleFavorite?: (id: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className={`flex items-center gap-1 px-2 py-0.5 ${
        active ? 'bg-surface-strong text-accent' : ''
      }`}
    >
      {onToggleFavorite && (
        <button
          type="button"
          onClick={() => onToggleFavorite(model.id)}
          className={`min-h-9 min-w-9 rounded-md px-1.5 py-1 text-sm transition-colors hover:bg-surface-strong ${
            favorite ? 'text-warning' : 'text-muted/50 hover:text-muted'
          }`}
          aria-label={t(favorite ? 'settings.favoriteRemove' : 'settings.favoriteAdd')}
          title={t(favorite ? 'settings.favoriteRemove' : 'settings.favoriteAdd')}
        >
          {favorite ? '★' : '☆'}
        </button>
      )}
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        className={`flex min-w-0 flex-1 items-center justify-between rounded-md px-2 py-2 text-left text-sm transition-colors hover:bg-surface-strong ${
          active ? 'font-semibold text-accent' : 'text-foreground'
        }`}
        title={model.id}
      >
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{model.name}</p>
          <p className="truncate text-xs text-muted">{model.id}</p>
        </div>
        <div className="ml-3 flex shrink-0 items-center gap-2">
          {model.contextLength ? (
            <span className="text-xs text-muted num-vert">
              {t('settings.contextWindow', { k: Math.round(model.contextLength / 1000) })}
            </span>
          ) : null}
          {active ? <Check aria-hidden="true" className="size-4 shrink-0 text-accent" /> : null}
        </div>
      </button>
    </div>
  );
}
