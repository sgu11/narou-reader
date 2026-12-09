import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from '@tanstack/react-router';
import { AppShell } from '@v2/components/AppShell';
import { InspectorProvider } from '@v2/lib/inspector-store';
import { PrefsProvider } from '@v2/lib/prefs';
import { ApiError } from '@v2/lib/api';
import { LibraryPage } from '@v2/routes/LibraryPage';
import { ReaderEntry, ReaderPage } from '@v2/routes/ReaderPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) =>
        failureCount < 1 && (!(error instanceof ApiError) || error.status >= 500),
      staleTime: 20_000,
    },
  },
});

const rootRoute = createRootRoute({
  component: AppShell,
  notFoundComponent: () => (
    <section className="empty-state">
      <h1>페이지를 찾을 수 없습니다</h1>
      <a className="v2-btn-soft" href="/v2/">
        서재로 이동
      </a>
    </section>
  ),
});

const readerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reader/$episodeId',
  validateSearch: (
    search: Record<string, unknown>
  ): {
    primary?: string;
    review?: 'quality';
    section?: 'body' | 'preface' | 'afterword';
    line?: number;
  } => {
    const primary =
      typeof search.primary === 'string' && search.primary ? search.primary : undefined;
    if (search.review !== 'quality') return { primary };
    const line =
      typeof search.line === 'number' && Number.isSafeInteger(search.line) && search.line > 0
        ? search.line
        : undefined;
    const section =
      search.section === 'preface' || search.section === 'afterword' ? search.section : 'body';
    return { primary, review: 'quality', section: line ? section : undefined, line };
  },
  component: ReaderPage,
});

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: LibraryPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reader', component: ReaderEntry }),
  readerRoute,
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/workbench',
    component: lazyRouteComponent(() => import('@v2/routes/WorkbenchPage'), 'WorkbenchPage'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/novels/$novelId',
    validateSearch: (
      search: Record<string, unknown>
    ): { page?: number; episode?: string; tab?: 'glossary' | 'translation' } => ({
      page:
        typeof search.page === 'number' && Number.isSafeInteger(search.page) && search.page > 1
          ? search.page
          : undefined,
      episode: typeof search.episode === 'string' ? search.episode : undefined,
      tab: search.tab === 'glossary' || search.tab === 'translation' ? search.tab : undefined,
    }),
    component: lazyRouteComponent(() => import('@v2/routes/NovelDetailPage'), 'NovelDetailPage'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/ranking',
    component: lazyRouteComponent(() => import('@v2/routes/RankingPage'), 'RankingPage'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    component: lazyRouteComponent(() => import('@v2/routes/SettingsPage'), 'SettingsPage'),
  }),
]);

export const router = createRouter({ routeTree, basepath: '/v2', scrollRestoration: true });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <PrefsProvider>
        <InspectorProvider>
          <RouterProvider router={router} />
        </InspectorProvider>
      </PrefsProvider>
    </QueryClientProvider>
  );
}
