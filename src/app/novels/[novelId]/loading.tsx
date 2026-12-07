export default function NovelDetailLoading() {
  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6 sm:px-8">
        <div className="h-4 w-20 animate-pulse rounded bg-surface-strong" />

        <section className="flex animate-pulse items-start gap-4">
          <div className="h-28 w-20 shrink-0 rounded-sm bg-surface-strong" />
          <div className="flex-1 space-y-2.5">
            <div className="h-3 w-28 rounded bg-surface-strong" />
            <div className="h-7 w-2/3 rounded bg-surface-strong" />
            <div className="h-4 w-1/3 rounded bg-surface-strong" />
            <div className="h-4 w-full max-w-2xl rounded bg-surface-strong" />
          </div>
        </section>

        <div className="flex gap-2">
          <div className="h-10 w-32 animate-pulse rounded-full bg-surface-strong" />
          <div className="h-10 w-28 animate-pulse rounded-full bg-surface-strong" />
        </div>

        <div className="surface-card h-20 animate-pulse rounded-xl" />

        <div className="grid gap-2 sm:grid-cols-2">
          {Array.from({ length: 10 }).map((_, index) => (
            <div key={index} className="surface-card h-13 animate-pulse rounded-lg" />
          ))}
        </div>
      </div>
    </main>
  );
}
