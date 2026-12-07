export default function LibraryLoading() {
  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8 md:py-10">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="h-9 w-28 animate-pulse rounded-md bg-surface-strong" />
          <div className="flex gap-2">
            <div className="h-9 w-24 animate-pulse rounded-full bg-surface-strong" />
            <div className="h-9 w-24 animate-pulse rounded-full bg-surface-strong" />
          </div>
        </div>

        <section className="mt-8 space-y-3">
          <div className="h-6 w-32 animate-pulse rounded bg-surface-strong" />
          <div className="surface-card flex animate-pulse items-center gap-5 rounded-xl p-5">
            <div className="h-32 w-22 shrink-0 rounded-sm bg-surface-strong" />
            <div className="flex-1 space-y-3">
              <div className="h-3 w-24 rounded bg-surface-strong" />
              <div className="h-6 w-2/3 rounded bg-surface-strong" />
              <div className="h-3 w-1/2 rounded bg-surface-strong" />
              <div className="h-2 w-full max-w-md rounded bg-surface-strong" />
            </div>
          </div>
        </section>

        <section className="mt-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-2">
              <div className="h-6 w-28 animate-pulse rounded bg-surface-strong" />
              <div className="h-4 w-56 animate-pulse rounded bg-surface-strong" />
            </div>
            <div className="flex gap-1.5">
              {Array.from({ length: 4 }).map((_, index) => (
                <div
                  key={index}
                  className="h-7 w-16 animate-pulse rounded-full bg-surface-strong"
                />
              ))}
            </div>
          </div>

          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, index) => (
              <div
                key={index}
                className="surface-card flex animate-pulse flex-col gap-3 rounded-xl p-4"
              >
                <div className="flex items-start gap-3">
                  <div className="h-27 w-19 shrink-0 rounded-sm bg-surface-strong" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 w-full rounded bg-surface-strong" />
                    <div className="h-4 w-3/4 rounded bg-surface-strong" />
                    <div className="h-3 w-1/2 rounded bg-surface-strong" />
                  </div>
                </div>
                <div className="h-2 w-full rounded bg-surface-strong" />
                <div className="h-4 w-20 rounded bg-surface-strong" />
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
