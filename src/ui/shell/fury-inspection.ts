import { inspectionItemRow, inspectionGroup } from "./inspection-rows.js";
import { getFileIcon, getFileIconColor } from "../icons.js";
import { stripVTControlCharacters } from "node:util";
import { compareFuryRevisions, previousFuryRevision, type FuryPlan, type listFuryPlanInspections } from "../../domain/orchestration/index.js";
import { characterWidth } from "../render.js";
import type { ControlShellState } from "../state.js";
import type { ShellInspectionRow, WorkspaceShellModel } from "./data.js";
import type { InspectionContent } from "./task-local-inspection.js";

export type FuryPlanInspection = Awaited<ReturnType<typeof listFuryPlanInspections>>[number];

export function taskFuryPlans(model: WorkspaceShellModel, taskId: string | null) {
  if (!model.furyPlansEnabled) return [];
  return (model.furyPlanRecords ?? []).filter(record => record.plan.rootTaskId === taskId);
}

export function inspectedFury(model: WorkspaceShellModel, state: ControlShellState) {
  return taskFuryPlans(model, state.selectedTaskId).find(record => record.plan.id === state.furyInspection?.planId);
}

export function furyInspectionRows(records: FuryPlanInspection[], state: ControlShellState): ShellInspectionRow[] {
  const current = records.find(record => record.plan.id === state.furyInspection?.planId);
  if (!current) return [];
  const selectedId = current.status === "approved" && state.furyInspection?.row === "approve"
    ? "approved" : state.furyInspection?.row ?? null;
  const row = (id: string, text: string): ShellInspectionRow =>
    inspectionItemRow(id, [{ text: clean(text) }], selectedId, state.focusedRegion === "inspector");
  const filename = savedFuryFileContent(current.plan, undefined).title;
  const iconColor = getFileIconColor(filename);
  const yamlRow = inspectionItemRow("yaml", [
    { text: getFileIcon(filename), ...(iconColor ? { style: { fg: iconColor } } : {}) },
    { text: filename },
  ], selectedId, state.focusedRegion === "inspector");
  const status = current.status === "approved" ? "Approved · waiting to start"
    : current.status === "pending" ? "Plan ready for review"
    : current.status === "superseded" ? "Replaced · select new revision"
    : `Run: ${current.status.slice(4).replaceAll("_", " ")}`;
  return [
    { id: "heading", text: "PLAN", muted: true },
    { id: "plan-name", text: clean(current.plan.name) },
    { id: "status", text: status },
    ...inspectionGroup("plans", "OTHER PLANS",
      records.filter(record => record !== current && record.status !== "superseded").map(record =>
        row(`plan:${record.plan.id}`, `${record.plan.name} · ${record.status}`))),
    ...inspectionGroup("documents", "DOCUMENTS", [
      row("diagram", "Diagram"), yamlRow, row("scope", "Resolved scope"),
      ...(priorInspectedRevision(records, current) ? [row("revision", "What changed")] : []),
    ]),
    ...inspectionGroup("steps", "STEPS", current.plan.steps.map(step => row(`step:${step.id}`, step.id))),
    ...inspectionGroup("actions", "ACTIONS", current.status === "pending"
      ? [row("approve", "Approve plan")]
      : current.status === "approved" ? [row("approved", "✓ Plan approved")] : []),
  ];
}

export function isFurySelectable(id: string): boolean {
  return ["diagram", "yaml", "scope", "revision", "approve"].includes(id) || id.startsWith("step:") || id.startsWith("plan:");
}

export function priorInspectedRevision(records: readonly FuryPlanInspection[], current: FuryPlanInspection) {
  return previousFuryRevision(current.plan, records.map(record => record.plan));
}

export function furyDocumentLines(record: FuryPlanInspection, document: string, previous?: FuryPlan): string[] {
  const { plan } = record;
  if (document === "revision") {
    if (!previous) return ["No previous revision for this plan."];
    const changes = compareFuryRevisions(previous, plan);
    return wrapped([
      "Changes from previous revision", "",
      `Previous: ${previous.name} (${previous.planHash.slice(0, 8)})`,
      `Current:  ${plan.name} (${plan.planHash.slice(0, 8)})`, "",
      ...(changes.length ? changes.flatMap(change => [
        change.label,
        ...(change.before !== undefined ? [`  Before: ${change.before}`, `  After:  ${change.after}`] : []), "",
      ]) : ["No changes to resolved scope."]),
    ]);
  }
  if (document === "diagram") {
    const fork = simpleFork(record);
    const ids = new Map(plan.steps.map((step, index) => [step.id, index + 1]));
    return wrapped([
      plan.name, `Up to ${plan.limits.maxConcurrency} workers in parallel`, "",
      ...(fork ?? plan.waves.flatMap((wave, i) => [
        `WAVE ${i + 1}`,
        ...wave.flatMap(id => {
          const step = plan.steps.find(item => item.id === id);
          if (!step) return [];
          return [
            `[${ids.get(id)}] ${id}`,
            `    ${step.review ? "Human checkpoint" : step.runner ?? "Existing agent"}`,
            ...(step.needs.length ? [`    ↑ from ${step.needs.map(parent => `[${ids.get(parent)}]`).join(" ")}`] : []),
          ];
        }),
        "",
      ])),
    ]);
  }
  const steps = document.startsWith("step:") ? plan.steps.filter(step => step.id === document.slice(5)) : plan.steps;
  return wrapped([
    ...(document === "scope" ? [
      plan.name, `Root task: ${plan.rootTaskId}`, `Definition: ${plan.sourceFile}`,
      `Limits: ${plan.limits.maxTasks} tasks, ${plan.limits.maxConcurrency} parallel, ${plan.limits.timeoutMs / 1000}s`,
      `Inputs: ${JSON.stringify(plan.inputs)}`, `Plan: ${plan.id}`, `Hash: ${plan.planHash}`, "",
    ] : []),
    ...steps.flatMap(step => [
      step.id, `Depends on: ${step.needs.join(", ") || "none"}`,
      ...(step.review ? [
        "Human checkpoint", step.review.title, step.review.summary,
        `Feedback target: ${step.review.feedbackTask ?? "none"}`,
        `Timeout: ${step.review.timeoutMs / 1000}s`,
      ] : [
        `Runner: ${step.runner ?? "Existing agent"}`, `Target: ${JSON.stringify(step.target)}`,
        "Worker instructions", step.prompt ?? "",
        ...(step.outputSchema ? [`Output: ${JSON.stringify(step.outputSchema)}`] : []),
      ]), "",
    ]),
  ]);
}

export function savedFuryFileContent(plan: FuryPlan, source: string | null | undefined): InspectionContent {
  const title = clean(plan.sourceFile).replaceAll("\n", " ").replaceAll("\t", " ").split("/").at(-1) || "Fury definition";
  return {
    path: title,
    title,
    status: source === undefined ? "empty" : source === null ? "error" : "ready",
    lines: source == null
      ? [source === undefined ? "Loading saved definition…" : "Saved definition is unavailable."]
      : source.split(/\r?\n/).map(line => clean(line).replaceAll("\t", "    ")),
    byteLength: source == null ? null : Buffer.byteLength(source),
  };
}

function simpleFork(record: FuryPlanInspection): string[] | null {
  const [left, right, join, ...tail] = record.plan.steps;
  if (!left || !right || !join || left.needs.length || right.needs.length ||
      join.needs.length !== 2 || !join.needs.includes(left.id) || !join.needs.includes(right.id) ||
      tail.some((step, i) => step.needs.length !== 1 || step.needs[0] !== record.plan.steps[i + 2]?.id) ||
      record.plan.steps.some(step => step.id.length > 16)) return null;
  const describe = (step: typeof left) => step.review ? "Human checkpoint" : step.runner ?? "Existing agent";
  const centered = (text: string) => " ".repeat(Math.max(0, 18 - Math.floor(text.length / 2))) + text;
  return [
    left.id.padEnd(23) + right.id,
    describe(left).padEnd(23) + describe(right),
    "       │                      │",
    "       └──────────┬───────────┘",
    ...[join, ...tail].flatMap((step, i) => [
      ...(i ? [centered("│")] : []), centered("▼"), centered(step.id), centered(describe(step)),
    ]),
  ];
}

function clean(text: string): string {
  return Array.from(stripVTControlCharacters(text), character => {
    const code = character.codePointAt(0)!;
    return (code < 32 && code !== 9 && code !== 10) || (code >= 127 && code <= 159) ? " " : character;
  }).join("");
}

function wrapped(lines: string[], width = 40): string[] {
  return lines.flatMap(text => clean(text).split("\n").flatMap(line => {
    const rows: string[] = [];
    let row = "";
    let used = 0;
    for (const character of line.replaceAll("\t", "    ")) {
      const size = characterWidth(character);
      if (used + size > width) {
        rows.push(row);
        row = "";
        used = 0;
      }
      row += character;
      used += size;
    }
    return [...rows, row];
  }));
}
