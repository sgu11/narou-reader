import { readFileSync } from 'node:fs';
import { ZodError } from 'zod';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import { EpisodeTranslationActiveError } from '@/modules/translation/application/publish-edited-editions';
import {
  reviewedRepairSchema,
  ReviewedRepairError,
  runReviewedRepair,
} from '@/modules/translation/application/reviewed-translation-repair';

async function main() {
  const [flag, digest, ...rest] = process.argv.slice(2);
  if (flag !== undefined && (flag !== '--apply' || !digest || rest.length))
    throw new ReviewedRepairError(
      'Usage: translation:repair-reviewed [--apply <digest>] < manifest.json'
    );
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    throw new ReviewedRepairError('Expected a valid JSON repair manifest on standard input.');
  }
  const input = reviewedRepairSchema.parse(document);
  const receipt = await runReviewedRepair(input, digest);
  process.stdout.write(JSON.stringify(receipt) + '\n', () => process.exit(0));
}

void main().catch((error: unknown) => {
  if (error instanceof ZodError)
    console.error(
      'Invalid repair manifest at ' + error.issues.map(({ path }) => path.join('.')).join(', ')
    );
  else if (
    error instanceof ReviewedRepairError ||
    error instanceof EpisodeTranslationActiveError ||
    error instanceof GlossarySessionActiveError
  )
    console.error(error.message);
  else
    console.error(
      'Reviewed repair failed (' + (error instanceof Error ? error.name : 'unknown') + ').'
    );
  process.exit(1);
});
