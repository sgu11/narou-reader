import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import {
  benchmarkArtifactToMqmCandidates,
  buildMqmAnnotationTemplate,
  buildMqmBlindBatch,
  parseMqmAnnotationCsv,
  parseMqmAnnotationsJsonl,
  parseMqmBatchJsonl,
  parseMqmEpisodeCandidates,
  scoreMqmAnnotations,
  serializeMqmAnnotationCsv,
  serializeMqmAnnotationsJsonl,
  serializeMqmBatchJsonl,
  validateMqmAcceptanceAnnotationCoverage,
  validateMqmAnnotationsAgainstBatch,
} from "../src/modules/translation/application/mqm";

type Command = "prepare" | "validate" | "import" | "score";
type EvaluationMode = "acceptance" | "pilot";

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function requiredArg(name: string): string {
  const value = argValue(name)?.trim();
  if (!value) throw new Error(`Missing required argument: ${name}`);
  return value;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function evaluationMode(): EvaluationMode {
  return hasFlag("--pilot") ? "pilot" : "acceptance";
}

function command(): Command | undefined {
  const value = process.argv[2];
  return value === "prepare" || value === "validate" || value === "import" || value === "score"
    ? value
    : undefined;
}

function printUsage(): void {
  console.log(`Usage:
  pnpm mqm:prepare -- --input benchmark.json --batch-id <id> --blind-seed <seed> --out batch.jsonl --mapping-out private-map.json --template-out annotations.csv [--annotator-id <id>] [--pilot]
  pnpm mqm:validate -- --input annotations.csv --batch batch.jsonl [--format csv|jsonl] [--annotator-id <id>] [--pilot]
  pnpm mqm:import -- --input annotations.csv --batch batch.jsonl --out annotations.jsonl [--annotator-id <id>] [--pilot]
  pnpm mqm:score -- --input annotations.jsonl --batch batch.jsonl --out summary.json [--pilot]

Default mode is acceptance: a versioned benchmark artifact and one complete human reviewer panel are required.
Additional independent reviewers and adjudication are optional. --pilot permits incomplete calibration work only; its batch, console output, and score JSON are labeled PILOT ONLY — non-acceptance.
`);
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeText(path: string, content: string, mode = 0o644): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, { encoding: "utf8", mode });
}

// Node applies writeFile mode only on creation. Tighten permissions on existing maps too.
async function writePrivateText(path: string, content: string): Promise<void> {
  await writeText(path, content, 0o600);
  await chmod(path, 0o600);
}

function candidatesFromArtifact(value: unknown, mode: EvaluationMode) {
  if (Array.isArray(value)) {
    if (mode === "acceptance") {
      throw new Error("MQM acceptance prepare requires a versioned translation benchmark artifact; use --pilot for ad hoc calibration candidates");
    }
    return parseMqmEpisodeCandidates(value);
  }
  if (!value || typeof value !== "object") {
    throw new Error("MQM prepare input must be a benchmark artifact, { candidates }, or candidate array");
  }
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.candidates)) {
    if (mode === "acceptance") {
      throw new Error("MQM acceptance prepare requires a versioned translation benchmark artifact; use --pilot for ad hoc calibration candidates");
    }
    return parseMqmEpisodeCandidates(record.candidates);
  }
  if (record.manifest && Array.isArray(record.results)) {
    return parseMqmEpisodeCandidates(benchmarkArtifactToMqmCandidates(record, { mode }));
  }
  throw new Error("MQM prepare input does not contain candidates or a benchmark manifest/results artifact");
}

function annotationFormat(inputPath: string): "csv" | "jsonl" {
  const explicit = argValue("--format");
  if (explicit === "csv" || explicit === "jsonl") return explicit;
  return extname(inputPath).toLowerCase() === ".csv" ? "csv" : "jsonl";
}

async function readAndValidateAnnotations(
  inputPath: string,
  options: { mode: EvaluationMode; requireScorablePilot?: boolean },
) {
  const batchPath = requiredArg("--batch");
  const input = await readFile(inputPath, "utf8");
  const batch = parseMqmBatchJsonl(await readFile(batchPath, "utf8"));
  const annotations = annotationFormat(inputPath) === "csv"
    ? parseMqmAnnotationCsv(input, { defaultAnnotatorId: argValue("--annotator-id") })
    : parseMqmAnnotationsJsonl(input);
  validateMqmAnnotationsAgainstBatch(annotations, batch);
  if (options.mode === "acceptance") {
    if (batch.manifest.evaluationMode !== "acceptance" || !batch.manifest.benchmarkEvidence) {
      throw new Error("MQM acceptance requires a benchmark-evidenced acceptance batch; use --pilot for calibration output");
    }
    validateMqmAcceptanceAnnotationCoverage(annotations, batch);
  } else if (options.requireScorablePilot && annotations.some((annotation) => annotation.status === "draft")) {
    throw new Error("MQM pilot score/import refuses draft rows; submit completed rows or keep the worksheet in validate --pilot mode");
  }
  return { annotations, batch };
}

async function runPrepare(): Promise<void> {
  const mode = evaluationMode();
  const candidates = candidatesFromArtifact(await readJson(requiredArg("--input")), mode);
  const batch = buildMqmBlindBatch({
    batchId: requiredArg("--batch-id"),
    blindSeed: requiredArg("--blind-seed"),
    candidates,
    evaluationMode: mode,
  });
  const outPath = requiredArg("--out");
  const mappingPath = requiredArg("--mapping-out");
  const templatePath = requiredArg("--template-out");
  await writeText(outPath, serializeMqmBatchJsonl(batch));
  await writePrivateText(mappingPath, `${JSON.stringify({
    schemaVersion: batch.manifest.schemaVersion,
    batchId: batch.manifest.batchId,
    evaluationMode: batch.manifest.evaluationMode,
    privateLabelMap: batch.privateLabelMap,
    benchmarkEvidence: batch.privateBenchmarkEvidence,
  }, null, 2)}\n`);
  await writeText(
    templatePath,
    serializeMqmAnnotationCsv(buildMqmAnnotationTemplate(batch, argValue("--annotator-id") ?? "")),
  );
  console.log(`[mqm] ${mode === "pilot" ? "PILOT ONLY — non-acceptance" : "acceptance"} batch prepared: ${batch.manifest.itemCount} blinded segments across ${batch.manifest.systemCount} systems`);
  console.log(`[mqm] public batch: ${outPath}`);
  console.log(`[mqm] public template: ${templatePath}`);
  console.log(`[mqm] private label map written with mode 0600: ${mappingPath}`);
}

async function runValidate(): Promise<void> {
  const mode = evaluationMode();
  const inputPath = requiredArg("--input");
  const { annotations } = await readAndValidateAnnotations(inputPath, {
    mode,
  });
  console.log(`[mqm] ${mode === "pilot" ? "PILOT ONLY — non-acceptance" : "acceptance"} validation passed for ${annotations.length} annotation rows`);
}

async function runImport(): Promise<void> {
  const mode = evaluationMode();
  const inputPath = requiredArg("--input");
  if (annotationFormat(inputPath) !== "csv") {
    throw new Error("mqm import accepts CSV input; use mqm validate for JSONL");
  }
  const { annotations } = await readAndValidateAnnotations(inputPath, {
    mode,
    requireScorablePilot: mode === "pilot",
  });
  const outPath = requiredArg("--out");
  await writeText(outPath, serializeMqmAnnotationsJsonl(annotations));
  console.log(`[mqm] ${mode === "pilot" ? "PILOT ONLY — non-acceptance" : "acceptance"} import wrote ${annotations.length} annotation rows: ${outPath}`);
}

async function runScore(): Promise<void> {
  const mode = evaluationMode();
  const inputPath = requiredArg("--input");
  if (annotationFormat(inputPath) !== "jsonl") {
    throw new Error("mqm score accepts annotation JSONL; run mqm import first");
  }
  const { annotations } = await readAndValidateAnnotations(inputPath, {
    mode,
    requireScorablePilot: mode === "pilot",
  });
  const outPath = requiredArg("--out");
  const scoredAnnotations = mode === "acceptance"
    ? annotations.filter((annotation) => annotation.reviewer.kind === "human")
    : annotations;
  const summary = scoreMqmAnnotations(scoredAnnotations);
  await writeText(outPath, `${JSON.stringify({
    evaluationMode: mode,
    acceptanceEligible: mode === "acceptance",
    ...(mode === "pilot" ? {
      notice: "PILOT ONLY — non-acceptance calibration output; incomplete coverage is not a release gate.",
    } : {}),
    summary,
  }, null, 2)}\n`);
  console.log(`[mqm] ${mode === "pilot" ? "PILOT ONLY — non-acceptance" : "acceptance"} score wrote ${annotations.length} annotation rows: ${outPath}`);
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printUsage();
    return;
  }
  const selected = command();
  if (!selected) {
    printUsage();
    process.exitCode = 1;
    return;
  }
  if (selected === "prepare") return runPrepare();
  if (selected === "validate") return runValidate();
  if (selected === "import") return runImport();
  return runScore();
}

main().catch((error) => {
  console.error(`[mqm] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
