import { configService } from "../../domain/config/index.js";
import { listFuryPlanInspections, readFuryDefinition } from "../../domain/orchestration/index.js";
import { approvePlan } from "../../shell/fury-runtime.js";
import type { AppContext } from "../app-context.js";
import { applyErrorToast, reportRecoverableError, setSuccessToast } from "./sync.js";

export async function refreshPendingFuryPlans(ctx: AppContext, signal?: AbortSignal): Promise<void> {
  const enabled = configService.previews.isEnabled(ctx.config, "agentOrchestration");
  const records = enabled ? await listFuryPlanInspections(ctx.paths) : [];
  if (signal?.aborted) return;
  if (enabled === ctx.model.furyPlansEnabled && JSON.stringify(records) === JSON.stringify(ctx.model.furyPlanRecords ?? [])) return;
  const plans = records.filter(record => record.status === "pending").map(record => record.plan);
  const checkpoints = Math.max(0, (ctx.model.furyApprovalCount ?? 0) - (ctx.model.furyPendingPlans?.length ?? 0));
  ctx.model = { ...ctx.model, furyPlansEnabled: enabled, furyPlanRecords: records, furyPendingPlans: plans, furyApprovalCount: checkpoints + plans.length };
  ctx.render();
}

export async function openFuryYaml(ctx: AppContext, planId: string): Promise<void> {
  const plan = ctx.model.furyPlanRecords?.find(record => record.plan.id === planId)?.plan;
  if (!plan) return;
  try {
    const source = await readFuryDefinition(ctx.paths, plan.definitionHash);
    ctx.furyYaml.set(plan.definitionHash, source);
  } catch {
    ctx.furyYaml.set(plan.definitionHash, null);
  }
  if (ctx.state.shell.furyInspection?.planId === planId) ctx.render();
}

export async function approveInspectedFury(ctx: AppContext, planId: string): Promise<void> {
  const record = ctx.model.furyPlanRecords?.find(item => item.plan.id === planId);
  if (!record || record.status !== "pending" || ctx.furyApprovalBusy.has(planId)) return;
  ctx.furyApprovalBusy.add(planId);
  try {
    await approvePlan(ctx.paths, planId, { type: "human", source: "tui", processId: process.pid }, record.plan.planHash);
    if (ctx.state.mode === "main" && ctx.state.shell.furyInspection?.planId === planId) {
      ctx.state = { ...ctx.state, shell: setSuccessToast(ctx, ctx.state.shell, "Plan approved") };
    }
  } catch (error) {
    const message = reportRecoverableError(ctx, "approve Fury plan", error, "Could not approve plan.");
    if (ctx.state.mode === "main" && ctx.state.shell.furyInspection?.planId === planId) {
      ctx.state = { ...ctx.state, shell: applyErrorToast(ctx, ctx.state.shell, message) };
    }
  } finally {
    await refreshPendingFuryPlans(ctx).catch(error => reportRecoverableError(ctx, "refresh Fury plans", error, "Could not refresh plans."));
    ctx.furyApprovalBusy.delete(planId);
    ctx.render();
  }
}
