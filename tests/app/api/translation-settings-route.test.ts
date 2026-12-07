import { vi } from 'vitest';
import { NextRequest } from 'next/server';
import { env } from '@/lib/env';
import { describe, expect, it } from 'vitest';
import {
  PUT,
  parseWorkloadOverridesForUpdate,
  sanitizeWorkloadOverrides,
} from '@/app/api/translation-settings/route';

describe('translation settings workload override validation', () => {
  it('keeps only non-empty supported workload string choices', () => {
    expect(
      sanitizeWorkloadOverrides({
        translate: ' openai/gpt-5.2-mini ',
        unknown: 'ignored',
        summary: '',
      })
    ).toEqual({ translate: 'openai/gpt-5.2-mini' });
  });

  it('does not treat arrays or primitive JSON as a workload profile', () => {
    expect(sanitizeWorkloadOverrides(['openai/gpt-5.2-mini'])).toBeNull();
    expect(sanitizeWorkloadOverrides('openai/gpt-5.2-mini')).toBeNull();
  });

  it('rejects malformed request objects instead of silently clearing overrides', () => {
    expect(parseWorkloadOverridesForUpdate({ translate: 42 })).toMatchObject({
      ok: false,
      error: expect.stringContaining('translate'),
    });
    expect(parseWorkloadOverridesForUpdate({ unknown: 'model' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('Unknown'),
    });
    expect(parseWorkloadOverridesForUpdate({ summary: '' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('non-empty'),
    });
  });

  it('allows an explicit null reset or a strict supported-key map', () => {
    expect(parseWorkloadOverridesForUpdate(null)).toEqual({ ok: true, value: null });
    expect(parseWorkloadOverridesForUpdate({ translate: ' openai/gpt-5.2-mini ' })).toEqual({
      ok: true,
      value: { translate: 'openai/gpt-5.2-mini' },
    });
  });
});

describe('translation settings instance provider', () => {
  it.each(['auto', 'openrouter', 'deepseek-native', 'unknown'])(
    'rejects a provider override (%s)',
    async (provider) => {
      const response = await PUT(
        new NextRequest('http://localhost/api/translation-settings', {
          method: 'PUT',
          body: JSON.stringify({ provider }),
        })
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: `Only ${env.TRANSLATION_PROVIDER} is available on this instance`,
      });
    }
  );
});

vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
