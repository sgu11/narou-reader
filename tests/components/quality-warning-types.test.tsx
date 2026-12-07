// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QualityWarningTypes } from '@/components/quality/quality-warning-types';
import { LocaleContext } from '@/lib/i18n/client';

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation }));

afterEach(() => {
  vi.unstubAllGlobals();
  navigation.refresh.mockClear();
});

function renderTypes(residueCount = 1) {
  render(
    <LocaleContext.Provider value="en">
      <QualityWarningTypes
        novelId="novel-1"
        rows={[
          {
            code: 'LINE_OMISSION',
            label: 'Possible line omission',
            severity: 'error',
            count: 2,
            lastSeenAt: null,
          },
          {
            code: 'API_TRUNCATION',
            label: 'API output truncation',
            severity: 'info',
            count: 3,
            lastSeenAt: null,
          },
          {
            code: 'UNTRANSLATED_SEGMENTS',
            label: 'Remaining Japanese',
            severity: 'warning',
            count: residueCount,
            lastSeenAt: null,
          },
        ]}
      />
    </LocaleContext.Provider>
  );
}

it('confirms before queueing exactly the selected warning type and skips info-only types', async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ queued: 2 }));
  vi.stubGlobal('fetch', fetchMock);
  renderTypes();
  const action = screen.getByRole('button', { name: 'Batch retranslate: Possible line omission' });
  expect(
    screen.queryByRole('button', { name: /Batch retranslate: API output truncation/ })
  ).toBeNull();
  fireEvent.click(action);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(action);
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Batch retranslate' })
  );
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/novels/novel-1/quality/retranslate?code=LINE_OMISSION',
    { method: 'POST' }
  );
  expect(await screen.findByText('Added 2 episodes to the translation queue.')).toHaveAttribute(
    'role',
    'status'
  );
  expect(screen.getByRole('link', { name: 'Translation queue' })).toHaveAttribute('href', '/queue');
});

it('scans unrecorded Japanese without queueing a translation and refreshes the warning list', async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ scanned: 9, flagged: 2 }));
  vi.stubGlobal('fetch', fetchMock);
  renderTypes(0);
  expect(
    screen.queryByRole('button', { name: 'Batch retranslate: Remaining Japanese' })
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Scan saved translations' }));
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/novels/novel-1/residue/scan', {
    method: 'POST',
  });
  expect(
    await screen.findByText('Checked 9 episodes. Found remaining Japanese in 2.')
  ).toBeVisible();
  expect(navigation.refresh).toHaveBeenCalledOnce();
});

it('uses the flagged-only route for partial repair and shows the skipped and failed counts', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      Response.json({ scanned: 9, queued: 4, skippedUnrepairable: 2, alreadyQueued: 1, failed: 1 })
    );
  vi.stubGlobal('fetch', fetchMock);
  renderTypes();
  fireEvent.click(screen.getByRole('button', { name: 'Batch partial repair' }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Batch partial repair' })
  );
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/novels/novel-1/residue/repair?scope=flagged',
    { method: 'POST' }
  );
  expect(
    await screen.findByText('Queued 4 · already queued 1 · partial repair unavailable for 2')
  ).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Could not queue 1 episodes.');
});

it('reports a translation-session conflict without showing a successful receipt', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 409 })));
  renderTypes();
  fireEvent.click(screen.getByRole('button', { name: 'Batch retranslate: Remaining Japanese' }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Batch retranslate' })
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'A translation session is already active for this novel.'
  );
  expect(screen.queryByRole('link', { name: 'Translation queue' })).toBeNull();
});

it('rescans all warnings, reports progress and refreshes without notifying the queue', async () => {
  const response = Promise.withResolvers<Response>();
  const fetchMock = vi.fn().mockReturnValue(response.promise);
  vi.stubGlobal('fetch', fetchMock);
  const queueChanged = vi.fn();
  window.addEventListener('translation-queue-changed', queueChanged, { once: true });
  try {
    renderTypes(0);
    const button = screen.getByRole('button', { name: 'Rescan all warnings' });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Rechecking saved translations');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/novels/novel-1/quality/rescan', {
      method: 'POST',
    });
    response.resolve(Response.json({ scanned: 20, updated: 7, cleared: 3, flagged: 4 }));
    expect(
      await screen.findByText('Checked 20 episodes · updated 7 · cleared 3 · flagged 4')
    ).toHaveAttribute('role', 'status');
    expect(button).toBeEnabled();
    expect(navigation.refresh).toHaveBeenCalledOnce();
    expect(queueChanged).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('translation-queue-changed', queueChanged);
  }
});

it('shows scan conflicts above the warning list even when no warning is selected', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 409 })));
  renderTypes(0);
  fireEvent.click(screen.getByRole('button', { name: 'Rescan all warnings' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This request is already running');
  expect(navigation.refresh).not.toHaveBeenCalled();
});

it('confirms zero-call punctuation cleanup and keeps the receipt through refresh', async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ updated: 4, cleared: 3 }));
  vi.stubGlobal('fetch', fetchMock);
  const row = {
    code: 'JAPANESE_PUNCTUATION_LEAK',
    label: 'Remaining punctuation',
    severity: 'info' as const,
    count: 5,
    lastSeenAt: null,
  };
  const view = (show: boolean) => (
    <LocaleContext.Provider value="en">
      <QualityWarningTypes novelId="novel-1" rows={show ? [row] : []} />
    </LocaleContext.Provider>
  );
  const { rerender } = render(view(true));
  fireEvent.click(screen.getByRole('button', { name: 'Clean up punctuation' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/0 LLM calls/u)).toHaveTextContent(/kept in the archive/u);
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Clean up punctuation' }));
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/novels/novel-1/quality/cleanup-punctuation',
    { method: 'POST' }
  );
  expect(
    await screen.findByText('Updated 4 episodes · punctuation warning cleared in 3')
  ).toBeVisible();
  expect(navigation.refresh).toHaveBeenCalledOnce();
  rerender(view(false));
  expect(screen.getByRole('status')).toHaveTextContent('Updated 4 episodes');
});

it('queues only the bounded glossary repair and links its receipt to the queue', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      Response.json({ jobId: 'job', queued: 3, skippedUnrepairable: 2, alreadyQueued: 1 })
    );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <LocaleContext.Provider value="en">
      <QualityWarningTypes
        novelId="novel-1"
        rows={[
          {
            code: 'GLOSSARY_MISMATCH',
            label: 'Glossary mismatch',
            severity: 'info',
            count: 6,
            lastSeenAt: null,
          },
          {
            code: 'JAPANESE_PUNCTUATION_LEAK',
            label: 'Remaining punctuation',
            severity: 'info',
            count: 0,
            lastSeenAt: null,
          },
        ]}
      />
    </LocaleContext.Provider>
  );
  expect(screen.queryByRole('button', { name: 'Clean up punctuation' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Repair glossary spellings' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/Only lines that can be matched to the source/u)).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Repair glossary spellings' }));
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/novels/novel-1/quality/repair-glossary', {
    method: 'POST',
  });
  expect(
    await screen.findByText('Queued 3 · already queued 1 · partial repair unavailable for 2')
  ).toHaveAttribute('role', 'status');
  expect(screen.getByRole('link', { name: 'Translation queue' })).toHaveAttribute('href', '/queue');
  expect(navigation.refresh).not.toHaveBeenCalled();
});
