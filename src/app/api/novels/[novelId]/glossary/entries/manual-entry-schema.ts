import { z } from 'zod';
import { glossaryEntryImportSchema } from '@/modules/translation/api/schemas';
import { MAX_GLOSSARY_ENTRY_NOTES_CHARS } from '../limits';

export const manualGlossaryEntrySchema = glossaryEntryImportSchema.extend({
  notes: z.string().trim().max(MAX_GLOSSARY_ENTRY_NOTES_CHARS).optional(),
});
