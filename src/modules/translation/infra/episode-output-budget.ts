export const MAX_INITIAL_EPISODE_OUTPUT_TOKENS = 65_536;

/**
 * Configuration sets a floor for the source-size estimate. A provider retry may raise the
 * initial budget.
 */
export function resolveEpisodeOutputTokenBudget(
  sourceChars: number,
  configuredMaxTokens: number,
): number {
  const safeSourceChars = Math.max(0, sourceChars);
  const adaptive = Math.min(
    Math.max(Math.ceil((safeSourceChars * 1.5) / 1.2) + 2048, 4096),
    MAX_INITIAL_EPISODE_OUTPUT_TOKENS,
  );
  const configuredFloor = Math.max(1, configuredMaxTokens);

  return Math.min(
    Math.max(adaptive, configuredFloor),
    MAX_INITIAL_EPISODE_OUTPUT_TOKENS,
  );
}
