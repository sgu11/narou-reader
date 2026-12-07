import {
  MQM_SEVERITY_PENALTIES,
  type MqmAnnotation,
  type MqmBlindBatch,
  type MqmIssue,
  type MqmReviewer,
  validateMqmCompleteAnnotationCoverage,
} from "./mqm";

export const MQM_REVIEWER_CALIBRATION_VERSION = "mqm-reviewer-calibration-v1" as const;

export interface MqmReviewerAlignmentMetrics {
  rowsCompared: number;
  exactDecisionMatches: number;
  exactDecisionAgreement: number;
  issueTruePositives: number;
  issueFalsePositives: number;
  issueFalseNegatives: number;
  issuePrecision: number | null;
  issueRecall: number | null;
  issueF1: number | null;
  humanCriticalIssues: number;
  matchedCriticalIssues: number;
  criticalIssueRecall: number | null;
  sharedComparativeRanks: number;
  matchingComparativeRanks: number;
  comparativeRankAgreement: number | null;
  humanPenalty: number;
  candidatePenalty: number;
  meanAbsolutePenaltyDifference: number;
}

export interface MqmReviewerCalibrationCandidate {
  annotatorId: string;
  reviewer: Extract<MqmReviewer, { kind: "llm" }>;
  metrics: MqmReviewerAlignmentMetrics;
}

export interface MqmReviewerCalibrationReport {
  schemaVersion: typeof MQM_REVIEWER_CALIBRATION_VERSION;
  batchId: string;
  roundId: string;
  holdout: boolean;
  generatedAt: string;
  humanAnnotatorId: string;
  candidates: MqmReviewerCalibrationCandidate[];
  provisionalBestAnnotatorId: string | null;
  selectionStatus: "training-round" | "holdout-round-needs-replication";
}

export function buildMqmReviewerCalibrationReport(input: {
  batch: Pick<MqmBlindBatch, "manifest" | "items">;
  annotations: MqmAnnotation[];
  roundId: string;
  holdout: boolean;
  generatedAt?: string;
}): MqmReviewerCalibrationReport {
  const roundId = input.roundId.trim();
  if (!roundId) throw new Error("MQM reviewer calibration requires a roundId");

  const humanPanels = groupByAnnotator(
    input.annotations.filter((annotation) => annotation.reviewer.kind === "human"),
  );
  if (humanPanels.size !== 1) {
    throw new Error("MQM reviewer calibration requires exactly one complete human panel");
  }
  const [humanAnnotatorId, humanRows] = [...humanPanels.entries()][0]!;
  validateMqmCompleteAnnotationCoverage(humanRows, input.batch);

  const llmPanels = groupByAnnotator(
    input.annotations.filter((annotation) => annotation.reviewer.kind === "llm"),
  );
  if (llmPanels.size === 0) {
    throw new Error("MQM reviewer calibration requires at least one complete LLM panel");
  }
  const candidates = [...llmPanels.entries()].map(([annotatorId, rows]) => {
    validateMqmCompleteAnnotationCoverage(rows, input.batch);
    const reviewer = consistentLlmReviewer(rows, annotatorId);
    return {
      annotatorId,
      reviewer,
      metrics: comparePanels(humanRows, rows),
    };
  }).sort(compareCandidates);

  return {
    schemaVersion: MQM_REVIEWER_CALIBRATION_VERSION,
    batchId: input.batch.manifest.batchId,
    roundId,
    holdout: input.holdout,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    humanAnnotatorId,
    candidates,
    provisionalBestAnnotatorId: candidates[0]?.annotatorId ?? null,
    selectionStatus: input.holdout ? "holdout-round-needs-replication" : "training-round",
  };
}

function comparePanels(
  humanRows: MqmAnnotation[],
  candidateRows: MqmAnnotation[],
): MqmReviewerAlignmentMetrics {
  const candidateByKey = new Map(candidateRows.map((row) => [annotationKey(row), row]));
  let exactDecisionMatches = 0;
  let issueTruePositives = 0;
  let issueFalsePositives = 0;
  let issueFalseNegatives = 0;
  let humanCriticalIssues = 0;
  let matchedCriticalIssues = 0;
  let sharedComparativeRanks = 0;
  let matchingComparativeRanks = 0;
  let humanPenalty = 0;
  let candidatePenalty = 0;
  let absolutePenaltyDifference = 0;

  for (const human of humanRows) {
    const candidate = candidateByKey.get(annotationKey(human));
    if (!candidate) throw new Error(`MQM LLM panel is missing ${human.annotationId}`);
    const humanIssues = human.issues.map(issueKey);
    const candidateIssues = candidate.issues.map(issueKey);
    const matches = multisetOverlap(humanIssues, candidateIssues);
    issueTruePositives += matches;
    issueFalseNegatives += humanIssues.length - matches;
    issueFalsePositives += candidateIssues.length - matches;
    const humanCritical = human.issues.filter((issue) => issue.severity === "critical").map(issueKey);
    humanCriticalIssues += humanCritical.length;
    matchedCriticalIssues += multisetOverlap(humanCritical, candidateIssues);
    if (
      sameStringMultiset(humanIssues, candidateIssues)
      && human.comparativeRank === candidate.comparativeRank
    ) exactDecisionMatches += 1;
    if (human.comparativeRank !== undefined && candidate.comparativeRank !== undefined) {
      sharedComparativeRanks += 1;
      if (human.comparativeRank === candidate.comparativeRank) matchingComparativeRanks += 1;
    }
    const humanRowPenalty = penalty(human.issues);
    const candidateRowPenalty = penalty(candidate.issues);
    humanPenalty += humanRowPenalty;
    candidatePenalty += candidateRowPenalty;
    absolutePenaltyDifference += Math.abs(humanRowPenalty - candidateRowPenalty);
  }

  const issuePrecision = ratio(issueTruePositives, issueTruePositives + issueFalsePositives);
  const issueRecall = ratio(issueTruePositives, issueTruePositives + issueFalseNegatives);
  return {
    rowsCompared: humanRows.length,
    exactDecisionMatches,
    exactDecisionAgreement: exactDecisionMatches / humanRows.length,
    issueTruePositives,
    issueFalsePositives,
    issueFalseNegatives,
    issuePrecision,
    issueRecall,
    issueF1: issuePrecision == null || issueRecall == null || issuePrecision + issueRecall === 0
      ? null
      : (2 * issuePrecision * issueRecall) / (issuePrecision + issueRecall),
    humanCriticalIssues,
    matchedCriticalIssues,
    criticalIssueRecall: ratio(matchedCriticalIssues, humanCriticalIssues),
    sharedComparativeRanks,
    matchingComparativeRanks,
    comparativeRankAgreement: ratio(matchingComparativeRanks, sharedComparativeRanks),
    humanPenalty,
    candidatePenalty,
    meanAbsolutePenaltyDifference: absolutePenaltyDifference / humanRows.length,
  };
}

function groupByAnnotator(rows: MqmAnnotation[]): Map<string, MqmAnnotation[]> {
  const grouped = new Map<string, MqmAnnotation[]>();
  for (const row of rows) grouped.set(row.annotatorId, [...(grouped.get(row.annotatorId) ?? []), row]);
  return grouped;
}

function consistentLlmReviewer(
  rows: MqmAnnotation[],
  annotatorId: string,
): Extract<MqmReviewer, { kind: "llm" }> {
  const reviewers = rows.map((row) => row.reviewer).filter((reviewer) => reviewer.kind === "llm");
  const first = reviewers[0];
  if (!first || reviewers.some((reviewer) => JSON.stringify(reviewer) !== JSON.stringify(first))) {
    throw new Error(`MQM LLM panel ${annotatorId} has inconsistent reviewer provenance`);
  }
  return first;
}

function compareCandidates(
  left: MqmReviewerCalibrationCandidate,
  right: MqmReviewerCalibrationCandidate,
): number {
  return nullableScore(right.metrics.criticalIssueRecall) - nullableScore(left.metrics.criticalIssueRecall)
    || nullableScore(right.metrics.issueF1) - nullableScore(left.metrics.issueF1)
    || right.metrics.exactDecisionAgreement - left.metrics.exactDecisionAgreement
    || left.metrics.meanAbsolutePenaltyDifference - right.metrics.meanAbsolutePenaltyDifference
    || left.annotatorId.localeCompare(right.annotatorId);
}

function nullableScore(value: number | null): number {
  return value ?? -1;
}

function annotationKey(row: MqmAnnotation): string {
  return `${row.batchId}\u0000${row.segmentId}\u0000${row.systemLabel}`;
}

function issueKey(issue: MqmIssue): string {
  return JSON.stringify({
    category: issue.category,
    subcategory: issue.subcategory,
    severity: issue.severity,
    sourceSpan: issue.sourceSpan ?? null,
    targetSpan: issue.targetSpan ?? null,
  });
}

function multisetOverlap(left: string[], right: string[]): number {
  const remaining = [...right];
  let matches = 0;
  for (const value of left) {
    const index = remaining.indexOf(value);
    if (index < 0) continue;
    matches += 1;
    remaining.splice(index, 1);
  }
  return matches;
}

function sameStringMultiset(left: string[], right: string[]): boolean {
  return left.length === right.length && multisetOverlap(left, right) === left.length;
}

function penalty(issues: MqmIssue[]): number {
  if (issues.length === 0) return MQM_SEVERITY_PENALTIES.pass;
  return issues.reduce((total, issue) => total + MQM_SEVERITY_PENALTIES[issue.severity], 0);
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}
