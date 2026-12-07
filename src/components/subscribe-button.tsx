'use client';

import { useEffect, useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useTranslation } from '@/lib/i18n/client';
import { apiJson } from '@/lib/http/api-client';

interface Props {
  novelId: string;
  initialSubscribed: boolean;
}

export function SubscribeButton({ novelId, initialSubscribed }: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const hintId = useId();
  const [subscribed, setSubscribed] = useState(initialSubscribed);

  const mutation = useMutation({
    mutationFn: (nextSubscribed: boolean) =>
      apiJson<unknown>(`/api/library/${novelId}/subscribe`, {
        method: nextSubscribed ? 'POST' : 'DELETE',
      }),
    onMutate: async (nextSubscribed) => {
      const previousSubscribed = subscribed;
      setSubscribed(nextSubscribed);
      return { previousSubscribed };
    },
    onError: (_error, _nextSubscribed, context) => {
      if (context) setSubscribed(context.previousSubscribed);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['library'] }),
        queryClient.invalidateQueries({ queryKey: ['novel', novelId] }),
      ]);
      router.refresh();
    },
  });

  useEffect(() => {
    setSubscribed(initialSubscribed);
  }, [initialSubscribed]);

  const loading = mutation.isPending;
  const toggle = () => {
    if (loading) return;
    mutation.mutate(!subscribed);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {subscribed ? (
          <span className="text-xs text-muted">{t('subscribe.subscribed')}</span>
        ) : null}
        <button
          type="button"
          onClick={toggle}
          disabled={loading}
          aria-busy={loading}
          aria-describedby={hintId}
          className={
            subscribed
              ? 'min-h-9 rounded-full border border-border-strong px-3 text-xs text-secondary hover:bg-surface-strong disabled:opacity-50'
              : 'min-h-9 rounded-full border border-accent bg-accent/10 px-3 text-xs text-foreground hover:bg-accent/20 disabled:opacity-50'
          }
        >
          {t(subscribed ? 'subscribe.unsubscribe' : 'subscribe.subscribe')}
        </button>
      </div>
      <p id={hintId} className="text-xs text-muted">
        {t('library.sharedHint')}
      </p>
    </div>
  );
}
