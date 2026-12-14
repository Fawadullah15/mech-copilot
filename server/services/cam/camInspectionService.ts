import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { fileStorageService } from '../fileStorageService.js';
import { manufacturingResourceService } from '../manufacturingResourceService.js';
import { resourceService } from '../resourceService.js';
import { geometryIntelligenceService } from '../geometryIntelligenceService.js';
import { parseGcodeProgram, type GcodeParseResult } from './gcodeParser.js';
import { buildToolpathGeometry, type ToolpathGeometrySummary } from './toolpathGeometryEngine.js';

export type CheckSeverity = 'PASS' | 'WARNING' | 'FAIL' | 'INSUFFICIENT_DATA';

export type CamOverallStatus =
  | 'Ready for engineering review'
  | 'Ready for simulation'
  | 'Requires correction'
  | 'Machine incompatible'
  | 'Insufficient information';

export interface CamCheckFinding {
  id: string;
  category: 'travel' | 'spindle' | 'feed' | 'tooling' | 'physics' | 'program_risk' | 'collision' | 'stock';
  severity: CheckSeverity;
  title: string;
  lineNumber: number | null;
  affectedMovementId: string | null;
  measuredValue: number | string | null;
  limitValue: number | string | null;
  unit: string | null;
  limitSource: string;
  calculationMethod: string;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
  recommendation: string | null;
}

export interface StockSimulationResult {
  status: 'completed' | 'unavailable';
  method: 'voxel_approximation' | 'none';
  accuracyNote: string;
  stockDimensionsMm: [number, number, number] | null;
  voxelResolutionMm: [number, number, number] | null;
  initialVolumeMm3: number | null;
  removedVolumeMm3: number | null;
  remainingVolumeMm3: number | null;
  removalPercent: number | null;
  outOfStockCuttingMoves: number;
  rapidStockInterferenceLines: number[];
}

export interface CamInspectionInput {
  fileId: string;
  machineId?: string | null;
  materialId?: string | null;
  cadFileId?: string | null;
  operationType?: 'auto' | '3_axis_milling' | '2_axis_turning' | 'drilling';
  toolDiameterMm?: number | null;
  fluteCount?: number | null;
  axialDepthMm?: number | null;
  radialWidthMm?: number | null;
  stockBoxMm?: { min: [number, number, number]; max: [number, number, number] } | null;
  wcsOffsetMm?: [number, number, number] | null;
  workspaceIds?: string[];
  actorUserId: string;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function interpolateSpindleAtRpm(
  curve: Array<{ rpm: number; powerKw: number; torqueNm: number; dutyRating: string }>,
  rpm: number
): { powerKw: number; torqueNm: number; dutyRating: string } | null {
  if (!curve || curve.length === 0) return null;
  const cont = curve.filter((p) => p.dutyRating === 'continuous').sort((a, b) => a.rpm - b.rpm);
  const pts = cont.length > 0 ? cont : curve.slice().sort((a, b) => a.rpm - b.rpm);
  if (rpm <= pts[0].rpm) return { powerKw: pts[0].powerKw, torqueNm: pts[0].torqueNm, dutyRating: pts[0].dutyRating };
  const last = pts[pts.length - 1];
  if (rpm >= last.rpm) return { powerKw: last.powerKw, torqueNm: last.torqueNm, dutyRating: last.dutyRating };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (rpm >= a.rpm && rpm <= b.rpm) {
      const t = (rpm - a.rpm) / Math.max(b.rpm - a.rpm, 1);
      return {
        powerKw: round3(a.powerKw + t * (b.powerKw - a.powerKw)),
        torqueNm: round3(a.torqueNm + t * (b.torqueNm - a.torqueNm)),
        dutyRating: a.dutyRating,
      };
    }
  }
  return null;
}

export function runVoxelStockSimulation(
  geom: ToolpathGeometrySummary,
  stockMin: [number, number, number],
  stockMax: [number, number, number],
  toolDiameterMm: number
): StockSimulationResult {
  const sx = Math.max(stockMax[0] - stockMin[0], 1);
  const sy = Math.max(stockMax[1] - stockMin[1], 1);
  const sz = Math.max(stockMax[2] - stockMin[2], 1);
  const nx = 36, ny = 36, nz = 24;
  const dx = sx / nx, dy = sy / ny, dz = sz / nz;
  const voxelVol = dx * dy * dz;
  const totalVoxels = nx * ny * nz;
  const grid = new Uint8Array(totalVoxels);
  grid.fill(1); // 1 = material present, 0 = removed

  const toolR = Math.max(toolDiameterMm / 2, 0.5);
  const toolR2 = toolR * toolR;
  let outOfStockCuttingMoves = 0;
  const rapidInterference = new Set<number>();

  for (const mv of geom.movements) {
    if (mv.sampledPoints.length < 6) continue;
    const isRapid = mv.classification === 'non_cutting';
    let moveInsideStock = false;

    for (let i = 0; i + 5 < mv.sampledPoints.length; i += 3) {
      const p0: [number, number, number] = [mv.sampledPoints[i], mv.sampledPoints[i + 1], mv.sampledPoints[i + 2]];
      const p1: [number, number, number] = [mv.sampledPoints[i + 3], mv.sampledPoints[i + 4], mv.sampledPoints[i + 5]];
      const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const steps = Math.max(1, Math.min(40, Math.ceil(segLen / Math.min(dx, dy, dz, 2))));

      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const px = p0[0] + t * (p1[0] - p0[0]);
        const py = p0[1] + t * (p1[1] - p0[1]);
        const pz = p0[2] + t * (p1[2] - p0[2]);

        const inXY = px >= stockMin[0] - toolR && px <= stockMax[0] + toolR && py >= stockMin[1] - toolR && py <= stockMax[1] + toolR;
        const inZ = pz >= stockMin[2] - 0.5 && pz < stockMax[2] - 0.05;
        if (inXY && inZ) {
          moveInsideStock = true;
        }

        if (isRapid) {
          if (
            px >= stockMin[0] && px <= stockMax[0] &&
            py >= stockMin[1] && py <= stockMax[1] &&
            pz >= stockMin[2] && pz < stockMax[2] - 0.1
          ) {
            const ix = Math.min(nx - 1, Math.max(0, Math.floor((px - stockMin[0]) / dx)));
            const iy = Math.min(ny - 1, Math.max(0, Math.floor((py - stockMin[1]) / dy)));
            const iz = Math.min(nz - 1, Math.max(0, Math.floor((pz - stockMin[2]) / dz)));
            if (grid[(iz * ny + iy) * nx + ix] === 1) {
              rapidInterference.add(mv.lineNumber);
            }
          }
          continue;
        }

        // Sweep cylinder footprint above pz (cutter cuts from pz upward along Z)
        const ixMin = Math.max(0, Math.floor((px - toolR - stockMin[0]) / dx));
        const ixMax = Math.min(nx - 1, Math.floor((px + toolR - stockMin[0]) / dx));
        const iyMin = Math.max(0, Math.floor((py - toolR - stockMin[1]) / dy));
        const iyMax = Math.min(ny - 1, Math.floor((py + toolR - stockMin[1]) / dy));
        const izMin = Math.max(0, Math.floor((pz - stockMin[2]) / dz));
        if (izMin >= nz) continue;

        for (let ix = ixMin; ix <= ixMax; ix++) {
          const vx = stockMin[0] + (ix + 0.5) * dx;
          for (let iy = iyMin; iy <= iyMax; iy++) {
            const vy = stockMin[1] + (iy + 0.5) * dy;
            if ((vx - px) * (vx - px) + (vy - py) * (vy - py) <= toolR2) {
              for (let iz = izMin; iz < nz; iz++) {
                grid[(iz * ny + iy) * nx + ix] = 0;
              }
            }
          }
        }
      }
    }

    if (!isRapid && !moveInsideStock && mv.distanceMm > 0.5) {
      outOfStockCuttingMoves++;
    }
  }

  let remainingVoxels = 0;
  for (let i = 0; i < totalVoxels; i++) remainingVoxels += grid[i];
  const initialVol = sx * sy * sz;
  const remainingVol = remainingVoxels * voxelVol;
  const removedVol = Math.max(0, initialVol - remainingVol);

  return {
    status: 'completed',
    method: 'voxel_approximation',
    accuracyNote: `Bounded ${nx}×${ny}×${nz} voxel approximation (${round3(dx)}×${round3(dy)}×${round3(dz)} mm/voxel). Approximate sweep; not exact B-rep boolean simulation.`,
    stockDimensionsMm: [round3(sx), round3(sy), round3(sz)],
    voxelResolutionMm: [round3(dx), round3(dy), round3(dz)],
    initialVolumeMm3: round3(initialVol),
    removedVolumeMm3: round3(removedVol),
    remainingVolumeMm3: round3(remainingVol),
    removalPercent: initialVol > 0 ? round3((removedVol / initialVol) * 100) : 0,
    outOfStockCuttingMoves,
    rapidStockInterferenceLines: Array.from(rapidInterference).slice(0, 25),
  };
}

export class CamInspectionService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public runInspection(input: CamInspectionInput): any {
    const { file, buffer } = fileStorageService.readVerifiedFile(input.fileId);
    const sourceText = buffer.toString('utf8');
    const parseResult: GcodeParseResult = parseGcodeProgram(sourceText);

    const machine = input.machineId
      ? manufacturingResourceService.getMachineById(input.machineId, { workspaceIds: input.workspaceIds })
      : null;
    if (input.machineId && !machine) {
      throw new Error(`CNC Machine "${input.machineId}" not found or inaccessible`);
    }

    const material = input.materialId ? resourceService.getMaterialById(input.materialId) : null;
    if (input.materialId && !material) {
      throw new Error(`Engineering material "${input.materialId}" not found`);
    }

    const matProfile = input.materialId
      ? (this.db
          .prepare('SELECT * FROM material_machining_profiles WHERE material_id = ? LIMIT 1;')
          .get(input.materialId) as any)
      : null;

    const rapidRate = machine?.rapidTraverseXMmMin || 15000;
    const geom: ToolpathGeometrySummary = buildToolpathGeometry(parseResult, { rapidTraverseMmMin: rapidRate });

    const findings: CamCheckFinding[] = [];
    let fSeq = 1;
    const addFinding = (f: Omit<CamCheckFinding, 'id'>) => {
      findings.push({ id: `camf-${fSeq++}`, ...f });
    };

    // ── 1. Program & Parser Risk Inspection ───────────────────────────────────
    for (const w of parseResult.warnings) {
      addFinding({
        category: 'program_risk',
        severity: w.severity,
        title: w.code.replace(/_/g, ' '),
        lineNumber: w.lineNumber,
        affectedMovementId: null,
        measuredValue: w.token || null,
        limitValue: null,
        unit: null,
        limitSource: `gcodeParser v${parseResult.parserVersion}`,
        calculationMethod: 'RS-274NGC modal & geometric parser',
        confidence: 'high',
        explanation: w.message,
        recommendation: 'Review the referenced G-code block and correct syntax or add explicit modal setup commands.',
      });
    }

    for (const unsup of parseResult.unsupportedInstructions.slice(0, 15)) {
      addFinding({
        category: 'program_risk',
        severity: 'WARNING',
        title: `Unsupported Instruction: ${unsup.token}`,
        lineNumber: unsup.lineNumber,
        affectedMovementId: null,
        measuredValue: unsup.token,
        limitValue: null,
        unit: null,
        limitSource: `gcodeParser v${parseResult.parserVersion}`,
        calculationMethod: 'ISO G/M token whitelist',
        confidence: 'high',
        explanation: unsup.reason,
        recommendation: 'Verify controller dialect compatibility before running on the machine.',
      });
    }

    // Missing spindle or feed during cutting moves
    const cuttingMovesNoSpindle = geom.movements.filter(
      (m) => m.classification === 'cutting' && (m.spindleState === 'M05' || !m.spindleRpm || m.spindleRpm <= 0)
    );
    if (cuttingMovesNoSpindle.length > 0) {
      const first = cuttingMovesNoSpindle[0];
      addFinding({
        category: 'spindle',
        severity: 'FAIL',
        title: 'Cutting Move Without Active Spindle (M03/M04 + S)',
        lineNumber: first.lineNumber,
        affectedMovementId: first.id,
        measuredValue: `${cuttingMovesNoSpindle.length} move(s)`,
        limitValue: 'M03/M04 with S > 0',
        unit: null,
        limitSource: 'ISO CNC safety rule',
        calculationMethod: 'modal_spindle_state_tracking',
        confidence: 'high',
        explanation: `${cuttingMovesNoSpindle.length} cutting movement(s) occur while spindle is stopped (M05) or S is unset (first at line ${first.lineNumber}).`,
        recommendation: 'Add M03/M04 and valid S spindle speed before cutting moves.',
      });
    }

    const cuttingMovesNoFeed = geom.movements.filter(
      (m) => m.classification === 'cutting' && (!m.feedRate || m.feedRate <= 0)
    );
    if (cuttingMovesNoFeed.length > 0) {
      const first = cuttingMovesNoFeed[0];
      addFinding({
        category: 'feed',
        severity: 'FAIL',
        title: 'Cutting Move Without Valid Feed Rate (F)',
        lineNumber: first.lineNumber,
        affectedMovementId: first.id,
        measuredValue: first.feedRate ?? 0,
        limitValue: '> 0',
        unit: first.feedMode === 'G95' ? 'mm/rev' : 'mm/min',
        limitSource: 'ISO CNC safety rule',
        calculationMethod: 'modal_feed_state_tracking',
        confidence: 'high',
        explanation: `${cuttingMovesNoFeed.length} cutting movement(s) lack a positive F feed rate (first at line ${first.lineNumber}).`,
        recommendation: 'Command an explicit F feed rate before G01/G02/G03/canned cycles.',
      });
    }

    if (parseResult.finalState.cutterComp !== 'G40') {
      addFinding({
        category: 'program_risk',
        severity: 'WARNING',
        title: 'Cutter Compensation Still Active at Program End',
        lineNumber: parseResult.totalSourceLines,
        affectedMovementId: null,
        measuredValue: parseResult.finalState.cutterComp,
        limitValue: 'G40',
        unit: null,
        limitSource: 'ISO CNC safety rule',
        calculationMethod: 'final_modal_state_check',
        confidence: 'high',
        explanation: `Cutter compensation (${parseResult.finalState.cutterComp}) was not cancelled with G40 before program end.`,
        recommendation: 'Cancel cutter compensation with G40 during departure.',
      });
    }

    // ── 2. CNC Machine Compatibility & Limit Checks ───────────────────────────
    const wcsOffset = input.wcsOffsetMm || [0, 0, 0];
    const bbox = geom.boundingBoxMm;
    let travelStatus: CheckSeverity = 'INSUFFICIENT_DATA';
    let spindleStatus: CheckSeverity = 'INSUFFICIENT_DATA';
    let feedStatus: CheckSeverity = 'INSUFFICIENT_DATA';
    let toolingStatus: CheckSeverity = 'INSUFFICIENT_DATA';

    const rpms = geom.movements.map((m) => m.spindleRpm).filter((v): v is number => v !== null && v > 0);
    const maxReqRpm = rpms.length > 0 ? Math.max(...rpms) : null;
    const minReqRpm = rpms.length > 0 ? Math.min(...rpms) : null;

    const feedRatesMmMin = geom.movements
      .filter((m) => m.classification === 'cutting' && m.feedRate && m.feedRate > 0)
      .map((m) => {
        const scale = geom.sourceUnits === 'in' ? 25.4 : 1;
        return m.feedMode === 'G95' && m.spindleRpm ? m.feedRate! * scale * m.spindleRpm : m.feedRate! * scale;
      });
    const maxReqFeedMmMin = feedRatesMmMin.length > 0 ? round3(Math.max(...feedRatesMmMin)) : null;

    if (!machine) {
      addFinding({
        category: 'travel',
        severity: 'INSUFFICIENT_DATA',
        title: 'No CNC Machine Selected for Compatibility Checks',
        lineNumber: null,
        affectedMovementId: null,
        measuredValue: null,
        limitValue: null,
        unit: null,
        limitSource: 'user_selection',
        calculationMethod: 'cnc_machines capability lookup',
        confidence: 'high',
        explanation: 'Axis travel, spindle RPM range, feed limit, and spindle power/torque curves cannot be checked without selecting a CNC machine.',
        recommendation: 'Select a target CNC machine from the Manufacturing Resource Database and re-run inspection.',
      });
    } else {
      const env = manufacturingResourceService.getMachineCapabilityEnvelope(machine.id, { workspaceIds: input.workspaceIds });
      const isLathe = /LATHE|TURNING/i.test(machine.machineCategory);

      // Travel envelope check
      if (bbox) {
        const spanX = bbox.dimensions[0];
        const spanY = bbox.dimensions[1];
        const spanZ = bbox.dimensions[2];
        const xMaxPos = Math.max(Math.abs(bbox.min[0] + wcsOffset[0]), Math.abs(bbox.max[0] + wcsOffset[0]));
        const yMaxPos = Math.max(Math.abs(bbox.min[1] + wcsOffset[1]), Math.abs(bbox.max[1] + wcsOffset[1]));

        if (isLathe) {
          const maxDiaAllowed = machine.maxTurningDiameterMm ?? (machine.xTravelMm ? machine.xTravelMm * 2 : null);
          const maxLenAllowed = machine.maxTurningLengthMm ?? machine.zTravelMm ?? null;
          const progDia = round3(Math.max(Math.abs(bbox.min[0]), Math.abs(bbox.max[0])) * 2);
          if (maxDiaAllowed === null || maxLenAllowed === null) {
            travelStatus = 'INSUFFICIENT_DATA';
          } else if (progDia > maxDiaAllowed || spanZ > maxLenAllowed) {
            travelStatus = 'FAIL';
            addFinding({
              category: 'travel',
              severity: 'FAIL',
              title: 'Lathe Turning Envelope Exceeded',
              lineNumber: null,
              affectedMovementId: null,
              measuredValue: `Ø${progDia} × ${round3(spanZ)} mm`,
              limitValue: `Ø${maxDiaAllowed} × ${maxLenAllowed} mm`,
              unit: 'mm',
              limitSource: `cnc_machines:${machine.id}`,
              calculationMethod: 'turning_envelope_comparison',
              confidence: 'high',
              explanation: `Toolpath requires Ø${progDia} × ${round3(spanZ)} mm, exceeding ${machine.manufacturer} ${machine.model} capacity (Ø${maxDiaAllowed} × ${maxLenAllowed} mm).`,
              recommendation: 'Select a larger turning center or reduce part/toolpath envelope.',
            });
          } else {
            travelStatus = 'PASS';
            addFinding({
              category: 'travel',
              severity: 'PASS',
              title: 'Lathe Turning Envelope Within Limits',
              lineNumber: null,
              affectedMovementId: null,
              measuredValue: `Ø${progDia} × ${round3(spanZ)} mm`,
              limitValue: `Ø${maxDiaAllowed} × ${maxLenAllowed} mm`,
              unit: 'mm',
              limitSource: `cnc_machines:${machine.id}`,
              calculationMethod: 'turning_envelope_comparison',
              confidence: 'high',
              explanation: `Program fits within ${machine.manufacturer} ${machine.model} turning limits (WCS ${parseResult.wcsUsed.join(', ')}).`,
              recommendation: null,
            });
          }
          if (spanY > 0.05 && machine.controlledAxes < 3) {
            addFinding({
              category: 'travel',
              severity: 'FAIL',
              title: 'Y-Axis Motion Programmed on 2-Axis Lathe',
              lineNumber: null,
              affectedMovementId: null,
              measuredValue: round3(spanY),
              limitValue: 0,
              unit: 'mm',
              limitSource: `cnc_machines:${machine.id}`,
              calculationMethod: 'axis_count_check',
              confidence: 'high',
              explanation: `Program commands ${round3(spanY)} mm of Y-axis travel on a ${machine.controlledAxes}-axis lathe.`,
              recommendation: 'Assign a mill-turn center with Y-axis or remove Y coordinates.',
            });
          }
        } else {
          const tx = machine.xTravelMm;
          const ty = machine.yTravelMm;
          const tz = machine.zTravelMm;
          if (!tx || !ty || !tz) {
            travelStatus = 'INSUFFICIENT_DATA';
          } else if (spanX > tx || spanY > ty || spanZ > tz || (!input.wcsOffsetMm && (xMaxPos > tx || yMaxPos > ty))) {
            const hardSpanFail = spanX > tx || spanY > ty || spanZ > tz;
            travelStatus = hardSpanFail ? 'FAIL' : 'WARNING';
            addFinding({
              category: 'travel',
              severity: travelStatus,
              title: hardSpanFail ? 'Machine Axis Travel Exceeded' : 'WCS Offset Assumption Near Travel Limit',
              lineNumber: null,
              affectedMovementId: null,
              measuredValue: `${round3(spanX)}×${round3(spanY)}×${round3(spanZ)} mm`,
              limitValue: `${tx}×${ty}×${tz} mm`,
              unit: 'mm',
              limitSource: `cnc_machines:${machine.id}`,
              calculationMethod: 'axis_travel_envelope_check',
              confidence: 'high',
              explanation: hardSpanFail
                ? `Toolpath bounding box (${round3(spanX)}×${round3(spanY)}×${round3(spanZ)} mm) exceeds ${machine.manufacturer} ${machine.model} travel (${tx}×${ty}×${tz} mm).`
                : `Toolpath span fits, but without explicit WCS G54–G59 machine-zero offset, absolute coordinate reach may exceed travel.`,
              recommendation: 'Verify workholding WCS offset on machine table and re-check soft limits.',
            });
          } else {
            travelStatus = 'PASS';
            addFinding({
              category: 'travel',
              severity: 'PASS',
              title: 'Machine X/Y/Z Travel Within Envelope',
              lineNumber: null,
              affectedMovementId: null,
              measuredValue: `${round3(spanX)}×${round3(spanY)}×${round3(spanZ)} mm`,
              limitValue: `${tx}×${ty}×${tz} mm`,
              unit: 'mm',
              limitSource: `cnc_machines:${machine.id}`,
              calculationMethod: 'axis_travel_envelope_check',
              confidence: 'high',
              explanation: `Toolpath fits within ${machine.manufacturer} ${machine.model} X/Y/Z travel limits.`,
              recommendation: null,
            });
          }
        }
      }

      // Spindle RPM check
      if (maxReqRpm === null || minReqRpm === null) {
        spindleStatus = 'INSUFFICIENT_DATA';
      } else if (maxReqRpm > machine.spindleSpeedMaxRpm || minReqRpm < machine.spindleSpeedMinRpm) {
        spindleStatus = 'FAIL';
        const badMove = geom.movements.find(
          (m) => m.spindleRpm !== null && (m.spindleRpm > machine.spindleSpeedMaxRpm || m.spindleRpm < machine.spindleSpeedMinRpm)
        );
        addFinding({
          category: 'spindle',
          severity: 'FAIL',
          title: 'Requested Spindle RPM Out of Machine Range',
          lineNumber: badMove?.lineNumber ?? null,
          affectedMovementId: badMove?.id ?? null,
          measuredValue: `${minReqRpm}–${maxReqRpm}`,
          limitValue: `${machine.spindleSpeedMinRpm}–${machine.spindleSpeedMaxRpm}`,
          unit: 'RPM',
          limitSource: `cnc_machines:${machine.id}`,
          calculationMethod: 'spindle_rpm_bounds_check',
          confidence: 'high',
          explanation: `Program requests ${minReqRpm}–${maxReqRpm} RPM, outside ${machine.manufacturer} ${machine.model} range (${machine.spindleSpeedMinRpm}–${machine.spindleSpeedMaxRpm} RPM).`,
          recommendation: 'Adjust S-words or select a higher/lower-speed spindle machine.',
        });
      } else {
        spindleStatus = 'PASS';
        addFinding({
          category: 'spindle',
          severity: 'PASS',
          title: 'Spindle RPM Within Machine Range',
          lineNumber: null,
          affectedMovementId: null,
          measuredValue: `${minReqRpm}–${maxReqRpm}`,
          limitValue: `${machine.spindleSpeedMinRpm}–${machine.spindleSpeedMaxRpm}`,
          unit: 'RPM',
          limitSource: `cnc_machines:${machine.id}`,
          calculationMethod: 'spindle_rpm_bounds_check',
          confidence: 'high',
          explanation: `All programmed S values fall within ${machine.spindleSpeedMinRpm}–${machine.spindleSpeedMaxRpm} RPM.`,
          recommendation: null,
        });
      }

      // Feed rate check
      if (maxReqFeedMmMin === null) {
        feedStatus = 'INSUFFICIENT_DATA';
      } else if (machine.maxFeedRateMmMin && maxReqFeedMmMin > machine.maxFeedRateMmMin) {
        feedStatus = 'FAIL';
        const badMove = geom.movements.find((m) => m.feedRate && m.feedRate > machine.maxFeedRateMmMin!);
        addFinding({
          category: 'feed',
          severity: 'FAIL',
          title: 'Programmed Feed Rate Exceeds Machine Maximum',
          lineNumber: badMove?.lineNumber ?? null,
          affectedMovementId: badMove?.id ?? null,
          measuredValue: maxReqFeedMmMin,
          limitValue: machine.maxFeedRateMmMin,
          unit: 'mm/min',
          limitSource: `cnc_machines:${machine.id}`,
          calculationMethod: 'max_cutting_feed_check',
          confidence: 'high',
          explanation: `Program commands ${maxReqFeedMmMin} mm/min, exceeding machine max cutting feed ${machine.maxFeedRateMmMin} mm/min.`,
          recommendation: 'Reduce programmed F feed rate to <= machine limit.',
        });
      } else {
        feedStatus = 'PASS';
        addFinding({
          category: 'feed',
          severity: 'PASS',
          title: 'Programmed Feed Rate Within Machine Limits',
          lineNumber: null,
          affectedMovementId: null,
          measuredValue: maxReqFeedMmMin,
          limitValue: machine.maxFeedRateMmMin ?? 'Not specified',
          unit: 'mm/min',
          limitSource: `cnc_machines:${machine.id}`,
          calculationMethod: 'max_cutting_feed_check',
          confidence: machine.maxFeedRateMmMin ? 'high' : 'medium',
          explanation: `Maximum programmed cutting feed is ${maxReqFeedMmMin} mm/min.`,
          recommendation: null,
        });
      }

      // ── 3. Cutting Physics & Kienzle Spindle Power/Torque Check ─────────────
      const toolDia = input.toolDiameterMm ?? null;
      const flutes = input.fluteCount ?? null;
      const ap = input.axialDepthMm ?? null;
      const ae = input.radialWidthMm ?? (toolDia ? round3(toolDia * 0.5) : null);

      const cuttingPhysics: Record<string, any> = {
        cuttingSpeedMMin: null,
        spindleRpm: maxReqRpm,
        feedPerRevMm: maxReqFeedMmMin && maxReqRpm ? round3(maxReqFeedMmMin / maxReqRpm) : null,
        feedPerToothMm: maxReqFeedMmMin && maxReqRpm && flutes ? round3(maxReqFeedMmMin / (maxReqRpm * flutes)) : null,
        tableFeedMmMin: maxReqFeedMmMin,
        axialDepthMm: ap,
        radialWidthMm: ae,
        mrrCm3Min: null,
        requiredPowerKw: null,
        availablePowerKw: null,
        requiredTorqueNm: null,
        availableTorqueNm: null,
        basisNote: '',
      };

      if (toolDia && maxReqRpm) {
        cuttingPhysics.cuttingSpeedMMin = round3((Math.PI * toolDia * maxReqRpm) / 1000);
      }

      if (!matProfile?.specific_cutting_force_kc11_n_mm2) {
        cuttingPhysics.basisNote = `Cutting physics unavailable: no machining profile with a sourced specific cutting force (kc1.1) is on record for material ${input.materialId}; MRR and spindle power are not estimated from assumed values.`;
      }
      if (ap && ae && maxReqFeedMmMin && matProfile?.specific_cutting_force_kc11_n_mm2) {
        const kc11 = Number(matProfile.specific_cutting_force_kc11_n_mm2);
        const mrr = (ap * ae * maxReqFeedMmMin) / 1000; // cm^3/min
        const eta = 0.8;
        const reqPowerKw = round3((mrr * kc11) / (60 * 1000 * eta));
        const reqTorqueNm = maxReqRpm ? round3((9550 * reqPowerKw) / maxReqRpm) : null;
        cuttingPhysics.mrrCm3Min = round3(mrr);
        cuttingPhysics.requiredPowerKw = reqPowerKw;
        cuttingPhysics.requiredTorqueNm = reqTorqueNm;
        cuttingPhysics.basisNote = `Kienzle kc1.1=${kc11} N/mm² from material_machining_profiles:${input.materialId}, eta=${eta}`;

        const curvePt = maxReqRpm ? interpolateSpindleAtRpm(env?.spindleCurve || [], maxReqRpm) : null;
        const availPower = curvePt?.powerKw ?? machine.continuousSpindlePowerKw ?? machine.maxSpindlePowerKw;
        const availTorque = curvePt?.torqueNm ?? machine.maxSpindleTorqueNm;
        cuttingPhysics.availablePowerKw = availPower;
        cuttingPhysics.availableTorqueNm = availTorque;

        if (reqPowerKw > availPower) {
          spindleStatus = 'FAIL';
          addFinding({
            category: 'physics',
            severity: 'FAIL',
            title: 'Required Cutting Power Exceeds Available Spindle Power',
            lineNumber: null,
            affectedMovementId: null,
            measuredValue: reqPowerKw,
            limitValue: availPower,
            unit: 'kW',
            limitSource: curvePt ? `machine_spindle_curves:${machine.id}@${maxReqRpm}RPM` : `cnc_machines:${machine.id}`,
            calculationMethod: 'kienzle_power_vs_spindle_curve',
            confidence: 'high',
            explanation: `Estimated cutting power ${reqPowerKw} kW exceeds available ${availPower} kW at ${maxReqRpm} RPM.`,
            recommendation: 'Reduce axial/radial depth of cut or feed rate.',
          });
        } else {
          addFinding({
            category: 'physics',
            severity: 'PASS',
            title: 'Spindle Power Demand Within Curve',
            lineNumber: null,
            affectedMovementId: null,
            measuredValue: reqPowerKw,
            limitValue: availPower,
            unit: 'kW',
            limitSource: curvePt ? `machine_spindle_curves:${machine.id}@${maxReqRpm}RPM` : `cnc_machines:${machine.id}`,
            calculationMethod: 'kienzle_power_vs_spindle_curve',
            confidence: 'high',
            explanation: `Estimated cutting power ${reqPowerKw} kW <= available ${availPower} kW at ${maxReqRpm} RPM.`,
            recommendation: null,
          });
        }

        if (reqTorqueNm !== null && availTorque && reqTorqueNm > availTorque) {
          spindleStatus = 'FAIL';
          addFinding({
            category: 'physics',
            severity: 'FAIL',
            title: 'Required Cutting Torque Exceeds Available Spindle Torque',
            lineNumber: null,
            affectedMovementId: null,
            measuredValue: reqTorqueNm,
            limitValue: availTorque,
            unit: 'N·m',
            limitSource: curvePt ? `machine_spindle_curves:${machine.id}@${maxReqRpm}RPM` : `cnc_machines:${machine.id}`,
            calculationMethod: 'kienzle_torque_vs_spindle_curve',
            confidence: 'high',
            explanation: `Estimated torque ${reqTorqueNm} N·m exceeds available ${availTorque} N·m at ${maxReqRpm} RPM.`,
            recommendation: 'Increase RPM into constant-power band or reduce depth/feed.',
          });
        }
      } else {
        addFinding({
          category: 'physics',
          severity: 'INSUFFICIENT_DATA',
          title: 'Cutting Power & MRR Incomplete (Missing Material kc1.1 or Cut Depth)',
          lineNumber: null,
          affectedMovementId: null,
          measuredValue: null,
          limitValue: null,
          unit: null,
          limitSource: 'material_machining_profiles + user cut inputs',
          calculationMethod: 'kienzle_power_check',
          confidence: 'high',
          explanation: 'Select a material with machining profile (kc1.1) and provide tool diameter / axial depth of cut to compute verified cutting power and torque.',
          recommendation: 'Provide material, tool diameter, and axial depth of cut.',
        });
      }

      // Tooling & catalog check
      if (parseResult.toolsDetected.length === 0) {
        toolingStatus = 'WARNING';
        addFinding({
          category: 'tooling',
          severity: 'WARNING',
          title: 'No Tool Selection (T-word) Detected',
          lineNumber: 1,
          affectedMovementId: null,
          measuredValue: 0,
          limitValue: '>= 1',
          unit: 'tools',
          limitSource: 'ISO CNC program check',
          calculationMethod: 'tool_token_scan',
          confidence: 'high',
          explanation: 'Program contains no T tool selection commands.',
          recommendation: 'Add explicit T/M06 tool calls for setup traceability.',
        });
      } else {
        const catalogTools = manufacturingResourceService.listCuttingTools({ workspaceIds: input.workspaceIds });
        if (parseResult.toolsDetected.length > machine.toolChangerCapacity) {
          toolingStatus = 'FAIL';
          addFinding({
            category: 'tooling',
            severity: 'FAIL',
            title: 'Tool Count Exceeds ATC Magazine Capacity',
            lineNumber: null,
            affectedMovementId: null,
            measuredValue: parseResult.toolsDetected.length,
            limitValue: machine.toolChangerCapacity,
            unit: 'tools',
            limitSource: `cnc_machines:${machine.id}`,
            calculationMethod: 'atc_capacity_check',
            confidence: 'high',
            explanation: `Program uses ${parseResult.toolsDetected.length} tools, exceeding ATC capacity (${machine.toolChangerCapacity}).`,
            recommendation: 'Consolidate tools or split into multiple setups.',
          });
        } else if (catalogTools.length === 0) {
          toolingStatus = 'INSUFFICIENT_DATA';
        } else {
          toolingStatus = 'PASS';
          addFinding({
            category: 'tooling',
            severity: 'PASS',
            title: 'Tool Count Within Machine ATC Capacity',
            lineNumber: null,
            affectedMovementId: null,
            measuredValue: parseResult.toolsDetected.length,
            limitValue: machine.toolChangerCapacity,
            unit: 'tools',
            limitSource: `cnc_machines:${machine.id}`,
            calculationMethod: 'atc_capacity_check',
            confidence: 'high',
            explanation: `Program tools (${parseResult.toolsDetected.join(', ')}) fit within ${machine.toolChangerCapacity}-pocket ATC.`,
            recommendation: null,
          });
        }
      }

      // Stock & Collision Simulation (voxel approximation when stock + tool diameter exist)
      let stockMin: [number, number, number] | null = input.stockBoxMm?.min || null;
      let stockMax: [number, number, number] | null = input.stockBoxMm?.max || null;
      if (!stockMin && input.cadFileId) {
        const cadAnalysis = geometryIntelligenceService.getLatestAnalysisForFile(input.cadFileId);
        if (cadAnalysis?.summary?.boundingBox) {
          stockMin = cadAnalysis.summary.boundingBox.min;
          stockMax = cadAnalysis.summary.boundingBox.max;
        }
      }

      let stockSimulation: StockSimulationResult = {
        status: 'unavailable',
        method: 'none',
        accuracyNote: 'Stock simulation unavailable: provide stock bounding box (or linked CAD part) and tool diameter.',
        stockDimensionsMm: null,
        voxelResolutionMm: null,
        initialVolumeMm3: null,
        removedVolumeMm3: null,
        remainingVolumeMm3: null,
        removalPercent: null,
        outOfStockCuttingMoves: 0,
        rapidStockInterferenceLines: [],
      };

      if (stockMin && stockMax && toolDia) {
        stockSimulation = runVoxelStockSimulation(geom, stockMin, stockMax, toolDia);
        if (stockSimulation.rapidStockInterferenceLines.length > 0) {
          addFinding({
            category: 'collision',
            severity: 'FAIL',
            title: 'Potential Rapid Move Through Uncut Stock',
            lineNumber: stockSimulation.rapidStockInterferenceLines[0],
            affectedMovementId: null,
            measuredValue: stockSimulation.rapidStockInterferenceLines.join(', '),
            limitValue: '0 rapid interferences',
            unit: 'lines',
            limitSource: 'voxel_stock_sweep',
            calculationMethod: 'voxel_rapid_stock_intersection',
            confidence: 'medium',
            explanation: `Rapid G00 traversal intersects uncut stock voxels at line(s): ${stockSimulation.rapidStockInterferenceLines.join(', ')}.`,
            recommendation: 'Verify Z retract clearance above stock top before XY rapid positioning.',
          });
        } else {
          addFinding({
            category: 'collision',
            severity: 'PASS',
            title: 'No Rapid-Through-Stock Interference Detected (Voxel Check)',
            lineNumber: null,
            affectedMovementId: null,
            measuredValue: 0,
            limitValue: 0,
            unit: 'interferences',
            limitSource: 'voxel_stock_sweep',
            calculationMethod: 'voxel_rapid_stock_intersection',
            confidence: 'medium',
            explanation: 'All rapid G00 moves clear uncut stock voxels. Fixture/holder geometry not modeled.',
            recommendation: null,
          });
        }
      } else {
        addFinding({
          category: 'collision',
          severity: 'INSUFFICIENT_DATA',
          title: 'Collision & Stock Simulation Incomplete',
          lineNumber: null,
          affectedMovementId: null,
          measuredValue: null,
          limitValue: null,
          unit: null,
          limitSource: 'stock_and_tool_geometry',
          calculationMethod: 'voxel_stock_availability_check',
          confidence: 'high',
          explanation: 'Stock dimensions (or linked CAD model) and tool diameter are required for voxel material removal and rapid-through-stock collision screening.',
          recommendation: 'Provide stock bounds and tool diameter, or link an inspected CAD part.',
        });
      }

      // Compute final outcome status
      const hasMachineFail = findings.some(
        (f) => ['travel', 'spindle', 'feed', 'tooling'].includes(f.category) && f.severity === 'FAIL'
      );
      const hasAnyFail = findings.some((f) => f.severity === 'FAIL');
      const hasInsufficient = !machine || (travelStatus === 'INSUFFICIENT_DATA' && spindleStatus === 'INSUFFICIENT_DATA');
      const hasWarn = findings.some((f) => f.severity === 'WARNING');

      const overallStatus: CamOverallStatus = hasMachineFail
        ? 'Machine incompatible'
        : hasAnyFail
        ? 'Requires correction'
        : hasInsufficient
        ? 'Insufficient information'
        : hasWarn
        ? 'Ready for simulation'
        : 'Ready for engineering review';

      const inspectionId = `cam-${randomUUID().slice(0, 10)}`;
      const now = new Date().toISOString();

      const report = {
        fileId: file.id,
        fileName: file.originalFilename,
        fileChecksum: file.checksum,
        parserVersion: parseResult.parserVersion,
        dialect: parseResult.dialect,
        dialectAssumptions: parseResult.dialectAssumptions,
        programSummary: {
          totalSourceLines: parseResult.totalSourceLines,
          nonEmptyProgramLines: parseResult.nonEmptyProgramLines,
          hasProgramEnd: parseResult.hasProgramEnd,
          units: parseResult.units,
          unitsAssumed: parseResult.unitsAssumed,
          toolsDetected: parseResult.toolsDetected,
          wcsUsed: parseResult.wcsUsed,
          unsupportedCount: parseResult.unsupportedInstructions.length,
        },
        toolpathSummary: {
          totalDistanceMm: geom.totalDistanceMm,
          cuttingDistanceMm: geom.cuttingDistanceMm,
          rapidDistanceMm: geom.rapidDistanceMm,
          arcDistanceMm: geom.arcDistanceMm,
          axisDistanceMm: geom.axisDistanceMm,
          toolChangeCount: geom.toolChangeCount,
          rapidMoveCount: geom.rapidMoveCount,
          cuttingMoveCount: geom.cuttingMoveCount,
          arcMoveCount: geom.arcMoveCount,
          boundingBoxMm: geom.boundingBoxMm,
        },
        cycleTimeSummary: {
          estimatedCycleTimeSec: geom.estimatedCycleTimeSec,
          cuttingTimeSec: geom.cuttingTimeSec,
          nonCuttingTimeSec: geom.nonCuttingTimeSec,
          assumptions: [
            `Rapid traverse rate assumed/used: ${rapidRate} mm/min`,
            'Nominal tool change duration: 6.0 s per M06',
          ],
        },
        machineCompatibility: {
          machineId: machine.id,
          machineName: `${machine.manufacturer} ${machine.model}`,
          travelStatus,
          spindleStatus,
          feedStatus,
          toolingStatus,
        },
        cuttingPhysics,
        collisionStatus:
          stockSimulation.status === 'completed'
            ? 'Voxel rapid-vs-stock check completed (fixture/holder geometry not modeled)'
            : 'Incomplete (stock or tool geometry missing)',
        stockSimulation,
        overallStatus,
      };

      runInTransaction(() => {
        this.db
          .prepare(
            `INSERT INTO cam_gcode_inspections (
              id, file_id, project_id, source_file_checksum, parser_version, dialect,
              machine_id, material_id, cad_file_id, overall_status,
              parse_summary_json, toolpath_summary_json, machine_compatibility_json,
              cutting_physics_json, stock_simulation_json, report_json,
              created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            inspectionId,
            file.id,
            file.projectId,
            file.checksum,
            parseResult.parserVersion,
            parseResult.dialect,
            machine.id,
            material?.id || null,
            input.cadFileId || null,
            overallStatus,
            JSON.stringify(report.programSummary),
            JSON.stringify(report.toolpathSummary),
            JSON.stringify(report.machineCompatibility),
            JSON.stringify(cuttingPhysics),
            JSON.stringify(stockSimulation),
            JSON.stringify(report),
            input.actorUserId,
            now
          );

        const insFinding = this.db.prepare(
          `INSERT INTO cam_inspection_findings (
            id, inspection_id, category, severity, title, line_number,
            affected_movement_id, measured_value, limit_value, unit,
            limit_source, calculation_method, confidence, explanation, recommendation
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        );
        for (const fd of findings) {
          insFinding.run(
            `${inspectionId}-${fd.id}`,
            inspectionId,
            fd.category,
            fd.severity,
            fd.title,
            fd.lineNumber,
            fd.affectedMovementId,
            fd.measuredValue !== null ? String(fd.measuredValue) : null,
            fd.limitValue !== null ? String(fd.limitValue) : null,
            fd.unit,
            fd.limitSource,
            fd.calculationMethod,
            fd.confidence,
            fd.explanation,
            fd.recommendation
          );
        }

        recordAuditEvent(
          {
            userId: input.actorUserId,
            projectId: file.projectId,
            actionType: 'cam_gcode_inspection_completed',
            entityType: 'cam_gcode_inspection',
            entityId: inspectionId,
            actionSummary: `Completed CAM G-code inspection for "${file.originalFilename}": ${overallStatus}`,
          },
          this.db
        );
      });

      return this.getInspectionById(inspectionId);
    }

    // No machine selected path: persist honest "Insufficient information" or "Requires correction"
    const hasAnyFail = findings.some((f) => f.severity === 'FAIL');
    const overallStatus: CamOverallStatus = hasAnyFail ? 'Requires correction' : 'Insufficient information';
    const inspectionId = `cam-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    const report = {
      fileId: file.id,
      fileName: file.originalFilename,
      fileChecksum: file.checksum,
      parserVersion: parseResult.parserVersion,
      dialect: parseResult.dialect,
      dialectAssumptions: parseResult.dialectAssumptions,
      programSummary: {
        totalSourceLines: parseResult.totalSourceLines,
        nonEmptyProgramLines: parseResult.nonEmptyProgramLines,
        hasProgramEnd: parseResult.hasProgramEnd,
        units: parseResult.units,
        unitsAssumed: parseResult.unitsAssumed,
        toolsDetected: parseResult.toolsDetected,
        wcsUsed: parseResult.wcsUsed,
        unsupportedCount: parseResult.unsupportedInstructions.length,
      },
      toolpathSummary: {
        totalDistanceMm: geom.totalDistanceMm,
        cuttingDistanceMm: geom.cuttingDistanceMm,
        rapidDistanceMm: geom.rapidDistanceMm,
        arcDistanceMm: geom.arcDistanceMm,
        axisDistanceMm: geom.axisDistanceMm,
        toolChangeCount: geom.toolChangeCount,
        rapidMoveCount: geom.rapidMoveCount,
        cuttingMoveCount: geom.cuttingMoveCount,
        arcMoveCount: geom.arcMoveCount,
        boundingBoxMm: geom.boundingBoxMm,
      },
      cycleTimeSummary: {
        estimatedCycleTimeSec: geom.estimatedCycleTimeSec,
        cuttingTimeSec: geom.cuttingTimeSec,
        nonCuttingTimeSec: geom.nonCuttingTimeSec,
        assumptions: [`Rapid traverse rate assumed: ${rapidRate} mm/min`, 'Nominal tool change: 6.0 s'],
      },
      machineCompatibility: {
        machineId: null,
        machineName: null,
        travelStatus: 'INSUFFICIENT_DATA',
        spindleStatus: 'INSUFFICIENT_DATA',
        feedStatus: 'INSUFFICIENT_DATA',
        toolingStatus: 'INSUFFICIENT_DATA',
      },
      cuttingPhysics: { basisNote: 'Machine & material not specified' },
      collisionStatus: 'Incomplete (machine, stock, and tool geometry missing)',
      stockSimulation: { status: 'unavailable', method: 'none', accuracyNote: 'Machine and stock not provided.' },
      overallStatus,
    };

    runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO cam_gcode_inspections (
            id, file_id, project_id, source_file_checksum, parser_version, dialect,
            machine_id, material_id, cad_file_id, overall_status,
            parse_summary_json, toolpath_summary_json, machine_compatibility_json,
            cutting_physics_json, stock_simulation_json, report_json,
            created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          inspectionId,
          file.id,
          file.projectId,
          file.checksum,
          parseResult.parserVersion,
          parseResult.dialect,
          material?.id || null,
          input.cadFileId || null,
          overallStatus,
          JSON.stringify(report.programSummary),
          JSON.stringify(report.toolpathSummary),
          JSON.stringify(report.machineCompatibility),
          JSON.stringify(report.cuttingPhysics),
          JSON.stringify(report.stockSimulation),
          JSON.stringify(report),
          input.actorUserId,
          now
        );

      const insFinding = this.db.prepare(
        `INSERT INTO cam_inspection_findings (
          id, inspection_id, category, severity, title, line_number,
          affected_movement_id, measured_value, limit_value, unit,
          limit_source, calculation_method, confidence, explanation, recommendation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      );
      for (const fd of findings) {
        insFinding.run(
          `${inspectionId}-${fd.id}`,
          inspectionId,
          fd.category,
          fd.severity,
          fd.title,
          fd.lineNumber,
          fd.affectedMovementId,
          fd.measuredValue !== null ? String(fd.measuredValue) : null,
          fd.limitValue !== null ? String(fd.limitValue) : null,
          fd.unit,
          fd.limitSource,
          fd.calculationMethod,
          fd.confidence,
          fd.explanation,
          fd.recommendation
        );
      }
    });

    return this.getInspectionById(inspectionId);
  }

  public getInspectionById(inspectionId: string): any | null {
    const row = this.db.prepare('SELECT * FROM cam_gcode_inspections WHERE id = ? LIMIT 1;').get(inspectionId) as any;
    if (!row) return null;
    const findings = (
      this.db
        .prepare('SELECT * FROM cam_inspection_findings WHERE inspection_id = ? ORDER BY id ASC;')
        .all(inspectionId) as any[]
    ).map((f) => ({
      id: f.id,
      category: f.category,
      severity: f.severity,
      title: f.title,
      lineNumber: f.line_number ?? null,
      affectedMovementId: f.affected_movement_id || null,
      measuredValue: f.measured_value ?? null,
      limitValue: f.limit_value ?? null,
      unit: f.unit || null,
      limitSource: f.limit_source,
      calculationMethod: f.calculation_method,
      confidence: f.confidence,
      explanation: f.explanation,
      recommendation: f.recommendation || null,
    }));

    return {
      id: row.id,
      fileId: row.file_id,
      projectId: row.project_id,
      sourceFileChecksum: row.source_file_checksum,
      parserVersion: row.parser_version,
      dialect: row.dialect,
      machineId: row.machine_id || null,
      materialId: row.material_id || null,
      cadFileId: row.cad_file_id || null,
      overallStatus: row.overall_status,
      parseSummary: JSON.parse(row.parse_summary_json || '{}'),
      toolpathSummary: JSON.parse(row.toolpath_summary_json || '{}'),
      machineCompatibility: JSON.parse(row.machine_compatibility_json || '{}'),
      cuttingPhysics: JSON.parse(row.cutting_physics_json || '{}'),
      stockSimulation: JSON.parse(row.stock_simulation_json || '{}'),
      report: JSON.parse(row.report_json || '{}'),
      findings,
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
  }

  public listInspectionsForFile(fileId: string): any[] {
    const rows = this.db
      .prepare('SELECT id FROM cam_gcode_inspections WHERE file_id = ? ORDER BY created_at DESC;')
      .all(fileId) as Array<{ id: string }>;
    return rows.map((r) => this.getInspectionById(r.id)).filter(Boolean);
  }

  public getParsedProgramAndToolpath(fileId: string): {
    parseResult: GcodeParseResult;
    toolpath: ToolpathGeometrySummary;
  } {
    const { buffer } = fileStorageService.readVerifiedFile(fileId);
    const parseResult = parseGcodeProgram(buffer.toString('utf8'));
    const toolpath = buildToolpathGeometry(parseResult);
    return { parseResult, toolpath };
  }
}

export const camInspectionService = new CamInspectionService();
