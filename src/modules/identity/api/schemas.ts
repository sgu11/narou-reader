import { z } from 'zod';

export const createProfileInputSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  importGuestData: z.boolean().optional(),
});

export const renameProfileInputSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
});

export const selectProfileInputSchema = z.object({
  profileId: z.string().uuid(),
  importGuestData: z.boolean().optional(),
});

export const profileSummarySchema = z.object({
  id: z.string().uuid(),
  displayName: z.string(),
  createdAt: z.string().datetime(),
  isActive: z.boolean(),
});

export const profilesResponseSchema = z.object({
  activeProfileId: z.string().uuid().nullable(),
  profiles: z.array(profileSummarySchema),
});

export type CreateProfileInput = z.infer<typeof createProfileInputSchema>;
export type RenameProfileInput = z.infer<typeof renameProfileInputSchema>;
export type SelectProfileInput = z.infer<typeof selectProfileInputSchema>;
