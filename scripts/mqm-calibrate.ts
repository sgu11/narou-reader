import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { buildMqmReviewerCalibrationReport } from "@/modules/translation/application/mqm-calibration";
import {
  parseMqmAnnotationsJsonl,
  parseMqmBatchJsonl,
} from "@/modules/translation/application/mqm";

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function argValues(name: string): string[] {
  return process.argv.flatMap((value, index) => value === name && process.argv[index + 1]
    ? [process.argv[index + 1]!]
    : []);
}

function requiredArg(name: string): string {
  const value = argValue(name)?.trim();
  if (!value) throw new Error(`Missing required argument: ${name}`);
  return value;
}

async function main() {
  if (process.argv.includes("--help")) {
    console.log("Usage: pnpm mqm:calibrate -- --batch batch.jsonl --human human.jsonl --candidate llm.jsonl [--candidate other.jsonl] --round-id <id> [--holdout] --out private-report.json");
    return;
  }
  const batchPath = requiredArg("--batch");
  const humanPath = requiredArg("--human");
  const candidatePaths = argValues("--candidate");
  if (candidatePaths.length === 0) throw new Error("At least one --candidate is required");
  const candidateNames = candidatePaths.map((path) => basename(path));
  if (new Set(candidateNames).size !== candidateNames.length) {
    throw new Error("Candidate panel filenames must be unique");
  }
  const outPath = requiredArg("--out");
  const [batchText, humanText, ...candidateTexts] = await Promise.all([
    readFile(batchPath, "utf8"),
    readFile(humanPath, "utf8"),
    ...candidatePaths.map((path) => readFile(path, "utf8")),
  ]);
  const report = buildMqmReviewerCalibrationReport({
    batch: parseMqmBatchJsonl(batchText),
    annotations: [
      ...parseMqmAnnotationsJsonl(humanText),
      ...candidateTexts.flatMap(parseMqmAnnotationsJsonl),
    ],
    roundId: requiredArg("--round-id"),
    holdout: process.argv.includes("--holdout"),
  });
  const output = {
    ...report,
    privateInputEvidence: {
      batchSha256: sha256(batchText),
      humanPanelSha256: sha256(humanText),
      candidatePanelSha256: Object.fromEntries(
        candidateNames.map((name, index) => [name, sha256(candidateTexts[index]!)]),
      ),
    },
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(output, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(outPath, 0o600);
  console.log(`[mqm-calibrate] private report written with mode 0600: ${outPath}`);
}

function sha256(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

main().catch((error) => {
  console.error(`[mqm-calibrate] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
