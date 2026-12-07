import type { FuryPlan } from "./runtime-types.js";
import type { FuryPlanStep } from "./types.js";

export interface FuryRevisionChange {
  label: string;
  before?: string;
  after?: string;
}

/** A predecessor is another immutable plan from the same task and source. */
export function previousFuryRevision(current: FuryPlan, plans: readonly FuryPlan[]): FuryPlan | undefined {
  return plans.filter(plan => plan.rootTaskId === current.rootTaskId &&
    plan.sourceFile === current.sourceFile && plan.createdAt < current.createdAt)
    .reduce<FuryPlan | undefined>((latest, candidate) =>
      !latest || latest.createdAt < candidate.createdAt ? candidate : latest, undefined);
}

export function compareFuryRevisions(previous: FuryPlan, current: FuryPlan): FuryRevisionChange[] {
  const changes: FuryRevisionChange[] = [];
  const compare = (label: string, before: unknown, after: unknown) => {
    if (canonical(before) !== canonical(after)) changes.push({ label, before: format(before), after: format(after) });
  };
  compare("Plan name", previous.name, current.name);
  for (const key of [...new Set([...Object.keys(previous.inputs), ...Object.keys(current.inputs)])].sort()) {
    compare(`Input: ${key}`, previous.inputs[key], current.inputs[key]);
  }
  compare("Task limit", previous.limits.maxTasks, current.limits.maxTasks);
  compare("Parallelism", previous.limits.maxConcurrency, current.limits.maxConcurrency);
  compare("Timeout (seconds)", previous.limits.timeoutMs / 1000, current.limits.timeoutMs / 1000);

  const previousSteps = new Map(previous.steps.map(step => [step.id, step]));
  const currentSteps = new Map(current.steps.map(step => [step.id, step]));
  for (const step of previous.steps) {
    if (!currentSteps.has(step.id)) changes.push({ label: `Removed step: ${step.id}` });
  }
  for (const step of current.steps) {
    const before = previousSteps.get(step.id);
    if (!before) {
      changes.push({ label: `Added step: ${step.id}` });
      continue;
    }
    const fields = (item: FuryPlanStep) => ({
      Kind: item.kind,
      Dependencies: [...item.needs].sort().join(", ") || "none",
      Runner: item.runner,
      Target: item.target,
      Instructions: item.prompt,
      "Output schema": item.outputSchema,
      "Human checkpoint": item.review,
    });
    const old = fields(before);
    const next = fields(step);
    for (const key of Object.keys(next) as (keyof typeof next)[]) {
      compare(`${step.id} · ${key}`, old[key], next[key]);
    }
  }
  const oldSharedOrder = previous.order.filter(id => currentSteps.has(id));
  const newSharedOrder = current.order.filter(id => previousSteps.has(id));
  compare("Order of retained steps", oldSharedOrder.join(", "), newSharedOrder.join(", "));
  return changes;
}

function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)));
  });
}

function format(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "—" : canonical(value) ?? "—";
}
