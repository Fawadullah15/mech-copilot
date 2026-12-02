import { ToolAssemblyGeometry, FixtureGeometry, StockGeometry } from './simulationGeometry.js';
import { InterpretedMotion } from '../cam/gcodeParser.js';

export type CollisionCategory =
  | 'tool_stock_rapid'
  | 'tool_body_finished_surface'
  | 'tool_fixture'
  | 'tool_clamp'
  | 'holder_stock'
  | 'holder_part'
  | 'holder_fixture'
  | 'holder_clamp'
  | 'machine_table'
  | 'spindle_housing'
  | 'overtravel'
  | 'unmodeled_boundary';

export type CollisionSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'WARNING';

export type CollisionStatus =
  | 'COLLISION'
  | 'POTENTIAL_COLLISION'
  | 'NO_COLLISION_DETECTED'
  | 'INCOMPLETE_GEOMETRY'
  | 'INSUFFICIENT_DATA';

export interface CollisionFinding {
  id: string;
  category: CollisionCategory;
  severity: CollisionSeverity;
  status: CollisionStatus;
  gcodeLineNumber: number | null;
  sourceBlock: string | null;
  toolId: string | null;
  holderId: string | null;
  fixtureId: string | null;
  affectedComponent: string;
  collisionPoint: { x: number; y: number; z: number };
  penetrationDepthMm: number | null;
  detectionMethod: 'broad_phase_aabb' | 'narrow_phase_cylinder_box' | 'axis_envelope_check';
  confidenceScore: number;
  explanation: string;
}

export interface MachineEnvelopeLimits {
  xTravelMm: { min: number; max: number };
  yTravelMm: { min: number; max: number };
  zTravelMm: { min: number; max: number };
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export class CollisionDetectionEngine {
  public static evaluateToolpathCollisions(input: {
    movements: InterpretedMotion[];
    toolAssembly: ToolAssemblyGeometry | null;
    stock: StockGeometry;
    fixtures: FixtureGeometry[];
    machineLimits?: MachineEnvelopeLimits | null;
    safetyClearanceMm?: number;
  }): {
    overallStatus: CollisionStatus;
    findings: CollisionFinding[];
    summary: {
      totalMovementsChecked: number;
      criticalCollisions: number;
      warnings: number;
      fixturesChecked: number;
      isGeometryComplete: boolean;
    };
  } {
    const findings: CollisionFinding[] = [];
    const clearance = input.safetyClearanceMm ?? 2.0;
    const tool = input.toolAssembly;

    let isGeometryComplete = true;
    if (!tool || tool.isSimplifiedEnvelope) {
      isGeometryComplete = false;
    }
    if (input.fixtures.length === 0) {
      isGeometryComplete = false;
    }

    // 1. Broad-phase Machine Axis Overtravel Check
    if (input.machineLimits) {
      for (const m of input.movements) {
        const [epX, epY, epZ] = m.endPos;
        if (
          epX < input.machineLimits.xTravelMm.min ||
          epX > input.machineLimits.xTravelMm.max ||
          epY < input.machineLimits.yTravelMm.min ||
          epY > input.machineLimits.yTravelMm.max ||
          epZ < input.machineLimits.zTravelMm.min ||
          epZ > input.machineLimits.zTravelMm.max
        ) {
          findings.push({
            id: `col-overtravel-${m.lineNumber ?? findings.length + 1}`,
            category: 'overtravel',
            severity: 'CRITICAL',
            status: 'COLLISION',
            gcodeLineNumber: m.lineNumber ?? null,
            sourceBlock: null,
            toolId: tool?.toolId ?? null,
            holderId: tool?.holderId ?? null,
            fixtureId: null,
            affectedComponent: 'Machine Linear Axes Envelope',
            collisionPoint: { x: epX, y: epY, z: epZ },
            penetrationDepthMm: Math.max(
              epZ > input.machineLimits.zTravelMm.max ? epZ - input.machineLimits.zTravelMm.max : 0,
              epX > input.machineLimits.xTravelMm.max ? epX - input.machineLimits.xTravelMm.max : 0
            ),
            detectionMethod: 'axis_envelope_check',
            confidenceScore: 1.0,
            explanation: `Tool position (${epX}, ${epY}, ${epZ}) exceeds physical machine travel limits.`,
          });
        }
      }
    }

    // 2. Toolpath Segment Intersections
    const stockMinX = input.stock.origin.x - (input.stock.dimensions.lengthX / 2);
    const stockMaxX = input.stock.origin.x + (input.stock.dimensions.lengthX / 2);
    const stockMinY = input.stock.origin.y - (input.stock.dimensions.widthY / 2);
    const stockMaxY = input.stock.origin.y + (input.stock.dimensions.widthY / 2);
    const stockMaxZ = input.stock.origin.z + input.stock.dimensions.heightZ;

    for (const m of input.movements) {
      const [spX, spY, spZ] = m.startPos;
      const [epX, epY, epZ] = m.endPos;
      const isRapid = m.kind === 'rapid';

      // A. Rapid Motion Through Stock
      if (isRapid) {
        const inStockZ = Math.min(spZ, epZ) < stockMaxZ - 0.05;
        const inStockXY =
          Math.max(spX, epX) >= stockMinX &&
          Math.min(spX, epX) <= stockMaxX &&
          Math.max(spY, epY) >= stockMinY &&
          Math.min(spY, epY) <= stockMaxY;

        if (inStockZ && inStockXY) {
          const depth = stockMaxZ - Math.min(spZ, epZ);
          findings.push({
            id: `col-rapid-stock-${m.lineNumber ?? findings.length + 1}`,
            category: 'tool_stock_rapid',
            severity: 'CRITICAL',
            status: 'COLLISION',
            gcodeLineNumber: m.lineNumber ?? null,
            sourceBlock: null,
            toolId: tool?.toolId ?? null,
            holderId: tool?.holderId ?? null,
            fixtureId: null,
            affectedComponent: 'Raw Stock Body',
            collisionPoint: { x: r2((spX + epX) / 2), y: r2((spY + epY) / 2), z: r2(Math.min(spZ, epZ)) },
            penetrationDepthMm: r2(depth),
            detectionMethod: 'narrow_phase_cylinder_box',
            confidenceScore: 0.98,
            explanation: `Rapid traverse (G00) traverses through unmachined stock volume by ${r2(depth)} mm. Severe tool breakage risk.`,
          });
        }
      }

      // B. Tool & Holder Fixture Intersections
      for (const fix of input.fixtures) {
        const fMinX = fix.position.x - (fix.dimensions.lengthX / 2) - clearance;
        const fMaxX = fix.position.x + (fix.dimensions.lengthX / 2) + clearance;
        const fMinY = fix.position.y - (fix.dimensions.widthY / 2) - clearance;
        const fMaxY = fix.position.y + (fix.dimensions.widthY / 2) + clearance;
        const fMaxZ = fix.position.z + fix.dimensions.heightZ + clearance;

        const toolLowZ = Math.min(spZ, epZ);
        if (
          toolLowZ <= fMaxZ &&
          Math.max(spX, epX) >= fMinX &&
          Math.min(spX, epX) <= fMaxX &&
          Math.max(spY, epY) >= fMinY &&
          Math.min(spY, epY) <= fMaxY
        ) {
          const depth = fMaxZ - toolLowZ;
          findings.push({
            id: `col-tool-fixture-${m.lineNumber ?? findings.length + 1}`,
            category: 'tool_fixture',
            severity: 'CRITICAL',
            status: 'COLLISION',
            gcodeLineNumber: m.lineNumber ?? null,
            sourceBlock: null,
            toolId: tool?.toolId ?? null,
            holderId: tool?.holderId ?? null,
            fixtureId: fix.id,
            affectedComponent: fix.name,
            collisionPoint: { x: r2(epX), y: r2(epY), z: r2(toolLowZ) },
            penetrationDepthMm: r2(depth),
            detectionMethod: 'narrow_phase_cylinder_box',
            confidenceScore: 0.99,
            explanation: `Cutting tool tip penetrates workholding fixture (${fix.name}) by ${r2(depth)} mm. Immediate catastrophic collision.`,
          });
        }

        if (tool) {
          const holderBottomZ = toolLowZ + tool.overhangLengthMm;
          const holderRadius = tool.holderMaxDiameterMm / 2;
          if (
            holderBottomZ <= fMaxZ &&
            Math.max(spX, epX) + holderRadius >= fMinX &&
            Math.min(spX, epX) - holderRadius <= fMaxX &&
            Math.max(spY, epY) + holderRadius >= fMinY &&
            Math.min(spY, epY) - holderRadius <= fMaxY
          ) {
            findings.push({
              id: `col-holder-fixture-${m.lineNumber ?? findings.length + 1}`,
              category: 'holder_fixture',
              severity: 'CRITICAL',
              status: 'COLLISION',
              gcodeLineNumber: m.lineNumber ?? null,
              sourceBlock: null,
              toolId: tool.toolId,
              holderId: tool.holderId,
              fixtureId: fix.id,
              affectedComponent: `${tool.holderName} vs ${fix.name}`,
              collisionPoint: { x: r2(epX), y: r2(epY), z: r2(holderBottomZ) },
              penetrationDepthMm: r2(fMaxZ - holderBottomZ),
              detectionMethod: 'narrow_phase_cylinder_box',
              confidenceScore: 0.95,
              explanation: `Tool holder collar collides with fixture ${fix.name}. Insufficient tool stickout/overhang.`,
            });
          }
        }
      }

      // C. Tool Holder vs Stock
      if (tool) {
        const toolLowZ = Math.min(spZ, epZ);
        const holderBottomZ = toolLowZ + tool.overhangLengthMm;
        if (holderBottomZ < stockMaxZ) {
          const penetration = stockMaxZ - holderBottomZ;
          findings.push({
            id: `col-holder-stock-${m.lineNumber ?? findings.length + 1}`,
            category: 'holder_stock',
            severity: 'CRITICAL',
            status: 'COLLISION',
            gcodeLineNumber: m.lineNumber ?? null,
            sourceBlock: null,
            toolId: tool.toolId,
            holderId: tool.holderId,
            fixtureId: null,
            affectedComponent: `${tool.holderName} vs Workpiece Stock`,
            collisionPoint: { x: r2(epX), y: r2(epY), z: r2(holderBottomZ) },
            penetrationDepthMm: r2(penetration),
            detectionMethod: 'narrow_phase_cylinder_box',
            confidenceScore: 0.97,
            explanation: `Tool holder collides with workpiece stock top by ${r2(penetration)} mm. Overhang of ${tool.overhangLengthMm} mm is too short for cutting depth.`,
          });
        }
      }
    }

    const criticalCount = findings.filter((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH').length;
    const warningCount = findings.filter((f) => f.severity === 'MEDIUM' || f.severity === 'LOW' || f.severity === 'WARNING').length;

    let overallStatus: CollisionStatus = 'NO_COLLISION_DETECTED';
    if (criticalCount > 0) {
      overallStatus = 'COLLISION';
    } else if (warningCount > 0) {
      overallStatus = 'POTENTIAL_COLLISION';
    } else if (!isGeometryComplete) {
      overallStatus = 'INCOMPLETE_GEOMETRY';
    }

    return {
      overallStatus,
      findings,
      summary: {
        totalMovementsChecked: input.movements.length,
        criticalCollisions: criticalCount,
        warnings: warningCount,
        fixturesChecked: input.fixtures.length,
        isGeometryComplete,
      },
    };
  }
}
