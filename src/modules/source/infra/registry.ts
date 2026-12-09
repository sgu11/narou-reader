import type { SourceAdapter, SourceSite } from '../domain/source-adapter';
import { syosetuAdapter } from './syosetu-adapter';
import { nocturneAdapter } from './nocturne-adapter';
import { kakuyomuAdapter } from './kakuyomu-adapter';
import { alphapolisAdapter } from './alphapolis-adapter';
import { talesAdapter } from './tales-adapter';

const adapters: Partial<Record<SourceSite, SourceAdapter>> = {
  syosetu: syosetuAdapter,
  nocturne: nocturneAdapter,
  kakuyomu: kakuyomuAdapter,
  alphapolis: alphapolisAdapter,
  tales: talesAdapter,
};

export function getAdapter(site: SourceSite): SourceAdapter {
  const adapter = adapters[site];
  if (!adapter) {
    throw new Error(`Source adapter not implemented: ${site}`);
  }
  return adapter;
}

export function listEnabledSites(): SourceSite[] {
  return Object.keys(adapters) as SourceSite[];
}

export function parseInput(input: string): { site: SourceSite; id: string } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  for (const site of listEnabledSites()) {
    const adapter = adapters[site];
    const id = adapter?.matchUrl(trimmed);
    if (id) return { site, id };
  }

  for (const site of listEnabledSites()) {
    const adapter = adapters[site];
    const id = adapter?.matchBareId(trimmed);
    if (id) return { site, id };
  }

  return null;
}
