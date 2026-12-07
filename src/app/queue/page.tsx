import { TranslationQueueView } from '@/components/queue/translation-queue-view';

export default function QueuePage() {
  return (
    <main className="frame-paper paper-grain flex-1">
      <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-7 sm:px-8 md:py-10">
        <TranslationQueueView />
      </div>
    </main>
  );
}
