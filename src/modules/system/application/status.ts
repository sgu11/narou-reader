import { readFileSync } from "node:fs";
import { getPublicJobStatus } from "../infra/status-queries";
import type { PublicSystemStatus } from "../domain/status";

type RevisionEnv = Partial<Record<string, string | undefined>>;

const REVISION_ENV_KEYS = [
  "APP_REVISION",
  "GIT_SHA",
  "SOURCE_VERSION",
  "NEXT_PUBLIC_APP_REVISION",
] as const;

let cachedRevisionFile: string | null | undefined;

function readRevisionFile(): string | null {
  if (cachedRevisionFile !== undefined) return cachedRevisionFile;
  try {
    cachedRevisionFile = readFileSync(".app-revision", "utf8").trim() || null;
  } catch {
    cachedRevisionFile = null;
  }
  return cachedRevisionFile;
}

export function resolveServedRevision(
  source: RevisionEnv = process.env,
  revisionFile: string | null = readRevisionFile(),
): string {
  let fallback: string | null = null;
  for (const key of REVISION_ENV_KEYS) {
    const value = source[key]?.trim();
    if (value && value !== "dev") return value.slice(0, 7);
    if (value) fallback = value;
  }
  if (revisionFile) return revisionFile.slice(0, 7);
  return fallback ?? "dev";
}

export async function getPublicSystemStatus(): Promise<PublicSystemStatus> {
  return {
    revision: resolveServedRevision(),
    jobs: await getPublicJobStatus(),
    generatedAt: new Date().toISOString(),
  };
}
