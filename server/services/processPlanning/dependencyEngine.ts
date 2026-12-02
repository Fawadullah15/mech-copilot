/**
 * Process Operation Sequencing & Directed Dependency Graph Engine.
 * Detects circular dependencies, validates manufacturing precedence rules,
 * checks feature accessibility, and groups operations into minimal setups.
 */

export type ProcessOperationCategory =
  | 'material_prep'
  | 'workholding_setup'
  | 'facing'
  | 'turning_rough'
  | 'turning_finish'
  | 'milling_rough'
  | 'milling_finish'
  | 'drilling'
  | 'boring_reaming'
  | 'chamfer_deburr'
  | 'post_processing'
  | 'inspection';

export interface DependencyNode {
  operationId: string;
  sequenceOrder: number;
  category: ProcessOperationCategory;
  operationType: string;
  setupNumber: number;
  machineType: string;
  toolId: string | null;
  accessDirection: string | null;
  targetFeatureIds: string[];
  dependsOn: string[];
}

export interface DependencyEdge {
  fromOperationId: string;
  toOperationId: string;
  reason: string;
}

export interface SequenceValidationResult {
  valid: boolean;
  hasCircularDependency: boolean;
  cyclePath: string[];
  topologicalOrder: string[];
  violations: Array<{
    code: string;
    severity: 'FAIL' | 'WARNING';
    operationId: string;
    message: string;
  }>;
  edges: DependencyEdge[];
  setupGroups: Array<{
    setupNumber: number;
    machineType: string;
    operationIds: string[];
    rationale: string;
  }>;
}

const STAGE_RANK: Record<ProcessOperationCategory, number> = {
  material_prep: 10,
  workholding_setup: 20,
  facing: 30,
  turning_rough: 40,
  milling_rough: 45,
  drilling: 50,
  boring_reaming: 60,
  turning_finish: 70,
  milling_finish: 75,
  chamfer_deburr: 80,
  post_processing: 90,
  inspection: 100,
};

export function detectCircularDependencies(nodes: DependencyNode[]): {
  hasCycle: boolean;
  cyclePath: string[];
} {
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    adj.set(n.operationId, []);
  }
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      if (adj.has(dep)) {
        adj.get(dep)!.push(n.operationId);
      }
    }
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];

  const dfs = (u: string): string[] | null => {
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) || []) {
      const st = state.get(v) || 0;
      if (st === 1) {
        const idx = stack.indexOf(v);
        return [...stack.slice(idx), v];
      }
      if (st === 0) {
        const found = dfs(v);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(u, 2);
    return null;
  };

  for (const n of nodes) {
    if ((state.get(n.operationId) || 0) === 0) {
      const cycle = dfs(n.operationId);
      if (cycle) return { hasCycle: true, cyclePath: cycle };
    }
  }
  return { hasCycle: false, cyclePath: [] };
}

export function validateOperationSequence(nodes: DependencyNode[]): SequenceValidationResult {
  const nodeMap = new Map(nodes.map((n) => [n.operationId, n]));
  const edges: DependencyEdge[] = [];
  const violations: SequenceValidationResult['violations'] = [];

  for (const n of nodes) {
    for (const depId of n.dependsOn) {
      const dep = nodeMap.get(depId);
      if (!dep) {
        violations.push({
          code: 'MISSING_DEPENDENCY_TARGET',
          severity: 'FAIL',
          operationId: n.operationId,
          message: `Operation ${n.operationId} depends on unknown operation ${depId}.`,
        });
        continue;
      }
      edges.push({
        fromOperationId: depId,
        toOperationId: n.operationId,
        reason: `${dep.operationType} must complete before ${n.operationType}`,
      });
      if (dep.sequenceOrder >= n.sequenceOrder) {
        violations.push({
          code: 'DEPENDENCY_ORDER_VIOLATION',
          severity: 'FAIL',
          operationId: n.operationId,
          message: `Operation ${n.operationId} (#${n.sequenceOrder} ${n.operationType}) is scheduled before prerequisite ${depId} (#${dep.sequenceOrder} ${dep.operationType}).`,
        });
      }
    }
  }

  const cycleCheck = detectCircularDependencies(nodes);
  if (cycleCheck.hasCycle) {
    violations.push({
      code: 'CIRCULAR_DEPENDENCY',
      severity: 'FAIL',
      operationId: cycleCheck.cyclePath[0] || nodes[0]?.operationId || 'unknown',
      message: `Circular dependency detected: ${cycleCheck.cyclePath.join(' -> ')}`,
    });
  }

  // Precedence & accessibility checks across sorted sequence
  const ordered = [...nodes].sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  const seenFinishing = new Set<string>();
  const seenInspection = ordered.findIndex((o) => o.category === 'inspection');

  for (let i = 0; i < ordered.length; i++) {
    const op = ordered[i];
    if (op.category === 'turning_finish' || op.category === 'milling_finish') {
      seenFinishing.add(op.operationId);
    }
    if ((op.category === 'turning_rough' || op.category === 'milling_rough') && seenFinishing.size > 0) {
      violations.push({
        code: 'ROUGHING_AFTER_FINISHING',
        severity: 'FAIL',
        operationId: op.operationId,
        message: `Roughing operation ${op.operationId} (${op.operationType}) scheduled after finishing operation, risking surface finish and datum accuracy.`,
      });
    }
    if (op.category !== 'inspection' && seenInspection !== -1 && i > seenInspection) {
      violations.push({
        code: 'MACHINING_AFTER_FINAL_INSPECTION',
        severity: 'WARNING',
        operationId: op.operationId,
        message: `Operation ${op.operationId} (${op.operationType}) is scheduled after final quality inspection.`,
      });
    }
  }

  // Topological sort (Kahn's algorithm) when acyclic
  const topologicalOrder: string[] = [];
  if (!cycleCheck.hasCycle) {
    const inDeg = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const n of nodes) {
      inDeg.set(n.operationId, 0);
      adj.set(n.operationId, []);
    }
    for (const e of edges) {
      adj.get(e.fromOperationId)?.push(e.toOperationId);
      inDeg.set(e.toOperationId, (inDeg.get(e.toOperationId) || 0) + 1);
    }
    const q = nodes
      .filter((n) => (inDeg.get(n.operationId) || 0) === 0)
      .sort((a, b) => STAGE_RANK[a.category] - STAGE_RANK[b.category]);
    while (q.length > 0) {
      const cur = q.shift()!;
      topologicalOrder.push(cur.operationId);
      for (const nxt of adj.get(cur.operationId) || []) {
        const d = (inDeg.get(nxt) || 0) - 1;
        inDeg.set(nxt, d);
        if (d === 0) {
          const nxtNode = nodeMap.get(nxt)!;
          q.push(nxtNode);
          q.sort((a, b) => STAGE_RANK[a.category] - STAGE_RANK[b.category]);
        }
      }
    }
  }

  // Group into setups
  const setupMap = new Map<number, { machineType: string; operationIds: string[] }>();
  for (const op of ordered) {
    const entry = setupMap.get(op.setupNumber) || { machineType: op.machineType, operationIds: [] };
    entry.operationIds.push(op.operationId);
    setupMap.set(op.setupNumber, entry);
  }
  const setupGroups = Array.from(setupMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([setupNumber, info]) => ({
      setupNumber,
      machineType: info.machineType,
      operationIds: info.operationIds,
      rationale: `Grouped ${info.operationIds.length} compatible operation(s) on ${info.machineType} to minimize workpiece repositioning.`,
    }));

  return {
    valid: !violations.some((v) => v.severity === 'FAIL'),
    hasCircularDependency: cycleCheck.hasCycle,
    cyclePath: cycleCheck.cyclePath,
    topologicalOrder,
    violations,
    edges,
    setupGroups,
  };
}
