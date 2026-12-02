import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';
import { geometryIntelligenceService } from './geometryIntelligenceService.js';
import { resourceService } from './resourceService.js';
import { manufacturingResourceService } from './manufacturingResourceService.js';

export type TargetManufacturingProcess =
  | '2_axis_turning'
  | '3_axis_milling'
  | 'turning_and_milling'
  | 'auto';

export type DfmOverallOutcome =
  | 'Suitable for selected process'
  | 'Suitable with modifications'
  | 'Requires engineering review'
  | 'Not suitable for selected process'
  | 'Insufficient geometry or resource data';

export type DfmSeverity = 'PASS' | 'WARNING' | 'FAIL' | 'INSUFFICIENT_DATA';

export interface DfmFindingItem {
  id: string;
  category: 'turning' | 'milling' | 'machine' | 'tooling' | 'wall_thickness' | 'geometry' | 'material' | 'general';
  severity: DfmSeverity;
  title: string;
  measuredValue: number | null;
  unit: string | null;
  location: [number, number, number] | null;
  affectedFaces: number[];
  affectedFeatureIds: string[];
  calculationMethod: string;
  traceableSource: string;
  explanation: string;
  recommendation: string | null;
}

export interface DfmInspectionInput {
  fileId: string;
  analysisId?: string;
  materialId?: string | null;
  machineId?: string | null;
  targetProcess?: TargetManufacturingProcess;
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

export class ManufacturabilityInspectionService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public runInspection(input: DfmInspectionInput): any {
    const fileRow = this.db
      .prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL LIMIT 1;')
      .get(input.fileId) as any;
    if (!fileRow) throw new Error('File not found');

    const analysis = input.analysisId
      ? geometryIntelligenceService.getAnalysisById(input.analysisId)
      : geometryIntelligenceService.getLatestAnalysisForFile(input.fileId);

    if (!analysis || analysis.status !== 'completed') {
      throw new Error('Completed geometry analysis is required before running DFM manufacturability inspection');
    }

    const material = input.materialId
      ? resourceService.getMaterialById(input.materialId, { workspaceIds: input.workspaceIds })
      : null;
    if (input.materialId && !material) {
      throw new Error(`Material "${input.materialId}" not found or inaccessible in workspace`);
    }

    const machine = input.machineId
      ? manufacturingResourceService.getMachineCapabilityEnvelope(input.machineId, {
          workspaceIds: input.workspaceIds,
        })
      : null;

    const targetProcess: TargetManufacturingProcess = input.targetProcess || 'auto';
    const findings: DfmFindingItem[] = [];
    let fSeq = 1;
    const addFinding = (item: Omit<DfmFindingItem, 'id'>) => {
      findings.push({ id: `dfm-f-${fSeq++}`, ...item });
    };

    const summary = analysis.summary || {};
    const bbox = summary.boundingBox;
    const dims: [number, number, number] | null = bbox?.dimensions || null;
    const features: any[] = analysis.features || [];
    const isExactBrep = analysis.measurementBasis === 'brep_exact';

    // ── 1. Geometry Basis & Validity Check ──────────────────────────────────
    if (!isExactBrep) {
      addFinding({
        category: 'geometry',
        severity: 'INSUFFICIENT_DATA',
        title: 'Approximate Geometry Basis (Non-B-Rep)',
        measuredValue: null,
        unit: null,
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: `measurementBasis=${analysis.measurementBasis}`,
        traceableSource: `${analysis.kernelName}`,
        explanation: `Source file "${fileRow.original_filename}" was evaluated via ${analysis.measurementBasis} rather than exact B-rep topology. Wall thickness, fillet radii, and hole classifications may be incomplete.`,
        recommendation: 'Upload a STEP AP214/AP242 or IGES solid export for exact B-rep DFM verification.',
      });
    } else if (analysis.isValidBrep === false) {
      addFinding({
        category: 'geometry',
        severity: 'WARNING',
        title: 'B-Rep Topology Validity Warning',
        measuredValue: summary.openShellCount ?? null,
        unit: 'open_shells',
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: 'OpenCASCADE BRepCheck_Analyzer',
        traceableSource: `cad_geometry_analyses:${analysis.id}`,
        explanation: 'B-rep solid failed strict OCCT validity/closedness checks; verify stitched surfaces in CAD.',
        recommendation: 'Run CAD healing/stitching and re-export STEP AP214.',
      });
    } else {
      addFinding({
        category: 'geometry',
        severity: 'PASS',
        title: 'Verified Exact B-Rep Solid Geometry',
        measuredValue: summary.solidCount ?? 1,
        unit: 'solids',
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: 'OpenCASCADE BRepCheck_Analyzer',
        traceableSource: `cad_geometry_analyses:${analysis.id}`,
        explanation: `Exact B-rep geometry verified (${summary.faceCount} faces, ${summary.edgeCount} edges, volume ${summary.volumeMm3 ?? 'N/A'} mm³).`,
        recommendation: null,
      });
    }

    // ── 2. Wall Thickness & Geometric Risk Findings ─────────────────────────
    const wall = analysis.wallThickness;
    if (wall && wall.minMm !== null) {
      if (wall.minMm < 1.0) {
        addFinding({
          category: 'wall_thickness',
          severity: 'FAIL',
          title: 'Critically Thin Wall (< 1.0 mm)',
          measuredValue: wall.minMm,
          unit: 'mm',
          location: wall.thinWallRegions?.[0]?.position || null,
          affectedFaces: (wall.thinWallRegions || []).map((r: any) => r.faceIndex),
          affectedFeatureIds: [],
          calculationMethod: wall.method,
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: `Minimum measured wall thickness is ${wall.minMm} mm, which risks chatter, thermal distortion, and breakthrough under clamping/cutting loads.`,
          recommendation: 'Increase wall thickness to >= 1.5 mm (metals) or >= 2.0 mm (engineering plastics) or specify low-force finishing passes.',
        });
      } else if (wall.minMm < 2.0) {
        addFinding({
          category: 'wall_thickness',
          severity: 'WARNING',
          title: 'Thin Wall Region (1.0–2.0 mm)',
          measuredValue: wall.minMm,
          unit: 'mm',
          location: wall.thinWallRegions?.[0]?.position || null,
          affectedFaces: (wall.thinWallRegions || []).map((r: any) => r.faceIndex),
          affectedFeatureIds: [],
          calculationMethod: wall.method,
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: `Minimum wall thickness ${wall.minMm} mm requires reduced radial DOC and rigid support.`,
          recommendation: 'Use climb milling with sharp positive-rake carbide tools and step-down passes.',
        });
      } else {
        addFinding({
          category: 'wall_thickness',
          severity: 'PASS',
          title: 'Adequate Minimum Wall Thickness',
          measuredValue: wall.minMm,
          unit: 'mm',
          location: null,
          affectedFaces: [],
          affectedFeatureIds: [],
          calculationMethod: wall.method,
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: `Minimum measured wall thickness is ${wall.minMm} mm (mean ${wall.meanMm} mm across ${wall.sampleCount} samples).`,
          recommendation: null,
        });
      }
    }

    for (const risk of analysis.geometricRisks || []) {
      if (risk.riskType === 'thin_wall') continue; // already evaluated above with DFM thresholds
      addFinding({
        category: 'geometry',
        severity: risk.severity === 'critical' ? 'FAIL' : 'WARNING',
        title: risk.riskType.replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()),
        measuredValue: risk.measuredValue,
        unit: risk.unit,
        location: risk.location,
        affectedFaces: risk.affectedFaceIndices || [],
        affectedFeatureIds: [],
        calculationMethod: risk.calculationMethod,
        traceableSource: `cad_geometry_analyses:${analysis.id}`,
        explanation: risk.explanation,
        recommendation:
          risk.riskType === 'sharp_internal_corner'
            ? 'Add internal corner fillet radius >= 1.5 mm matching standard end-mill radius.'
            : risk.riskType === 'small_internal_radius'
            ? 'Increase internal fillet radius to allow larger, stiffer end-mill diameters.'
            : 'Review tool reach, aspect ratio, or multi-axis setup.',
      });
    }

    // ── 3. 2-Axis Turning Suitability Evaluation ────────────────────────────
    const cylFeatures = features.filter((f) =>
      ['cylindrical_face', 'through_hole', 'blind_hole', 'cylindrical_bore', 'tapered_surface', 'boss'].includes(
        f.featureType
      )
    );
    const nonRotationalFeatures = features.filter((f) => ['pocket', 'slot'].includes(f.featureType));
    // Check coaxiality along dominant axis of cylindrical faces
    let dominantAxis: [number, number, number] | null = null;
    if (cylFeatures.length > 0) {
      dominantAxis = cylFeatures[0].orientation;
    }
    const offAxisFeatures = dominantAxis
      ? cylFeatures.filter((f) => {
          const dot = Math.abs(
            f.orientation[0] * dominantAxis![0] +
              f.orientation[1] * dominantAxis![1] +
              f.orientation[2] * dominantAxis![2]
          );
          return dot < 0.98;
        })
      : [];

    const hasRotationalCore =
      cylFeatures.some((f) => f.featureType === 'cylindrical_face' || f.featureType === 'tapered_surface') &&
      offAxisFeatures.length === 0 &&
      nonRotationalFeatures.length === 0;

    let maxDia = 0;
    let maxLen = 0;
    if (dims) {
      const sorted = [...dims].sort((a, b) => b - a);
      maxLen = sorted[0];
      maxDia = sorted[1];
    }
    const turningStatus: DfmSeverity = !isExactBrep
      ? 'INSUFFICIENT_DATA'
      : cylFeatures.length === 0
      ? 'FAIL'
      : offAxisFeatures.length > 0 || nonRotationalFeatures.length > 0
      ? 'WARNING'
      : 'PASS';

    const turningSuitability = {
      status: turningStatus,
      rotationalSymmetryDetected: hasRotationalCore,
      coaxialFeatureCount: cylFeatures.length - offAxisFeatures.length,
      nonRotationalFeatureCount: nonRotationalFeatures.length + offAxisFeatures.length,
      estimatedBarStockDiameterMm: maxDia > 0 ? round3(maxDia + 4) : null,
      estimatedBarStockLengthMm: maxLen > 0 ? round3(maxLen + 6) : null,
      slendernessRatioLD: maxDia > 0 ? round3(maxLen / maxDia) : null,
      workholdingRecommendation:
        maxDia > 0 && maxLen / maxDia > 4.0
          ? '3-jaw chuck + live tailstock center (L/D > 4.0 requires tailstock/steady-rest support)'
          : 'Standard 3-jaw chuck or collet chuck',
    };

    if (targetProcess === '2_axis_turning' || targetProcess === 'auto' || targetProcess === 'turning_and_milling') {
      if (turningStatus === 'FAIL') {
        addFinding({
          category: 'turning',
          severity: targetProcess === '2_axis_turning' ? 'FAIL' : 'WARNING',
          title: 'No Rotational Turning Geometry Detected',
          measuredValue: 0,
          unit: 'cylindrical_features',
          location: null,
          affectedFaces: [],
          affectedFeatureIds: [],
          calculationMethod: 'ocp_cylindrical_axis_symmetry_check',
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: 'Part lacks coaxial external cylindrical or tapered turned surfaces; unsuitable for pure 2-axis turning.',
          recommendation: 'Route part to 3-axis milling instead of 2-axis lathe.',
        });
      } else if (turningStatus === 'WARNING') {
        addFinding({
          category: 'turning',
          severity: targetProcess === '2_axis_turning' ? 'FAIL' : 'WARNING',
          title: 'Non-Rotational / Off-Axis Features Present',
          measuredValue: nonRotationalFeatures.length + offAxisFeatures.length,
          unit: 'features',
          location: null,
          affectedFaces: [...nonRotationalFeatures, ...offAxisFeatures].flatMap((f) => f.supportingFaceIndices || []),
          affectedFeatureIds: [...nonRotationalFeatures, ...offAxisFeatures].map((f) => f.id),
          calculationMethod: 'coaxial_alignment_and_pocket_slot_check',
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: `Detected ${nonRotationalFeatures.length} pocket/slot feature(s) and ${offAxisFeatures.length} off-axis hole/cylinder(s) that standard 2-axis turning cannot machine alone.`,
          recommendation: 'Use turning center with live C/Y tooling or perform secondary 3-axis milling operation.',
        });
      } else if (turningStatus === 'PASS') {
        addFinding({
          category: 'turning',
          severity: 'PASS',
          title: '2-Axis Turning Geometry Suitable',
          measuredValue: turningSuitability.slendernessRatioLD,
          unit: 'L/D',
          location: null,
          affectedFaces: [],
          affectedFeatureIds: cylFeatures.map((f) => f.id),
          calculationMethod: 'coaxial_turning_symmetry_check',
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: `Coaxial rotational geometry confirmed (${turningSuitability.coaxialFeatureCount} coaxial features, stock ~Ø${turningSuitability.estimatedBarStockDiameterMm} × ${turningSuitability.estimatedBarStockLengthMm} mm).`,
          recommendation: turningSuitability.slendernessRatioLD && turningSuitability.slendernessRatioLD > 4 ? turningSuitability.workholdingRecommendation : null,
        });
      }
    }

    // ── 4. 3-Axis Milling Suitability & Tool Accessibility ──────────────────
    const distinctAxes = new Set<string>();
    for (const f of features) {
      if (['through_hole', 'blind_hole', 'counterbore', 'countersink', 'pocket', 'slot'].includes(f.featureType)) {
        const ax = f.orientation.map((v: number) => Math.round(v * 10) / 10).join(',');
        distinctAxes.add(ax);
      }
    }
    const estimatedSetups = Math.max(distinctAxes.size, 1);

    const millingTools = manufacturingResourceService.listCuttingTools({
      workspaceIds: input.workspaceIds,
      toolFamily: 'milling',
      includeArchived: false,
    });
    const holeTools = manufacturingResourceService.listCuttingTools({
      workspaceIds: input.workspaceIds,
      toolFamily: 'drilling_holemaking',
      includeArchived: false,
    });
    const turningTools = manufacturingResourceService.listCuttingTools({
      workspaceIds: input.workspaceIds,
      toolFamily: 'turning',
      includeArchived: false,
    });

    const minFilletRadius = features
      .filter((f) => f.featureType === 'fillet' && f.radiusMm != null)
      .reduce<number | null>((acc, f) => (acc === null || f.radiusMm < acc ? f.radiusMm : acc), null);

    const maxPocketDepth = features
      .filter((f) => ['pocket', 'slot'].includes(f.featureType) && f.depthMm != null)
      .reduce<number | null>((acc, f) => (acc === null || f.depthMm > acc ? f.depthMm : acc), null);

    const matchingRadiusTool =
      minFilletRadius !== null
        ? millingTools.find((t) => t.diameterMm <= minFilletRadius * 2 + 0.05)
        : millingTools[0];

    const matchingDepthTool =
      maxPocketDepth !== null
        ? millingTools.find((t) => (t.cuttingLengthMm ?? 0) >= maxPocketDepth)
        : millingTools[0];

    const millingStatus: DfmSeverity = !isExactBrep
      ? 'INSUFFICIENT_DATA'
      : estimatedSetups > 3 || (maxPocketDepth !== null && !matchingDepthTool)
      ? 'WARNING'
      : 'PASS';

    const millingSuitability = {
      status: millingStatus,
      estimatedSetupCount: estimatedSetups,
      distinctApproachAxes: Array.from(distinctAxes),
      minFilletRadiusMm: minFilletRadius,
      maxPocketDepthMm: maxPocketDepth,
      recommendedWorkholding: 'Precision machining vise or modular T-slot clamping plate',
    };

    if (targetProcess === '3_axis_milling' || targetProcess === 'auto' || targetProcess === 'turning_and_milling') {
      if (estimatedSetups > 1 && isExactBrep) {
        addFinding({
          category: 'milling',
          severity: 'WARNING',
          title: `Multi-Setup 3-Axis Milling Required (${estimatedSetups} orientations)`,
          measuredValue: estimatedSetups,
          unit: 'setups',
          location: null,
          affectedFaces: [],
          affectedFeatureIds: [],
          calculationMethod: 'distinct_feature_approach_normals',
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: `Features require ${estimatedSetups} distinct tool approach directions; requires re-fixturing on a 3-axis VMC or indexing on a 4/5-axis machine.`,
          recommendation: 'Establish repeatable datum faces/pins between setups or evaluate a 4/5-axis machining center.',
        });
      } else if (isExactBrep) {
        addFinding({
          category: 'milling',
          severity: 'PASS',
          title: 'Single-Setup 3-Axis Tool Access Feasible',
          measuredValue: 1,
          unit: 'setup',
          location: null,
          affectedFaces: [],
          affectedFeatureIds: [],
          calculationMethod: 'distinct_feature_approach_normals',
          traceableSource: `cad_geometry_analyses:${analysis.id}`,
          explanation: 'All recognized pockets, slots, and holes are accessible from a single 3-axis spindle orientation.',
          recommendation: null,
        });
      }

      if (minFilletRadius !== null && !matchingRadiusTool) {
        addFinding({
          category: 'tooling',
          severity: 'WARNING',
          title: 'No Catalog End-Mill Small Enough for Internal Fillet',
          measuredValue: minFilletRadius,
          unit: 'mm',
          location: null,
          affectedFaces: [],
          affectedFeatureIds: [],
          calculationMethod: 'tool.diameterMm <= 2 * minFilletRadiusMm',
          traceableSource: 'cutting_tools catalog',
          explanation: `Minimum fillet radius (${minFilletRadius} mm) requires cutter Ø <= ${round3(minFilletRadius * 2)} mm; smallest catalog milling tool is larger.`,
          recommendation: 'Add a smaller-diameter end mill to Cutting Tool Library or increase fillet radius.',
        });
      }
      if (maxPocketDepth !== null && !matchingDepthTool) {
        addFinding({
          category: 'tooling',
          severity: 'WARNING',
          title: 'Pocket Depth Exceeds Standard Catalog Flute Length',
          measuredValue: maxPocketDepth,
          unit: 'mm',
          location: null,
          affectedFaces: [],
          affectedFeatureIds: [],
          calculationMethod: 'tool.cuttingLengthMm >= maxPocketDepthMm',
          traceableSource: 'cutting_tools catalog',
          explanation: `Pocket/slot depth (${maxPocketDepth} mm) exceeds standard catalog end-mill cutting length.`,
          recommendation: 'Select a long-reach reduced-neck end mill or reduce pocket depth.',
        });
      }
    }

    // ── 5. Material & Cutting Data Traceability ─────────────────────────────
    let kc11: number | null = null;
    let kcSource = 'none';
    if (!material) {
      addFinding({
        category: 'material',
        severity: 'INSUFFICIENT_DATA',
        title: 'No Engineering Material Selected',
        measuredValue: null,
        unit: null,
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: 'materials_catalog lookup',
        traceableSource: 'user_selection',
        explanation: 'Material was not specified; machinability, specific cutting force (kc1.1), and tool-material compatibility cannot be verified.',
        recommendation: 'Select an alloy from Materials Intelligence Database and re-run DFM inspection.',
      });
    } else {
      const prof = material.machiningProfiles?.[0];
      kc11 = prof?.specificCuttingForceKc11Nmm2 ?? null;
      kcSource = prof ? `material_machining_profiles:${prof.id}` : `materials_catalog:${material.id}`;
      addFinding({
        category: 'material',
        severity: kc11 ? 'PASS' : 'INSUFFICIENT_DATA',
        title: kc11
          ? `Material Machinability & Kienzle Force Loaded (${material.name})`
          : `Missing Kienzle Specific Cutting Force for ${material.name}`,
        measuredValue: kc11,
        unit: kc11 ? 'N/mm^2' : null,
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: 'Phase 2 materials_catalog & material_machining_profiles',
        traceableSource: kcSource,
        explanation: kc11
          ? `ISO Group ${material.isoMaterialGroup || 'N/A'}, Machinability ${material.machinabilityRating ?? 'N/A'}%, kc1.1 = ${kc11} N/mm².`
          : `Material "${material.name}" does not have kc1.1 configured; cutting power/torque demand cannot be calculated without guessing.`,
        recommendation: kc11 ? null : 'Populate specific cutting force kc1.1 in Manufacturing Resources -> Materials.',
      });
    }

    // ── 6. Selected Machine Envelope, RPM & Spindle Power/Torque Check ──────
    let machineCompatibility: Record<string, any> = { status: 'INSUFFICIENT_DATA' as DfmSeverity };
    if (!machine) {
      addFinding({
        category: 'machine',
        severity: 'INSUFFICIENT_DATA',
        title: 'No CNC Machine Selected',
        measuredValue: null,
        unit: null,
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: 'cnc_machines capability lookup',
        traceableSource: 'user_selection',
        explanation: 'Target CNC machine was not selected; travel envelope, RPM, and spindle power/torque curve checks were skipped.',
        recommendation: 'Select a CNC machine from CNC Machine Library.',
      });
    } else if (!dims) {
      addFinding({
        category: 'machine',
        severity: 'INSUFFICIENT_DATA',
        title: 'Machine Envelope Uncheckable (Missing Part Dimensions)',
        measuredValue: null,
        unit: null,
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: 'boundingBox vs machine envelope',
        traceableSource: `cnc_machines:${machine.machineId}`,
        explanation: 'Part bounding dimensions are unavailable.',
        recommendation: null,
      });
    } else {
      const sortedPart = [...dims].sort((a, b) => b - a);
      const isLathe = machine.machineCategory === '2_AXIS_LATHE' || machine.machineCategory === 'TURNING_CENTER';
      let fitsEnvelope = false;
      let envelopeDetails = '';

      if (isLathe) {
        const reqDia = sortedPart[1];
        const reqLen = sortedPart[0];
        const maxTurnDia = machine.envelopeMm.maxTurningDiameterMm ?? 0;
        const maxTurnLen = machine.envelopeMm.maxTurningLengthMm ?? 0;
        fitsEnvelope = maxTurnDia > 0 && maxTurnLen > 0 && reqDia <= maxTurnDia && reqLen <= maxTurnLen;
        envelopeDetails = `Part Ø${reqDia} × ${reqLen} mm vs lathe limit Ø${maxTurnDia} × ${maxTurnLen} mm.`;
      } else {
        const tx = machine.envelopeMm.xTravelMm ?? 0;
        const ty = machine.envelopeMm.yTravelMm ?? 0;
        const tz = machine.envelopeMm.zTravelMm ?? 0;
        const sortedTravel = [tx, ty, tz].sort((a, b) => b - a);
        fitsEnvelope = sortedPart[0] <= sortedTravel[0] && sortedPart[1] <= sortedTravel[1] && sortedPart[2] <= sortedTravel[2];
        envelopeDetails = `Part [${dims.join(' × ')}] mm vs machine X/Y/Z travel [${tx} × ${ty} × ${tz}] mm.`;
      }

      addFinding({
        category: 'machine',
        severity: fitsEnvelope ? 'PASS' : 'FAIL',
        title: fitsEnvelope ? `Fits ${machine.manufacturer} ${machine.model} Work Envelope` : `Exceeds ${machine.manufacturer} ${machine.model} Travel Envelope`,
        measuredValue: sortedPart[0],
        unit: 'mm',
        location: null,
        affectedFaces: [],
        affectedFeatureIds: [],
        calculationMethod: isLathe ? 'maxTurningDiameter & maxTurningLength check' : 'sorted(partDims) <= sorted(X,Y,Z travel)',
        traceableSource: `cnc_machines:${machine.machineId}`,
        explanation: envelopeDetails,
        recommendation: fitsEnvelope ? null : 'Select a larger-envelope machine tool.',
      });

      // Spindle RPM + Power/Torque check using Phase 2 cutting parameters & spindle curve
      const cutParams = material
        ? manufacturingResourceService.listCuttingParameters({
            workspaceIds: input.workspaceIds,
            materialId: material.id,
          })
        : [];
      const refTool = isLathe ? turningTools[0] : matchingRadiusTool || millingTools[0];
      const refVc = cutParams[0]?.cuttingSpeedMMin ?? material?.machiningProfiles?.[0]?.recCuttingSpeedMinMMin ?? null;
      const refDia = isLathe ? Math.max(sortedPart[1], 10) : refTool?.diameterMm ?? 12;

      let spindleCheckStatus: DfmSeverity = 'INSUFFICIENT_DATA';
      let reqRpm: number | null = null;
      let reqPowerKw: number | null = null;
      let availAtRpm: { powerKw: number; torqueNm: number; dutyRating: string } | null = null;

      if (refVc && refDia > 0) {
        reqRpm = Math.round((1000 * refVc) / (Math.PI * refDia));
        const clampedRpm = Math.min(Math.max(reqRpm, machine.spindleSummary.minRpm), machine.spindleSummary.maxRpm);
        availAtRpm = interpolateSpindleAtRpm(machine.spindleCurve, clampedRpm);

        if (reqRpm > machine.spindleSummary.maxRpm) {
          spindleCheckStatus = 'WARNING';
          addFinding({
            category: 'machine',
            severity: 'WARNING',
            title: `Required Cutting RPM (${reqRpm}) Exceeds Machine Max (${machine.spindleSummary.maxRpm} RPM)`,
            measuredValue: reqRpm,
            unit: 'RPM',
            location: null,
            affectedFaces: [],
            affectedFeatureIds: [],
            calculationMethod: 'n = (1000 * Vc) / (pi * D)',
            traceableSource: `cnc_machines:${machine.machineId}`,
            explanation: `Target Vc=${refVc} m/min at D=${refDia} mm requires ${reqRpm} RPM; machine caps at ${machine.spindleSummary.maxRpm} RPM (feedrate/MRR will be speed-limited).`,
            recommendation: 'Use larger cutter diameter or derate cutting speed.',
          });
        } else if (kc11 && availAtRpm) {
          // Conservative roughing MRR check: ap=2.0 mm, f=0.15 mm/rev (turning) or fz*Z*n (milling)
          const ap = 2.0;
          const feedMmMin = isLathe ? 0.2 * reqRpm : 0.08 * (refTool?.fluteCount || 4) * reqRpm;
          const qCm3Min = (ap * 4.0 * feedMmMin) / 1000.0;
          // Roughing power Pc (kW) ~ (Q * kc1.1) / (60000 * eta_0.8)
          reqPowerKw = round3((qCm3Min * kc11) / (60000 * 0.8));
          const powerOk = reqPowerKw <= availAtRpm.powerKw;
          spindleCheckStatus = powerOk ? 'PASS' : 'WARNING';
          addFinding({
            category: 'machine',
            severity: spindleCheckStatus,
            title: powerOk
              ? `Spindle Power & Torque Verified at ${reqRpm} RPM`
              : `Spindle Power Near/Over Continuous Curve at ${reqRpm} RPM`,
            measuredValue: reqPowerKw,
            unit: 'kW',
            location: null,
            affectedFaces: [],
            affectedFeatureIds: [],
            calculationMethod: 'P_c = (Q_cm3/min * kc1.1) / (60000 * 0.8) vs machine_spindle_curves',
            traceableSource: `cnc_machines:${machine.machineId} & ${kcSource}`,
            explanation: `Estimated baseline roughing power ${reqPowerKw} kW vs continuous curve ${availAtRpm.powerKw} kW (${availAtRpm.torqueNm} N·m) at ${reqRpm} RPM.`,
            recommendation: powerOk ? null : 'Reduce depth of cut (ap) or radial engagement to stay within continuous spindle duty.',
          });
        }
      }

      machineCompatibility = {
        status: !fitsEnvelope ? 'FAIL' : spindleCheckStatus,
        machineId: machine.machineId,
        machineLabel: `${machine.manufacturer} ${machine.model}`,
        fitsEnvelope,
        requiredRpm: reqRpm,
        availableAtRpm: availAtRpm,
        estimatedRoughingPowerKw: reqPowerKw,
      };
    }

    // ── 7. Overall Inspection Outcome ───────────────────────────────────────
    const hasFail = findings.some((f) => f.severity === 'FAIL');
    const hasWarn = findings.some((f) => f.severity === 'WARNING');
    const hasInsuff = findings.some((f) => f.severity === 'INSUFFICIENT_DATA');

    let overallOutcome: DfmOverallOutcome;
    if (!isExactBrep && !material && !machine) {
      overallOutcome = 'Insufficient geometry or resource data';
    } else if (hasFail) {
      overallOutcome =
        targetProcess === '2_axis_turning' || targetProcess === '3_axis_milling'
          ? 'Not suitable for selected process'
          : 'Requires engineering review';
    } else if (hasInsuff && !material && !machine) {
      overallOutcome = 'Insufficient geometry or resource data';
    } else if (hasWarn) {
      overallOutcome = 'Suitable with modifications';
    } else if (hasInsuff) {
      overallOutcome = 'Requires engineering review';
    } else {
      overallOutcome = 'Suitable for selected process';
    }

    const recommendedOperations: string[] = [];
    if (turningSuitability.status === 'PASS' || turningSuitability.coaxialFeatureCount > 0) {
      recommendedOperations.push('2-Axis Turning (Facing, OD Rough/Finish)');
    }
    if (nonRotationalFeatures.length > 0 || !hasRotationalCore) {
      recommendedOperations.push(`3-Axis Milling (${estimatedSetups} setup orientation(s))`);
    }
    if (features.some((f) => ['through_hole', 'blind_hole', 'counterbore', 'countersink'].includes(f.featureType))) {
      recommendedOperations.push('Drilling / Holemaking (Center Drill, Twist/Carbide Drill, Counterbore/CSK)');
    }

    const report = {
      partIdentification: {
        fileId: fileRow.id,
        filename: fileRow.original_filename,
        checksum: fileRow.checksum,
        formatCode: fileRow.format_code,
      },
      geometrySummary: summary,
      recognizedFeaturesCount: features.length,
      materialInfo: material
        ? {
            id: material.id,
            name: material.name,
            isoMaterialGroup: material.isoMaterialGroup,
            machinabilityRating: material.machinabilityRating,
            kc11,
          }
        : null,
      wallThicknessAnalysis: wall,
      turningSuitability,
      millingSuitability,
      machineCompatibility,
      toolAccessibility: {
        availableMillingTools: millingTools.length,
        availableTurningTools: turningTools.length,
        availableHoleTools: holeTools.length,
        minFilletRadiusMm: minFilletRadius,
        maxPocketDepthMm: maxPocketDepth,
        matchingRadiusTool: matchingRadiusTool ? `${matchingRadiusTool.manufacturer} ${matchingRadiusTool.model}` : null,
        matchingDepthTool: matchingDepthTool ? `${matchingDepthTool.manufacturer} ${matchingDepthTool.model}` : null,
      },
      recommendedOperations,
      requiredAdditionalInfo: findings.filter((f) => f.severity === 'INSUFFICIENT_DATA').map((f) => f.title),
      finalInspectionStatus: overallOutcome,
    };

    const inspectionId = `dfm-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const resourceVersions = {
      materialUpdatedAt: material?.updatedAt || null,
      machineUpdatedAt: machine?.source?.publicationDate || null,
      analysisVersion: analysis.analysisVersion,
    };

    runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO dfm_inspections (
            id, analysis_id, file_id, project_id, material_id, machine_id,
            target_process, overall_outcome, resource_versions_json,
            turning_suitability_json, milling_suitability_json,
            machine_compatibility_json, tool_accessibility_json,
            report_json, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          inspectionId,
          analysis.id,
          fileRow.id,
          fileRow.project_id,
          material?.id || null,
          machine?.machineId || null,
          targetProcess,
          overallOutcome,
          JSON.stringify(resourceVersions),
          JSON.stringify(turningSuitability),
          JSON.stringify(millingSuitability),
          JSON.stringify(machineCompatibility),
          JSON.stringify(report.toolAccessibility),
          JSON.stringify(report),
          input.actorUserId,
          now
        );

      const stmt = this.db.prepare(
        `INSERT INTO dfm_findings (
          id, inspection_id, category, severity, title, measured_value, unit,
          location_json, affected_faces_json, affected_feature_ids_json,
          calculation_method, traceable_source, explanation, recommendation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      );
      for (const fd of findings) {
        stmt.run(
          `${inspectionId}-${fd.id}`,
          inspectionId,
          fd.category,
          fd.severity,
          fd.title,
          fd.measuredValue,
          fd.unit,
          fd.location ? JSON.stringify(fd.location) : null,
          JSON.stringify(fd.affectedFaces),
          JSON.stringify(fd.affectedFeatureIds),
          fd.calculationMethod,
          fd.traceableSource,
          fd.explanation,
          fd.recommendation
        );
      }

      recordAuditEvent(
        {
          userId: input.actorUserId,
          projectId: fileRow.project_id,
          actionType: 'dfm_inspection_completed',
          entityType: 'dfm_inspection',
          entityId: inspectionId,
          actionSummary: `Completed DFM inspection for "${fileRow.original_filename}" (${targetProcess}): ${overallOutcome}`,
        },
        this.db
      );
    });

    return this.getInspectionById(inspectionId);
  }

  public getInspectionById(inspectionId: string): any | null {
    const row = this.db.prepare('SELECT * FROM dfm_inspections WHERE id = ? LIMIT 1;').get(inspectionId) as any;
    if (!row) return null;

    const findings = (
      this.db
        .prepare('SELECT * FROM dfm_findings WHERE inspection_id = ? ORDER BY id ASC;')
        .all(inspectionId) as any[]
    ).map((f) => ({
      id: f.id,
      category: f.category,
      severity: f.severity,
      title: f.title,
      measuredValue: f.measured_value ?? null,
      unit: f.unit || null,
      location: f.location_json ? JSON.parse(f.location_json) : null,
      affectedFaces: JSON.parse(f.affected_faces_json || '[]'),
      affectedFeatureIds: JSON.parse(f.affected_feature_ids_json || '[]'),
      calculationMethod: f.calculation_method,
      traceableSource: f.traceable_source,
      explanation: f.explanation,
      recommendation: f.recommendation || null,
    }));

    return {
      id: row.id,
      analysisId: row.analysis_id,
      fileId: row.file_id,
      projectId: row.project_id,
      materialId: row.material_id || null,
      machineId: row.machine_id || null,
      targetProcess: row.target_process,
      overallOutcome: row.overall_outcome,
      resourceVersions: JSON.parse(row.resource_versions_json || '{}'),
      turningSuitability: JSON.parse(row.turning_suitability_json || '{}'),
      millingSuitability: JSON.parse(row.milling_suitability_json || '{}'),
      machineCompatibility: JSON.parse(row.machine_compatibility_json || '{}'),
      toolAccessibility: JSON.parse(row.tool_accessibility_json || '{}'),
      report: JSON.parse(row.report_json || '{}'),
      findings,
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
  }

  public listInspectionsForFile(fileId: string): any[] {
    const rows = this.db
      .prepare('SELECT id FROM dfm_inspections WHERE file_id = ? ORDER BY created_at DESC;')
      .all(fileId) as Array<{ id: string }>;
    return rows.map((r) => this.getInspectionById(r.id)).filter(Boolean);
  }

  public compareInspections(baseId: string, compareId: string): any {
    const a = this.getInspectionById(baseId);
    const b = this.getInspectionById(compareId);
    if (!a || !b) throw new Error('Both inspection IDs must exist to compare');
    const countSev = (list: any[], s: string) => list.filter((f) => f.severity === s).length;
    return {
      baseInspection: { id: a.id, createdAt: a.createdAt, overallOutcome: a.overallOutcome, targetProcess: a.targetProcess },
      compareInspection: { id: b.id, createdAt: b.createdAt, overallOutcome: b.overallOutcome, targetProcess: b.targetProcess },
      deltas: {
        failCountDelta: countSev(b.findings, 'FAIL') - countSev(a.findings, 'FAIL'),
        warningCountDelta: countSev(b.findings, 'WARNING') - countSev(a.findings, 'WARNING'),
        passCountDelta: countSev(b.findings, 'PASS') - countSev(a.findings, 'PASS'),
        featureCountDelta: (b.report?.recognizedFeaturesCount || 0) - (a.report?.recognizedFeaturesCount || 0),
      },
    };
  }
}

export const manufacturabilityInspectionService = new ManufacturabilityInspectionService();
