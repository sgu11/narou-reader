import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/v2/[[...path]]/route';

vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }));

const html = '<!doctype html><div id="root"></div>';
const request = new Request('http://localhost/v2');
const render = (path?: string[]) => GET(request, { params: Promise.resolve({ path }) });

describe('v2 SPA catch-all', () => {
  const readIndex = vi.mocked(readFile);

  beforeEach(() => {
    readIndex.mockReset().mockResolvedValue(html);
  });

  it.each([
    { name: 'root', path: undefined },
    { name: 'nested reader', path: ['reader', 'episode-id'] },
    { name: 'client slug containing a dot', path: ['library', 'edition.2'] },
  ])('serves the index for $name', async ({ path }) => {
    const response = await render(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(await response.text()).toBe(html);
    expect(readIndex).toHaveBeenCalledWith(join(process.cwd(), 'public/v2/index.html'), 'utf8');
  });

  it.each(['bundle.js', 'styles.css', 'bundle.js.map', 'cover.PNG', 'logo.svg', 'font.woff2'])(
    'returns 404 for a missing static asset %s',
    async (asset) => {
      expect((await render(['assets', asset])).status).toBe(404);
      expect(readIndex).not.toHaveBeenCalled();
    }
  );

  it('returns a text build hint when index.html is absent', async () => {
    readIndex.mockRejectedValue(Object.assign(new Error('missing file'), { code: 'ENOENT' }));
    const response = await render();
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toContain('pnpm v2:build');
  });

  it('propagates other filesystem errors', async () => {
    const error = Object.assign(new Error('unreadable index'), { code: 'EACCES' });
    readIndex.mockRejectedValue(error);
    await expect(render()).rejects.toBe(error);
  });
});
