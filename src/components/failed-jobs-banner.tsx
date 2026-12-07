import { getLocale, t } from '@/lib/i18n';
import type { RecentFailedJob } from '@/modules/jobs/application/job-runs';

export async function FailedJobsBanner({ jobs }: { jobs: RecentFailedJob[] }) {
  if (jobs.length === 0) {
    return null;
  }

  const locale = await getLocale();

  return (
    <details className="rounded-lg border border-[var(--accent-warm,#B04A3F)]/40 bg-[var(--accent-warm,#B04A3F)]/5 px-4 py-2.5 text-sm">
      <summary className="cursor-pointer font-medium text-foreground">
        ⚠ {t(locale, 'home.failedJobs', { count: jobs.length })}
      </summary>
      <ul className="mt-2 flex flex-col gap-1.5 pl-1">
        {jobs.map((job) => (
          <li key={job.id} className="flex flex-wrap items-baseline gap-x-2 text-muted">
            <span className="font-mono text-[11px]">{job.jobType}</span>
            {job.errorMessage ? <span className="text-[12px]">{job.errorMessage}</span> : null}
            {job.completedAt ? (
              <span className="font-mono text-[10px]">
                {job.completedAt.toISOString().slice(0, 16).replace('T', ' ')}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
