import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '@v2/lib/api';
import { useInspector } from '@v2/lib/inspector-store';

export async function registerNovelInLibrary(input: string) {
  const novelId = (
    await apiFetch<{ novel: { id: string } }>('/api/novels/register', {
      method: 'POST',
      body: JSON.stringify({ input }),
    })
  ).novel.id;
  await apiFetch(`/api/library/${encodeURIComponent(novelId)}/subscribe`, { method: 'POST' });
  return novelId;
}

interface RegisterNovelDialogProps {
  open?: boolean;
  onClose?: () => void;
}

export function RegisterNovelDialog({ open, onClose }: RegisterNovelDialogProps) {
  return open === undefined ? (
    <InspectorRegisterDialog onClose={onClose} />
  ) : (
    <RegisterDialog open={open} onClose={onClose} />
  );
}

function InspectorRegisterDialog({ onClose }: Pick<RegisterNovelDialogProps, 'onClose'>) {
  const { openRegisterDialog, setOpenRegisterDialog } = useInspector();
  return (
    <RegisterDialog
      open={openRegisterDialog}
      onClose={() => {
        setOpenRegisterDialog(false);
        onClose?.();
      }}
    />
  );
}

function RegisterDialog({ open, onClose }: { open: boolean; onClose?: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const sourcesId = useId();
  const [url, setUrl] = useState('');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const registration = useMutation({ mutationFn: registerNovelInLibrary, networkMode: 'always' });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  function close() {
    setUrl('');
    registration.reset();
    onClose?.();
  }

  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!url.trim() || registration.isPending) return;
    registration.mutate(url.trim(), {
      onSuccess: (novelId) => {
        void queryClient.invalidateQueries({ queryKey: ['v2', 'library-index'] });
        void queryClient.invalidateQueries({ queryKey: ['v2', 'bootstrap'] });
        close();
        void navigate({ to: '/novels/$novelId', params: { novelId } });
      },
    });
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        if (!registration.isPending) close();
      }}
      className="v2-glass-strong fixed inset-0 z-50 m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100%-2rem))] overflow-auto rounded-[18px] border-[var(--rule-strong)]! p-5 text-[var(--ink)] backdrop:bg-black/55 sm:p-6 [&_button]:[transition-property:border-color,transform]!"
    >
      <form onSubmit={register} className="space-y-4">
        <header className="flex items-center justify-between gap-3 border-b-[1.5px] border-[var(--ink)] pb-3">
          <h2 id={headingId} className="font-[family-name:var(--font-serif)] text-xl font-bold">
            서재에 작품 등록
          </h2>
          <button
            type="button"
            className="v2-btn-soft"
            disabled={registration.isPending}
            onClick={close}
          >
            닫기
          </button>
        </header>
        <div>
          <label htmlFor={`${headingId}-url`} className="mb-2 block text-sm font-semibold">
            작품 URL
          </label>
          <input
            id={`${headingId}-url`}
            type="url"
            required
            autoFocus
            inputMode="url"
            maxLength={500}
            aria-describedby={sourcesId}
            placeholder="https://ncode.syosetu.com/n1234ab/"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            readOnly={registration.isPending}
            className="h-11 w-full min-w-0 rounded-[9px] border border-[var(--ink-2)] bg-[var(--bg-surface)] px-3 text-sm placeholder:text-[var(--ink-2)]"
          />
          <p id={sourcesId} className="mt-2 text-xs text-[var(--ink-2)]">
            소설가가 되자 · 카쿠요무 · 알파폴리스 · TALES · 녹턴
          </p>
        </div>
        {registration.error ? (
          <p role="alert" className="rounded-lg bg-[var(--shu-soft)] p-3 text-sm text-[var(--ink)]">
            {registration.error.message}
          </p>
        ) : null}
        <div className="flex justify-end">
          <button
            type="submit"
            className="v2-btn-primary"
            disabled={!url.trim() || registration.isPending}
          >
            {registration.isPending ? '등록 중…' : '서재 등록'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export default RegisterNovelDialog;
