import {
  buildResidueRepair,
  inspectResidue,
  type EditionText,
  type ResidueFinding,
  type ResidueRepairRejection,
} from '../domain/script-residue';
import { normalizeNewlines } from '../domain/line-structure';
import type { TranslationResult } from '../domain/provider';
import type { GlossaryCheckTerm } from '../domain/glossary-matching';

type RepairRequest = NonNullable<ReturnType<typeof buildResidueRepair>>['request'];
type RepairPass = (request: RepairRequest) => Promise<TranslationResult | null>;

function planBatches(source: EditionText, draft: EditionText, findings: ResidueFinding[]) {
  const sourceLines = Object.fromEntries(
    Object.entries(source).map(([key, text]) => [key, normalizeNewlines(text ?? '').split('\n')])
  );
  const draftLines = Object.fromEntries(
    Object.entries(draft).map(([key, text]) => [key, normalizeNewlines(text ?? '').split('\n')])
  );
  const batches: ResidueFinding[][] = [];
  let batch: ResidueFinding[] = [];
  let size = 0;
  for (const finding of findings) {
    const { section, line } = finding;
    const chars = sourceLines[section][line - 1].length + draftLines[section][line - 1].length;
    if (chars > 12_000) continue;
    if (batch.length >= 8 || size + chars > 12_000) {
      batches.push(batch);
      if (batches.length === 4) return batches;
      batch = [];
      size = 0;
    }
    batch.push(finding);
    size += chars;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export async function repairScriptResidue(
  source: EditionText,
  draft: EditionText,
  worker: RepairPass,
  reviewer?: RepairPass,
  {
    guarded,
    confirmedTerms,
    contextualReview = false,
  }: {
    guarded: boolean;
    confirmedTerms: readonly GlossaryCheckTerm[];
    contextualReview?: boolean;
  } = { guarded: false, confirmedTerms: [] }
) {
  let edition = draft;
  let report = inspectResidue(source, edition);
  const lines = report.findings.length;
  let attempted = false;
  let reviewerAttempted = false;
  let phraseFallback: { adoptedLines: number } | undefined;
  let reviewMetadata: { adoptedLines: number } | undefined;
  const rejections: Array<ResidueRepairRejection & { pass: 'fragment' | 'phrase' | 'review' }> = [];
  const lineKey = ({ section, line }: ResidueFinding) => section + ':' + line;
  const reviewKeys = new Set(
    inspectResidue(source, draft, { scope: 'review' }).findings.map(lineKey)
  );
  const fragmentFindings = () =>
    report.findings.filter((finding) => !reviewKeys.has(lineKey(finding)));

  const apply = async (
    pass: RepairPass,
    plan: NonNullable<ReturnType<typeof buildResidueRepair>>,
    kind: 'fragment' | 'phrase' | 'review' = 'fragment'
  ) => {
    attempted = true;
    if (pass === reviewer) reviewerAttempted = true;
    const response = await pass(plan.request);
    if (!response) return;
    const revised = plan.apply(response.translatedText, response.finishReason, (rejection) => {
      if (rejections.length < 64) rejections.push({ ...rejection, pass: kind });
    });
    if (!revised?.body) return;
    const inspected = inspectResidue(source, revised);
    if (inspected.findings.length < report.findings.length) {
      edition = revised;
      report = inspected;
    }
  };

  const applyReview = async (findings: ResidueFinding[]) => {
    const plan = buildResidueRepair(source, edition, { findings, confirmedTerms, mode: 'review' });
    if (!plan) return;
    const before = report.findings.length;
    await apply(reviewer ?? worker, plan, 'review');
    reviewMetadata = {
      adoptedLines: (reviewMetadata?.adoptedLines ?? 0) + before - report.findings.length,
    };
  };

  if (contextualReview) {
    if (report.reason !== 'alignment')
      for (const findings of planBatches(source, edition, report.findings))
        await applyReview(findings);
  } else if (guarded && report.reason !== 'alignment') {
    for (const findings of planBatches(source, edition, fragmentFindings())) {
      const plan = buildResidueRepair(source, edition, {
        findings,
        confirmedTerms,
      });
      if (plan) await apply(worker, plan);
    }
    if (reviewer && report.findings.length) {
      const [findings = []] = planBatches(source, edition, fragmentFindings());
      const plan = buildResidueRepair(source, edition, {
        findings,
        confirmedTerms,
      });
      if (plan) await apply(reviewer, plan);
    }
  } else if (!guarded) {
    for (const pass of reviewer ? [worker, reviewer] : [worker]) {
      if (!report.repairable) break;
      const plan = buildResidueRepair(
        source,
        edition,
        reviewKeys.size ? { findings: fragmentFindings(), confirmedTerms } : undefined
      );
      if (!plan) break;
      await apply(pass, plan);
    }
  }

  if (!contextualReview && report.findings.length && report.reason !== 'alignment') {
    const eligible = inspectResidue(source, edition, { scope: 'phrase' }).findings;
    const [findings = []] = planBatches(source, edition, eligible);
    const plan = buildResidueRepair(source, edition, {
      findings,
      confirmedTerms,
      mode: 'phrase',
    });
    if (plan) {
      const before = report.findings.length;
      await apply(reviewer ?? worker, plan, 'phrase');
      phraseFallback = { adoptedLines: before - report.findings.length };
    }
  }

  if (!contextualReview && report.findings.length && report.reason !== 'alignment') {
    const eligible = inspectResidue(source, edition, { scope: 'review' }).findings;
    const [findings = []] = planBatches(source, edition, eligible);
    await applyReview(findings);
  }

  return {
    edition,
    findings: report.findings,
    metadata: {
      attempted,
      adopted: edition !== draft,
      lines,
      remainingLines: report.findings.length,
      reviewerAttempted,
      ...(phraseFallback && { phraseFallback }),
      ...(reviewMetadata && { contextualReview: reviewMetadata }),
      ...(rejections.length && { rejections }),
    },
  };
}
