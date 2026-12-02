import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { checkProjectPermission } from '../services/authService.js';
import { processPlanningService } from '../services/processPlanning/processPlanningService.js';

export const processPlansRouter = Router();

const generatePlanSchema = z.object({
  projectId: z.string().min(1),
  fileId: z.string().min(1),
  materialId: z.string().min(1).nullable().optional(),
  machineId: z.string().min(1).nullable().optional(),
  targetProcess: z.enum(['auto', '2_axis_turning', '3_axis_milling', 'turning_and_milling']).optional(),
  batchProfile: z.enum(['prototype', 'small_batch', 'medium_batch', 'large_batch']).optional(),
  quantity: z.number().int().min(1).max(1000000).nullable().optional(),
  stockAllowanceMm: z.number().min(0.5).max(50).optional(),
  notes: z.string().max(1000).nullable().optional(),
});

const updateOpsSchema = z.object({
  operations: z.array(z.any()).min(1),
  changeSummary: z.string().min(1).max(500),
});

const approvePlanSchema = z.object({
  notes: z.string().max(500).optional(),
});

function formatProcessPlanMarkdown(plan: any): string {
  const lines: string[] = [
    `# Manufacturing Process Plan Report`,
    ``,
    `- **Plan ID:** \`${plan.id}\` (Revision ${plan.revisionNumber} · Status: **${plan.approvalStatus}**)`,
    `- **Part File:** \`${plan.fileName}\``,
    `- **Material:** ${plan.materialName || 'Not specified'}`,
    `- **Primary Machine:** ${plan.machineName || 'Unassigned'} (${plan.targetProcess})`,
    `- **Batch Profile:** ${plan.batchProfile} (Qty: ${plan.quantity})`,
    `- **Recommended Stock:** ${plan.recommendedStock?.note || 'Not computed'}`,
    ``,
    `## Production Time Summary`,
    `- **One-Time Setup:** ${plan.timeEstimate?.oneTimeSetupMin ?? 0} min`,
    `- **Per-Part Total:** ${plan.timeEstimate?.perPartTotalMin ?? 0} min (Machining: ${plan.timeEstimate?.perPartMachiningMin ?? 0} min · Non-Cutting: ${plan.timeEstimate?.perPartNonCuttingMin ?? 0} min)`,
    `- **Total Batch Time:** ${plan.timeEstimate?.totalBatchHours ?? 0} hours (Theoretical Cut-Only: ${plan.timeEstimate?.theoreticalCuttingOnlyHours ?? 0} hours)`,
    ``,
    `## Ordered Operations (${(plan.operations || []).length})`,
  ];
  for (const op of plan.operations || []) {
    lines.push(
      `${op.sequenceOrder}. **${op.operationType}** (\`${op.operationId}\` · Setup ${op.setupNumber}) — Tool: ${
        op.tool?.toolName || 'N/A'
      } · Cut: ${op.estimatedCuttingMin} min · Inspection: ${op.inspectionRequirements}`
    );
  }
  lines.push(``, `## Optimization Objectives`);
  for (const opt of plan.optimizations || []) {
    lines.push(`- **${opt.label}**: ${opt.expectedBenefit} (Original: ${opt.originalValue} → Proposed: ${opt.proposedValue})`);
  }
  if (plan.missingInformation?.length) {
    lines.push(``, `## Missing Information`);
    for (const m of plan.missingInformation) lines.push(`- ${m}`);
  }
  return lines.join('\n');
}

processPlansRouter.post('/generate', (req: Request, res: Response) => {
  const parsed = generatePlanSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid process plan request', details: parsed.error.flatten() });
  }
  const access = checkProjectPermission(req.authUser!, parsed.data.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  try {
    const plan = processPlanningService.generateProcessPlan({
      ...parsed.data,
      workspaceIds: req.authUser!.workspaceIds,
      actorUserId: req.authUser!.id,
    });
    res.status(201).json({ plan });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to generate process plan' });
  }
});

processPlansRouter.get('/project/:projectId', (req: Request, res: Response) => {
  const projectId = String(req.params.projectId);
  const access = checkProjectPermission(req.authUser!, projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const plans = processPlanningService.listPlansForProject(projectId);
  res.json({ projectId, plans });
});

processPlansRouter.get('/:planId', (req: Request, res: Response) => {
  const plan = processPlanningService.getPlanById(String(req.params.planId));
  if (!plan) return res.status(404).json({ error: 'Process plan not found' });
  const access = checkProjectPermission(req.authUser!, plan.projectId, 'read');
  if (!access.allowed) return res.status(access.status).json({ error: access.reason });
  res.json({ plan });
});

processPlansRouter.patch('/:planId/operations', (req: Request, res: Response) => {
  const existing = processPlanningService.getPlanById(String(req.params.planId));
  if (!existing) return res.status(404).json({ error: 'Process plan not found' });
  const access = checkProjectPermission(req.authUser!, existing.projectId, 'write');
  if (!access.allowed) return res.status(access.status).json({ error: access.reason });
  const parsed = updateOpsSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid operations update', details: parsed.error.flatten() });
  }
  try {
    const plan = processPlanningService.updatePlanOperations(
      existing.id,
      parsed.data.operations,
      parsed.data.changeSummary,
      req.authUser!.id
    );
    res.json({ plan });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to update operations' });
  }
});

processPlansRouter.post('/:planId/approve', (req: Request, res: Response) => {
  const existing = processPlanningService.getPlanById(String(req.params.planId));
  if (!existing) return res.status(404).json({ error: 'Process plan not found' });
  const access = checkProjectPermission(req.authUser!, existing.projectId, 'write');
  if (!access.allowed) return res.status(access.status).json({ error: access.reason });
  const parsed = approvePlanSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid approval payload' });
  }
  const plan = processPlanningService.approvePlan(existing.id, req.authUser!.id, parsed.data.notes);
  res.json({ plan });
});

processPlansRouter.get('/:planId/export', (req: Request, res: Response) => {
  const plan = processPlanningService.getPlanById(String(req.params.planId));
  if (!plan) return res.status(404).json({ error: 'Process plan not found' });
  const access = checkProjectPermission(req.authUser!, plan.projectId, 'read');
  if (!access.allowed) return res.status(access.status).json({ error: access.reason });
  const format = req.query.format === 'md' ? 'md' : 'json';
  if (format === 'md') {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="process-plan-${plan.id}.md"`);
    return res.send(formatProcessPlanMarkdown(plan));
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="process-plan-${plan.id}.json"`);
  return res.send(JSON.stringify(plan, null, 2));
});
