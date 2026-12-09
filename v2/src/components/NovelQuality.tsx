import { useState } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ScanSearch } from 'lucide-react';
import { warningLines } from '../../../src/modules/reader/domain/warning-lines';
import { ApiError, apiFetch } from '@v2/lib/api';
import { useOnline } from '@v2/lib/offline-db';
import {
  qualityQueryKey,
  qualitySeverities,
  qualitySeverityLabels,
  qualitySeverityTones,
  qualityWarningLabel,
  type NovelQualityRescanSummary,
  type QualitySeverity,
  type WarningListItem,
  type WarningSummary,
} from '@v2/lib/translation-quality';

const pageSize = 20;
const count = new Intl.NumberFormat('ko-KR');
const filterButton =
  'inline-flex min-h-10 items-center gap-2 rounded-lg border border-[var(--rule-strong)] px-3 text-sm font-semibold hover:border-[var(--ink)] aria-pressed:border-[var(--ink)] aria-pressed:bg-[var(--ink)] aria-pressed:text-[var(--bg)]';

function WarningEpisode({ item }: { item: WarningListItem }) {
  const target = item.warnings.flatMap(({ message }) => warningLines(message))[0];
  const title = item.episodeTitleKo || item.episodeTitleJa || `제${item.episodeNumber}화`;
  const codes = [...new Map(item.warnings.map((warning) => [warning.code, warning])).values()];

  return (
    <li>
      <Link
        to="/reader/$episodeId"
        params={{ episodeId: item.episodeId }}
        search={{ primary: item.translationId, review: 'quality', ...target }}
        className="-mx-2 flex min-h-12 min-w-0 items-center gap-3 rounded-lg px-2 py-3 hover:bg-[var(--bg-subtle)]"
      >
        <span className="tnum shrink-0 self-start pt-0.5 text-xs font-semibold text-[var(--ink-2)]">
          {item.episodeNumber}화
        </span>
        <div className="min-w-0 grow space-y-1.5">
          <p
            lang={item.episodeTitleKo ? 'ko' : item.episodeTitleJa ? 'ja' : undefined}
            className="text-sm font-semibold [overflow-wrap:anywhere]"
          >
            {title}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {codes.slice(0, 2).map(({ code, severity }) => (
              <span key={code} className={`v2-status-pill ${qualitySeverityTones[severity]}`}>
                {qualityWarningLabel(code)}
              </span>
            ))}
            {codes.length > 2 ? (
              <span className="tnum text-xs text-[var(--ink-2)]">외 {codes.length - 2}종</span>
            ) : null}
          </div>
        </div>
        <ChevronRight aria-hidden="true" size={16} className="shrink-0 text-[var(--ink-2)]" />
      </Link>
    </li>
  );
}

export function NovelQuality({ novelId, profile }: { novelId: string; profile: string | null }) {
  const hash = useLocation({ select: (location) => location.hash });
  const online = useOnline();
  const client = useQueryClient();
  const [open, setOpen] = useState<boolean>();
  const expanded = open ?? hash === 'translation-quality';
  const [severity, setSeverity] = useState<QualitySeverity>();
  const [code, setCode] = useState('');
  const [offset, setOffset] = useState(0);
  const key = qualityQueryKey(profile, novelId);
  const enabled = expanded && online && profile !== null;
  const summary = useQuery({
    queryKey: [...key, 'summary'],
    enabled,
    queryFn: ({ signal }) =>
      apiFetch<WarningSummary>(
        `/api/translations/quality/summary?novelId=${encodeURIComponent(novelId)}`,
        { signal }
      ),
  });
  const warnings = useQuery({
    queryKey: [...key, 'list', severity, code, offset],
    enabled,
    queryFn: ({ signal }) => {
      const search = new URLSearchParams({
        novelId,
        limit: String(pageSize),
        offset: String(offset),
      });
      if (severity) search.set('severity', severity);
      if (code) search.set('code', code);
      return apiFetch<{ items: WarningListItem[]; nextOffset: number | null }>(
        `/api/translations/quality/list?${search}`,
        { signal }
      );
    },
  });
  const rescan = useMutation({
    mutationFn: () =>
      apiFetch<NovelQualityRescanSummary>(
        `/api/novels/${encodeURIComponent(novelId)}/quality/rescan`,
        { method: 'POST' }
      ),
    onSuccess: async () => {
      setOffset(0);
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['v2', 'novel-detail', profile, novelId] }),
        client.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === 'v2' &&
            query.queryKey[1] === 'reader-episode' &&
            query.queryKey[2] === profile &&
            (query.state.data as { novel?: { id?: string } } | undefined)?.novel?.id === novelId,
        }),
      ]);
    },
  });

  return (
    <details
      id="translation-quality"
      open={expanded}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="v2-surface group min-w-0 scroll-mt-24 px-4 sm:px-5"
    >
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 py-3 [&::-webkit-details-marker]:hidden">
        <ScanSearch size={17} aria-hidden="true" className="shrink-0 text-[var(--jade)]" />
        <span className="grow font-[family-name:var(--font-serif)] text-lg font-bold">
          번역 품질
        </span>
        {summary.data && summary.data.total > 0 ? (
          <span className="v2-status-pill v2-status-warn tnum">
            경고 {count.format(summary.data.total)}건
          </span>
        ) : null}
        <ChevronDown
          size={17}
          aria-hidden="true"
          className="shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      {expanded ? (
        <div className="space-y-4 border-t border-[var(--rule)] py-4">
          {!online ? (
            <p className="text-sm text-[var(--ink-2)]">
              온라인에서 번역 품질을 확인할 수 있습니다.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-[var(--ink-2)]">대표 번역판의 경고를 확인합니다.</p>
                <button
                  type="button"
                  onClick={() => rescan.mutate()}
                  disabled={!profile || rescan.isPending}
                  className="v2-btn-soft"
                >
                  {rescan.isPending ? '경고 검사 중…' : '전체 경고 재검사'}
                </button>
              </div>
              {rescan.error ? (
                <p className="v2-error" role="alert">
                  {rescan.error instanceof ApiError && rescan.error.status === 409
                    ? '이미 검사 중입니다. 작업이 끝나면 다시 확인해 주세요.'
                    : `다시 검사하지 못했습니다. ${rescan.error.message}`}
                </p>
              ) : null}
              {rescan.data ? (
                <p className="rounded-lg bg-[var(--jade-soft)] px-3 py-2 text-sm" role="status">
                  {count.format(rescan.data.scanned)}화 검사 · {count.format(rescan.data.flagged)}화
                  경고 · {count.format(rescan.data.cleared)}화 경고 해소
                </p>
              ) : null}
              {summary.data ? (
                <>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="경고 심각도 필터">
                    {([undefined, ...qualitySeverities] as const).map((value) => (
                      <button
                        key={value ?? 'all'}
                        type="button"
                        className={filterButton}
                        aria-pressed={value === severity}
                        onClick={() => {
                          setSeverity(value);
                          setOffset(0);
                        }}
                      >
                        {value ? qualitySeverityLabels[value] : '전체'}
                        <span className="tnum">
                          {count.format(
                            value ? summary.data.bySeverity[value] : summary.data.total
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                  {summary.data.byCode.length ? (
                    <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      경고 유형
                      <select
                        className="sort-sel max-w-full"
                        value={code}
                        onChange={(event) => {
                          setCode(event.target.value);
                          setOffset(0);
                        }}
                      >
                        <option value="">모든 경고 유형</option>
                        {code && !summary.data.byCode.some((row) => row.code === code) ? (
                          <option value={code}>{qualityWarningLabel(code)} (0)</option>
                        ) : null}
                        {summary.data.byCode.map((row) => (
                          <option key={row.code} value={row.code}>
                            {qualityWarningLabel(row.code)} ({count.format(row.count)})
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </>
              ) : null}
              {summary.error || warnings.error ? (
                <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
                  <p>품질 경고를 불러오지 못했습니다.</p>
                  <button
                    type="button"
                    className="v2-btn-soft"
                    onClick={() => void client.invalidateQueries({ queryKey: key })}
                  >
                    다시 불러오기
                  </button>
                </div>
              ) : null}
              {warnings.isPending ? (
                <p role="status" className="text-sm text-[var(--ink-2)]">
                  경고 회차를 불러오는 중…
                </p>
              ) : warnings.data?.items.length ? (
                <ol className="divide-y divide-[var(--rule)] border-t border-[var(--rule)]">
                  {warnings.data.items.map((item) => (
                    <WarningEpisode key={item.translationId} item={item} />
                  ))}
                </ol>
              ) : warnings.data ? (
                <p className="text-sm text-[var(--ink-2)]">
                  {severity || code ? '이 조건에 맞는 회차가 없습니다.' : '품질 경고가 없습니다.'}
                </p>
              ) : null}
              {warnings.data && (offset > 0 || warnings.data.nextOffset !== null) ? (
                <nav aria-label="경고 회차 페이지" className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    className="v2-btn-soft"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - pageSize))}
                  >
                    이전
                  </button>
                  <button
                    type="button"
                    className="v2-btn-soft"
                    disabled={warnings.data.nextOffset === null}
                    onClick={() => setOffset(warnings.data?.nextOffset ?? offset)}
                  >
                    다음
                  </button>
                </nav>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </details>
  );
}
