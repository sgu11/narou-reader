import { describe, expect, it } from 'vitest';
import {
  createProfileInputSchema,
  renameProfileInputSchema,
  selectProfileInputSchema,
} from '@/modules/identity/api/schemas';

describe('identity profile schemas', () => {
  it('accepts a valid rename payload and trims whitespace', () => {
    const result = renameProfileInputSchema.safeParse({
      displayName: '  Mom Reader  ',
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.displayName).toBe('Mom Reader');
    }
  });

  it('rejects a blank rename payload', () => {
    expect(renameProfileInputSchema.safeParse({ displayName: '   ' }).success).toBe(false);
  });

  it('accepts create and select payloads', () => {
    expect(createProfileInputSchema.safeParse({ displayName: 'Dad' }).success).toBe(true);
    expect(
      selectProfileInputSchema.safeParse({
        profileId: '550e8400-e29b-41d4-a716-446655440000',
      }).success
    ).toBe(true);
  });
});
