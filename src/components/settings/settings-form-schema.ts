import { z } from 'zod';

export const settingsFormSchema = z.object({
  adultContentEnabled: z.boolean(),
});

export type SettingsFormValues = z.infer<typeof settingsFormSchema>;
