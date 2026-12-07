// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsPage from '@/app/settings/page';

const navigation = vi.hoisted(() => ({ section: 'translation' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams({ section: navigation.section }),
}));

const worker = { id: 'opencode-go/deepseek-v4.1-flash', name: 'DeepSeek V4 Flash' };
const profileSettings = { provider: 'opencode-go', modelName: worker.id };
const saveButton = () => screen.getByRole('button', { name: '저장' });
const beforeUnload = () => new Event('beforeunload', { cancelable: true });

beforeEach(() => {
  navigation.section = 'translation';
});

afterEach(() => vi.unstubAllGlobals());

describe('translation provider settings', () => {
  it('shows the fixed provider and saves an edited shared prompt as a partial update', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/translation-settings' && !init) {
        return Response.json({
          provider: 'opencode-go',
          modelName: 'opencode-go/deepseek-v4.1-flash',
          globalPrompt: '',
          defaultGlobalPrompt: '',
          favoriteModels: [],
          workloadOverrides: {},
          workloadDefaults: {},
        });
      }
      if (url.startsWith('/api/translation-models')) {
        return Response.json({ models: [worker] });
      }
      if (url === '/api/settings') {
        return Response.json({
          locale: 'ko',
          readerLanguage: 'ja',
          theme: 'system',
          adultContentEnabled: true,
        });
      }
      return Response.json(
        { error: 'provider/model combination is incompatible' },
        { status: 400 }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<SettingsPage />);

    expect(await screen.findByText('OpenCode Go', { exact: true })).toBeVisible();
    expect(screen.queryByRole('button', { name: /자동|CPA|OpenCode Go/ })).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft' } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    await waitFor(() => {
      const saveCall = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/translation-settings' && init?.method === 'PUT'
      );
      expect(saveCall).toBeDefined();
      const body = JSON.parse(String(saveCall?.[1]?.body));
      expect(body).toEqual({ globalPrompt: 'Draft' });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'provider/model combination is incompatible'
    );
  });

  it('shows unsaved-changes state, warns on provider mismatch, and rolls back failed favorite toggles', async () => {
    let failFavorites = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/translation-settings' && !init) {
        return Response.json({
          provider: 'opencode-go',
          modelName: 'opencode-go/deepseek-v4.1-flash',
          globalPrompt: '',
          defaultGlobalPrompt: '',
          favoriteModels: [],
          workloadOverrides: {},
          workloadDefaults: {},
        });
      }
      if (url.startsWith('/api/translation-models?provider=opencode-go')) {
        return Response.json({
          models: [
            {
              id: 'opencode-go/muse-spark-1.3-contributor',
              name: 'Muse Spark',
              contextLength: 200000,
              promptPrice: null,
              completionPrice: null,
            },
          ],
        });
      }
      if (url.startsWith('/api/translation-models')) {
        return Response.json({
          models: [
            {
              id: 'opencode-go/deepseek-v4.1-flash',
              name: 'DeepSeek V4 Flash',
              contextLength: 128000,
              promptPrice: null,
              completionPrice: null,
            },
          ],
        });
      }
      if (url === '/api/settings') {
        return Response.json({
          locale: 'ko',
          adultContentEnabled: true,
        });
      }
      if (url === '/api/translation-settings' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        if (Array.isArray(body.favoriteModels) && !body.provider && failFavorites) {
          return Response.json({ error: 'rate limited' }, { status: 429 });
        }
        return Response.json({ ok: true });
      }
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<SettingsPage />);

    const applyBtn = await screen.findByRole('button', { name: 'Muse Spark로 맞추기' });
    expect(saveButton()).toBeDisabled();
    fireEvent.click(applyBtn);
    expect(await screen.findByText('저장하지 않은 변경 사항이 있습니다.')).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();

    const museTriggers = screen.getAllByRole('button', { name: /Muse Spark/ });
    expect(museTriggers).toHaveLength(3);

    fireEvent.click(museTriggers[0]!);
    const favBtn = await screen.findByRole('button', { name: '즐겨찾기에 추가' });
    fireEvent.click(favBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '즐겨찾기 모델을 저장하지 못했습니다'
    );
    expect(screen.getByRole('button', { name: '즐겨찾기에 추가' })).toBeInTheDocument();
    failFavorites = false;

    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    await waitFor(() => {
      expect(screen.queryByText('저장하지 않은 변경 사항이 있습니다.')).not.toBeInTheDocument();
    });
  });

  it.each(['worker', 'reviewer', 'system'])(
    'shares the catalog guard and retries from the %s picker',
    async (role) => {
      const initial = Promise.withResolvers<Response>();
      const retry = Promise.withResolvers<Response>();
      const catalog = vi
        .fn()
        .mockReturnValueOnce(initial.promise)
        .mockReturnValueOnce(retry.promise);
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('provider=opencode-go')) return catalog();
          if (url.includes('translation-models')) return Response.json({ models: [worker] });
          if (url === '/api/settings') return Response.json({ adultContentEnabled: true });
          return Response.json(profileSettings);
        })
      );
      const { container } = render(<SettingsPage />);
      await screen.findByText('OpenCode Go', { exact: true });
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft' } });
      expect(saveButton()).toBeDisabled();
      expect(catalog).toHaveBeenCalledTimes(1);

      initial.resolve(new Response(null, { status: 503 }));
      const picker = within(container.querySelector(`[data-model-role="${role}"]`)! as HTMLElement);
      fireEvent.click(await picker.findByRole('button', { name: '다시 시도' }));
      expect(saveButton()).toBeDisabled();
      expect(catalog).toHaveBeenCalledTimes(2);
      retry.resolve(
        Response.json({
          models: [{ id: 'opencode-go/muse-spark-1.3-contributor', name: 'Other model' }],
        })
      );
      const apply = await screen.findByRole('button', { name: 'Other model로 맞추기' });
      expect(saveButton()).toBeDisabled();
      fireEvent.click(apply);
      expect(saveButton()).toBeEnabled();
    }
  );

  it('reports profile loading and failure, retries, then rolls back a rejected adult preference', async () => {
    navigation.section = 'reading';
    const initial = Promise.withResolvers<Response>();
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => initial.promise)
      .mockResolvedValueOnce(Response.json({ adultContentEnabled: true }))
      .mockResolvedValueOnce(Response.json(profileSettings))
      .mockResolvedValueOnce(Response.json({ adultContentEnabled: true }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<SettingsPage />);

    expect(screen.getByRole('status')).toHaveTextContent('프로필 설정을 불러오는 중');
    const toggle = screen.getByRole('checkbox');
    expect(toggle).toBeDisabled();
    initial.resolve(new Response(null, { status: 503 }));
    expect(await screen.findByRole('alert')).toHaveTextContent('프로필 설정을 불러오지 못했습니다');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '성인 콘텐츠 설정을 저장하지 못했습니다'
    );
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
  });

  it('keeps draft awareness across sections and removes the unload guard on discard', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PUT') return new Response(null, { status: 500 });
        if (url.includes('translation-models')) return Response.json({ models: [worker] });
        if (url === '/api/settings') return Response.json({ adultContentEnabled: true });
        return Response.json(profileSettings);
      })
    );
    const { rerender } = render(<SettingsPage />);
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(screen.getAllByText(/서버의 모든 프로필에 적용됩니다/)).toHaveLength(1);
    expect(screen.getByRole('navigation')).toHaveClass('md:top-[4.5rem]');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft prompt' } });
    expect(window.dispatchEvent(beforeUnload())).toBe(false);

    navigation.section = 'account';
    rerender(<SettingsPage />);
    expect(screen.getByRole('status')).toHaveTextContent('저장하지 않은 변경 사항');
    expect(saveButton()).toBeEnabled();
    expect(window.dispatchEvent(beforeUnload())).toBe(false);

    navigation.section = 'translation';
    rerender(<SettingsPage />);
    expect(screen.getByDisplayValue('Draft prompt')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(window.dispatchEvent(beforeUnload())).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /워커 모델:/ }));
    fireEvent.click(await screen.findByRole('button', { name: '즐겨찾기에 추가' }));
    const favoriteError = await screen.findByRole('alert');
    expect(favoriteError).toHaveTextContent('즐겨찾기 모델을 저장하지 못했습니다');
    expect(saveButton().closest('.sticky')).toBeNull();
    expect(window.dispatchEvent(beforeUnload())).toBe(true);
    navigation.section = 'account';
    rerender(<SettingsPage />);
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
  });

  it('ignores stale saveSettings completion after profile-changed and serializes concurrent favorites', async () => {
    let activePrompt = 'Shared initial prompt';
    let resolveLateSave!: (res: Response) => void;
    let deferNextLoad = false;
    let resolveDeferredLoad!: (res: Response) => void;
    const favOrder: string[][] = [];
    let favAttempts = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/translation-settings' && !init) {
        const makePayload = () =>
          Response.json({
            provider: 'opencode-go',
            modelName: 'opencode-go/deepseek-v4.1-flash',
            globalPrompt: activePrompt,
            defaultGlobalPrompt: '',
            favoriteModels: [],
            workloadOverrides: {},
            workloadDefaults: {},
          });
        if (deferNextLoad) {
          deferNextLoad = false;
          return new Promise<Response>((resolve) => {
            resolveDeferredLoad = resolve;
          });
        }
        return makePayload();
      }
      if (url.startsWith('/api/translation-models')) {
        return Response.json({
          models: [
            {
              id: 'opencode-go/deepseek-v4.1-flash',
              name: 'DeepSeek V4 Flash',
              contextLength: 128000,
              promptPrice: null,
              completionPrice: null,
            },
            {
              id: 'opencode-go/muse-spark-1.3-contributor',
              name: 'Muse Spark',
              contextLength: 128000,
              promptPrice: null,
              completionPrice: null,
            },
          ],
        });
      }
      if (url === '/api/settings') {
        return Response.json({ locale: 'ko', adultContentEnabled: true });
      }
      if (url === '/api/translation-settings' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        if (Array.isArray(body.favoriteModels) && !body.provider) {
          favAttempts += 1;
          favOrder.push(body.favoriteModels);
          if (favAttempts === 1) {
            return Response.json({ error: 'temporary error' }, { status: 500 });
          }
          return Response.json({ ok: true });
        }
        return new Promise<Response>((resolve) => {
          resolveLateSave = resolve;
        });
      }
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<SettingsPage />);

    const promptBox = await screen.findByDisplayValue('Shared initial prompt');
    fireEvent.change(promptBox, { target: { value: 'Local edit' } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    const saveCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url) === '/api/translation-settings' &&
        init?.method === 'PUT' &&
        JSON.parse(String(init.body)).globalPrompt !== undefined
    );
    expect(JSON.parse(String(saveCall?.[1]?.body))).not.toHaveProperty('favoriteModels');

    activePrompt = 'Shared refreshed prompt';
    deferNextLoad = true;
    fireEvent(window, new Event('profile-changed'));
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    resolveDeferredLoad(
      Response.json({
        provider: 'opencode-go',
        modelName: 'opencode-go/deepseek-v4.1-flash',
        globalPrompt: 'Shared refreshed prompt',
        defaultGlobalPrompt: '',
        favoriteModels: [],
        workloadOverrides: {},
        workloadDefaults: {},
      })
    );
    expect(await screen.findByDisplayValue('Shared refreshed prompt')).toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    resolveLateSave(Response.json({ ok: true }));
    await waitFor(() => {
      expect(screen.getByDisplayValue('Shared refreshed prompt')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByDisplayValue('Shared refreshed prompt'), {
      target: { value: 'Another edit' },
    });
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(screen.getByDisplayValue('Shared refreshed prompt')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /워커 모델:/ }));
    const favButtons = await screen.findAllByRole('button', { name: '즐겨찾기에 추가' });
    fireEvent.click(favButtons[0]!);
    fireEvent.click(favButtons[1]!);

    await waitFor(() => {
      expect(favOrder).toEqual([
        ['opencode-go/deepseek-v4.1-flash'],
        ['opencode-go/muse-spark-1.3-contributor'],
      ]);
    });
    expect(await screen.findByRole('button', { name: '즐겨찾기에서 제거' })).toBeInTheDocument();
  });
});
