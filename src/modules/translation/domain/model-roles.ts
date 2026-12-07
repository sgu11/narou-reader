export function expandModelRoles({
  worker,
  reviewer,
  system,
}: {
  worker: string;
  reviewer: string;
  system: string;
}) {
  return {
    translate: worker,
    title: system,
    summary: system,
    extraction: system,
    compare: reviewer,
    bootstrap: reviewer,
  };
}

export function readModelRoles(input: {
  modelName?: string;
  workloadOverrides?: Partial<Record<string, string>>;
  workloadDefaults?: Partial<Record<string, string>>;
}) {
  const overrides = input.workloadOverrides ?? {};
  const defaults = input.workloadDefaults ?? {};
  const worker = overrides.translate || input.modelName || defaults.translate || '';
  const reviewer = overrides.compare || overrides.bootstrap || defaults.compare || worker;
  const system = overrides.title || defaults.title || worker;
  return { worker, reviewer, system };
}
