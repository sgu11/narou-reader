// Routes without response_format can emit JSON inside Markdown fences.
export function stripMarkdownJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json|JSON)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/);
  return match ? match[1].trim() : trimmed;
}

export function parseStrictJsonResponse(raw: string): unknown {
  return JSON.parse(stripMarkdownJsonFence(raw));
}
