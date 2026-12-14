import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectById } from './projectService.js';
import { getVersionsByProjectId } from './versionService.js';
import { analysisService } from './analysisService.js';
import { fileStorageService } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';
import { checkProjectPermission, type AuthUser } from './authService.js';
import type { AnalysisResult } from '../../src/types/index.ts';
import type { CompositeShaftAnalysisResult } from '../../src/engineering/types/engineering.ts';

export class ReportNotFoundError extends Error {
  public readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'ReportNotFoundError';
  }
}

export class ReportInputError extends Error {
  public readonly statusCode = 400;
  public readonly code = 'REPORT_INPUT_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'ReportInputError';
  }
}

/**
 * Adapts a composite solid-mechanics analysis result to the flat AnalysisResult
 * contract required by design-verification and reporting routines.
 */
export function toVerificationAnalysisResult(
  analysis: CompositeShaftAnalysisResult,
  yieldStrengthMPa: number,
  diameterMm: number,
  safetyFactor: number
): AnalysisResult {
  const equivalentStress = analysis.combinedStress.result.equivalentStressMPa;
  const fatigueVal = (analysis as any).fatigue?.lifeCycles ?? (analysis as any).fatigueLife;
  return {
    vonMisesStress: equivalentStress,
    equivalentStress,
    shearStress: analysis.torsion.result.shearStressMPa,
    bendingStress: analysis.bending.result.bendingStressMPa,
    yieldStrength: yieldStrengthMPa,
    factorOfSafety: analysis.safetyFactor.result.factorOfSafety,
    maxDeflection: analysis.deflection.result.maxDeflectionMm,
    torqueCapacity: Math.round(((yieldStrengthMPa / (2 * Math.max(0.1, safetyFactor))) * 1e6 * Math.PI * Math.pow(diameterMm / 1000, 3)) / 16),
    fatigueLife: typeof fatigueVal === 'number' && Number.isFinite(fatigueVal) ? fatigueVal : undefined as any,
    status: analysis.overallStatus,
    statusMessage: analysis.summary,
  };
}
import { computeShaftGeometryModel, computeDrawingLayout } from '../../src/engineering/drawing/drawingGeometry.ts';
import { generateDrawingDimensions } from '../../src/engineering/drawing/dimensionGenerator.ts';
import { runDesignVerification } from '../../src/engineering/drawing/drawingVerification.ts';
import { pdfService, EngineeringReportData } from './pdfService.ts';
import { documentService } from './documentService.ts';

export interface SavedReportRecord {
  id: string;
  projectId: string;
  analysisRunId: string | null;
  projectVersionId: string | null;
  reportName: string;
  reportType: string;
  reportNumber: string;
  version: number;
  fileId: string | null;
  jsonFileId: string | null;
  checksum: string | null;
  generationStatus: string;
  aiAssisted: boolean;
  generatedBy: string;
  generatedAt: string;
  downloadUrl: string;
  resultsSnapshot: Record<string, any>;
}

export class ReportService {
  private mapReportRow(row: any): SavedReportRecord {
    let resultsSnapshot: Record<string, any> = {};
    try {
      resultsSnapshot = typeof row.results_snapshot === 'string' ? JSON.parse(row.results_snapshot) : row.results_snapshot || {};
    } catch {}
    return {
      id: row.id,
      projectId: row.project_id,
      analysisRunId: row.analysis_run_id || null,
      projectVersionId: row.project_version_id || null,
      reportName: row.report_name,
      reportType: row.report_type,
      reportNumber: row.report_number,
      version: Number(row.version) || 1,
      fileId: row.file_id || null,
      jsonFileId: row.json_file_id || null,
      checksum: row.checksum || null,
      generationStatus: row.generation_status || 'completed',
      aiAssisted: Number(row.ai_assisted) === 1,
      generatedBy: row.generated_by || 'system',
      generatedAt: row.generated_at,
      downloadUrl: `/api/projects/${row.project_id}/reports/${row.id}/download`,
      resultsSnapshot,
    };
  }

  public getReportById(reportId: string): SavedReportRecord | null {
    const row = getDb().prepare('SELECT * FROM reports WHERE id = ? LIMIT 1;').get(reportId) as any;
    return row ? this.mapReportRow(row) : null;
  }

  public getReportsByProject(projectId: string): SavedReportRecord[] {
    const rows = getDb()
      .prepare('SELECT * FROM reports WHERE project_id = ? ORDER BY generated_at DESC, version DESC;')
      .all(projectId) as any[];
    return rows.map((r) => this.mapReportRow(r));
  }

  public listReportsForUser(user: AuthUser): SavedReportRecord[] {
    const rows = getDb()
      .prepare('SELECT * FROM reports ORDER BY generated_at DESC;')
      .all() as any[];
    return rows
      .filter((r) => checkProjectPermission(user, r.project_id, 'read').allowed)
      .map((r) => this.mapReportRow(r));
  }
  /**
   * Compiles the complete, deterministic engineering report for a project
   * strictly from an immutable persisted analysis_runs snapshot.
   * Never recomputes calculations from current project.parameters and never falls back to another project.
   */
  public compileProjectReport(
    projectId: string,
    options: { analysisRunId?: string } = {}
  ): EngineeringReportData {
    const project = getProjectById(projectId);
    if (!project) {
      throw new ReportNotFoundError(`Project '${projectId}' not found.`);
    }

    const analysisRunId = options.analysisRunId?.trim();
    if (!analysisRunId) {
      throw new ReportInputError('Explicit analysisRunId is required to compile an authoritative engineering report.');
    }

    const run = analysisService.getAnalysisRunById(analysisRunId);
    if (!run) {
      throw new ReportNotFoundError(`Analysis run '${analysisRunId}' not found.`);
    }
    if (run.projectId !== projectId) {
      throw new ReportNotFoundError(`Analysis run '${analysisRunId}' does not belong to project '${projectId}'.`);
    }

    return this.compileProjectReportFromSnapshot(project, run);
  }

  /**
   * Compiles a report from already-loaded project + analysis-run snapshot
   * objects. Shared by the SQLite path (compileProjectReport) and the
   * Postgres path, which loads the same snapshots from PG tables.
   * `versions` supplies design-version rows ({ version }) when the caller
   * cannot use the SQLite version service.
   */
  public compileProjectReportFromSnapshot(
    project: any,
    run: any,
    providedVersions?: Array<{ version: string }>
  ): EngineeringReportData {
    const projectId = project.id;
    const analysisRunId = run.id;
    const versions = providedVersions ?? getVersionsByProjectId(projectId);
    const inputs = run.inputsSnapshot || {};
    const matSnap = run.materialSnapshot || {};
    const resSnap = run.resultsSnapshot || {};

    if (!inputs || Object.keys(inputs).length === 0 || !resSnap || Object.keys(resSnap).length === 0) {
      throw new ReportInputError(`Analysis run '${analysisRunId}' does not contain a complete persisted input/result snapshot.`);
    }

    if (run.analysisType === 'gear_rating') {
      return this.compileGearRatingReport(project, run, versions);
    }
    if (run.analysisType === 'shaft_static_design') {
      return this.compileShaftStaticReport(project, run, versions);
    }

    const matYield = Number(matSnap.yieldStrength);
    const matTensile = Number(matSnap.tensileStrength);
    const matModulus = Number(matSnap.elasticModulus);
    const matId = String(matSnap.id || inputs.materialId || 'unspecified');
    const matName = String(matSnap.name || 'Unavailable (not recorded)');

    // 2. Resolve geometry & drawing layout strictly from persisted inputsSnapshot.
    // shaft_design runs store geometry under inputs.geometry (sections or
    // diameter/length quantities); normalize to the drawing parameter shape
    // so the report drawing traces the analysed sections.
    const drawingInputs: Record<string, any> = { ...(inputs as any) };
    if (run.analysisType === 'shaft_design') {
      const geo = (resSnap.inputSnapshot?.geometry ?? (inputs as any).geometry ?? {}) as any;
      const qty = (q: any): number => (typeof q === 'number' ? q : Number(q?.value));
      const rawSections = Array.isArray(geo.sections) ? geo.sections : [];
      const sections = rawSections
        .map((s: any) => ({ diameterMm: qty(s?.diameter), lengthMm: qty(s?.length) }))
        .filter((s: any) => Number.isFinite(s.diameterMm) && s.diameterMm > 0 && Number.isFinite(s.lengthMm) && s.lengthMm > 0);
      if (sections.length > 0) {
        drawingInputs.sections = sections;
        drawingInputs.diameter = Math.max(...sections.map((s: any) => s.diameterMm));
        drawingInputs.length = sections.reduce((sum: number, s: any) => sum + s.lengthMm, 0);
      } else {
        const d = qty(geo.diameter);
        const l = qty(geo.length);
        if (Number.isFinite(d) && d > 0) drawingInputs.diameter = d;
        if (Number.isFinite(l) && l > 0) drawingInputs.length = l;
      }
      if (!drawingInputs.materialId && matSnap.id) drawingInputs.materialId = matSnap.id;
    }
    const geom = computeShaftGeometryModel(drawingInputs as any);
    const layout = computeDrawingLayout(drawingInputs as any, 'A3', 'landscape', 'first-angle');
    const dimensions = generateDrawingDimensions(layout, drawingInputs as any);

    // 3. Extract persisted calculation outputs without recomputing
    const powerKW = Number(resSnap.power?.result?.powerKW ?? resSnap.powerKW ?? 0);
    const torsionalStressMPa = Number(resSnap.torsion?.result?.shearStressMPa ?? resSnap.shearStress ?? 0);
    const bendingStressMPa = Number(resSnap.bending?.result?.bendingStressMPa ?? resSnap.bendingStress ?? 0);
    const equivalentStressMPa = Number(resSnap.combinedStress?.result?.equivalentStressMPa ?? resSnap.equivalentStress ?? 0);
    const rawFactorOfSafety =
      resSnap.combinedStress?.result?.factorOfSafety ??
      resSnap.safetyFactor?.result?.factorOfSafety ??
      resSnap.factorOfSafety;
    const factorOfSafety: number | null =
      typeof rawFactorOfSafety === 'number' && Number.isFinite(rawFactorOfSafety) ? rawFactorOfSafety : null;
    const rawAngleOfTwistDeg = resSnap.angleOfTwistDeg ?? resSnap.torsion?.result?.angleOfTwistDeg;
    const angleOfTwistDeg: number | null =
      typeof rawAngleOfTwistDeg === 'number' && Number.isFinite(rawAngleOfTwistDeg) ? rawAngleOfTwistDeg : null;
    const rawShearModulusGPa = resSnap.torsion?.result?.shearModulusGPa;
    const shearModulusGPa: number | null =
      typeof rawShearModulusGPa === 'number' && Number.isFinite(rawShearModulusGPa) ? rawShearModulusGPa : null;
    const maxDeflectionMm = Number(resSnap.deflection?.result?.maxDeflectionMm ?? resSnap.maxDeflection ?? 0);
    const allowableDeflectionMm = Number(
      resSnap.deflection?.result?.allowableDeflectionMm ??
      (Number(inputs.length) > 0 ? Number(inputs.length) / (Number(inputs.deflectionLimitRatio) || 1000) : 0)
    );
    const deflectionStatusRaw = resSnap.deflection?.status;
    const deflectionStatus =
      deflectionStatusRaw === 'pass'
        ? 'Compliant'
        : deflectionStatusRaw === 'fail'
        ? 'Exceeds Limit'
        : deflectionStatusRaw === 'warning'
        ? 'Marginal'
        : 'Not recorded';

    const recordedCriterion =
      resSnap.combinedStress?.result?.criterion ||
      inputs.criterion ||
      'Unavailable (not recorded)';

    const rawFatigueLife = resSnap.fatigue?.lifeCycles ?? resSnap.fatigueLife;
    const fatigueLife: number | 'NOT_COMPUTED' =
      typeof rawFatigueLife === 'number' && Number.isFinite(rawFatigueLife)
        ? rawFatigueLife
        : 'NOT_COMPUTED';

    // 4. Run design verification against the persisted snapshot
    const diameterNum = Number(inputs.diameter) || 0;
    const safetyFactorNum = Number(inputs.safetyFactor) || 1;
    const verificationAnalysis: AnalysisResult = {
      vonMisesStress: equivalentStressMPa,
      equivalentStress: equivalentStressMPa,
      shearStress: torsionalStressMPa,
      bendingStress: bendingStressMPa,
      yieldStrength: Number.isFinite(matYield) ? matYield : 0,
      factorOfSafety,
      maxDeflection: maxDeflectionMm,
      torqueCapacity:
        Number.isFinite(matYield) && diameterNum > 0
          ? Math.round(((matYield / (2 * Math.max(0.1, safetyFactorNum))) * 1e6 * Math.PI * Math.pow(diameterNum / 1000, 3)) / 16)
          : 0,
      fatigueLife: typeof fatigueLife === 'number' ? fatigueLife : (undefined as any),
      status: (run.status === 'fail' ? 'fail' : run.status === 'warning' ? 'warning' : 'pass'),
      statusMessage: run.overallSummary || resSnap.summary || '',
    };

    const materialForVerification: any = Number.isFinite(matYield)
      ? {
          id: matId,
          name: matName,
          yieldStrength: matYield,
          tensileStrength: Number.isFinite(matTensile) ? matTensile : 0,
          elasticModulus: Number.isFinite(matModulus) ? matModulus : 0,
          poissonsRatio: matSnap.poissonsRatio,
          density: matSnap.density,
          specification: matSnap.specification,
        }
      : null;

    const verificationReport = runDesignVerification(inputs as any, materialForVerification, verificationAnalysis);

    // 5. Revision & history
    const latestVersion = run.projectVersionId || (versions.length > 0 ? versions[0].version : 'REV-A');

    const now = new Date().toISOString();
    const dateStr = now.split('T')[0];

    const report: EngineeringReportData = {
      projectId,
      projectName: project.name,
      partName: 'Power Transmission Stepped Shaft',
      revision: latestVersion,
      date: dateStr,
      preparedBy: run.requestedBy || 'Quantum MechAI Deterministic Engine',
      executiveSummary: {
        objective: `Design and verify high-integrity transmission shaft delivering ${inputs.torque ?? 'N/A'} N*m at ${inputs.rpm ?? 'N/A'} RPM under transverse load.`,
        operatingConditions: `Continuous operation at ${inputs.rpm ?? 'N/A'} RPM with ${inputs.torque ?? 'N/A'} N*m torque and ${inputs.force ?? 'N/A'} N transverse radial load.`,
        materialSummary: `${matName} (${matSnap.specification || matSnap.designation || 'Not recorded'}) with Sy = ${Number.isFinite(matYield) ? matYield : 'N/A'} MPa, Su = ${Number.isFinite(matTensile) ? matTensile : 'N/A'} MPa`,
        mainDimensions: `Total Length L = ${geom.totalLength} mm, Main Journal Dia = ${geom.mainDia} mm, Bearings Dia = ${geom.journalDia} mm`,
        outcome: `${recordedCriterion} equivalent stress of ${equivalentStressMPa.toFixed(1)} MPa yields FoS of ${factorOfSafety === null ? 'undefined (no load)' : factorOfSafety.toFixed(2) + 'x'} (Target: ${Number(inputs.safetyFactor || 0).toFixed(1)}x). Run Status: ${run.status.toUpperCase()}.`,
        warnings: run.status === 'fail'
          ? ['Factor of safety is below target threshold. Consider diameter increment.']
          : [],
      },
      designRequirements: {
        torqueNm: Number(inputs.torque ?? 0),
        rpm: Number(inputs.rpm ?? 0),
        radialForceN: Number(inputs.force ?? 0),
        targetSafetyFactor: Number(inputs.safetyFactor ?? 0),
        operatingTemperatureC: inputs.temperature !== undefined ? Number(inputs.temperature) : undefined,
        serviceConditions: 'Industrial Mechanical Transmission (VDI 2221)',
      },
      material: {
        id: matId,
        name: matName,
        standard: matSnap.specification || matSnap.designation || 'Unavailable (not recorded)',
        yieldStrengthMPa: Number.isFinite(matYield) ? matYield : 0,
        tensileStrengthMPa: Number.isFinite(matTensile) ? matTensile : 0,
        elasticModulusGPa: Number.isFinite(matModulus) ? matModulus : 0,
        poissonsRatio: matSnap.poissonsRatio,
        densityKgM3: matSnap.density,
      },
      geometry: {
        totalLengthMm: geom.totalLength,
        mainDiameterMm: geom.mainDia,
        journalDiameterMm: geom.journalDia,
        journalLengthMm: geom.journalLength,
        shoulderRadiusMm: geom.filletRadius || 2.0,
        keywayDimensions: `DIN 6885-1 (${geom.keywayLength.toFixed(0)}mm x ${geom.keywayWidth.toFixed(0)}mm x ${geom.keywayDepth.toFixed(1)}mm)`,
        sectionCount: 3,
      },
      calculations: {
        powerKW,
        torsionalStressMPa,
        bendingStressMPa,
        equivalentStressMPa,
        factorOfSafety,
        angleOfTwistDeg,
        shearModulusGPa,
        maxDeflectionMm,
        allowableDeflectionMm,
        deflectionStatus,
        failureCriterion: recordedCriterion,
        fatigueLife,
      },
      verification: {
        overallStatus: verificationReport.overallStatus as 'Passed' | 'Warning' | 'Failed' | 'Not checked' | 'Incomplete',
        passedCount: verificationReport.passedCount,
        warningCount: verificationReport.warningCount,
        failedCount: verificationReport.failedCount,
        checks: verificationReport.checks.map((c) => ({
          name: c.title,
          evaluatedValue: c.evaluatedValue,
          requiredValue: c.requiredValue,
          status: c.status,
          standardReference: c.standardReference,
        })),
      },
      drawing: {
        sheetSize: 'A3 (ISO 5457)',
        scale: layout.scaleLabel,
        projection: 'First Angle (ISO)',
        views: ['Front Elevation (schematic)', 'Section A-A'],
        dimensionCount: dimensions.length,
      },
      conclusion: {
        summary:
          verificationReport.overallStatus === 'Passed'
            ? `The shaft design fulfills static verification criteria under persisted analysis run ${run.id}. Factor of safety (${factorOfSafety === null ? 'undefined (no load)' : factorOfSafety.toFixed(2) + 'x'}) satisfies design specification (${Number(inputs.safetyFactor || 0).toFixed(1)}x).`
            : `Design verification status is '${verificationReport.overallStatus}' for persisted analysis run ${run.id}. Review verification checks before manufacturing release.`,
        limitations: [
          ...(run.assumptions || []),
          fatigueLife === 'NOT_COMPUTED'
            ? 'Fatigue life (cycles) was NOT_COMPUTED in this analysis run.'
            : `Persisted fatigue life estimate: ${fatigueLife} cycles.`,
        ],
        isApprovedForManufacture: verificationReport.overallStatus === 'Passed',
      },
      traceability: {
        revisionCode: latestVersion,
        analysisRunId: run.id,
        componentId: run.componentId,
        componentRevision: run.componentRevision,
        calculationMethod: run.calculationMethod || 'Unavailable (not recorded)',
        solverVersion: run.calculationEngineVersion,
        cadModelId: null,
        cadModelRevision: null,
        calculationTimestamp: run.completedAt || run.startedAt,
        reportTimestamp: now,
      },
    };

    return report;
  }


  /**
   * Compiles an authoritative ISO 6336 gear rating report strictly from a persisted
   * analysis_runs snapshot without recomputing any calculations.
   */
  private compileGearRatingReport(project: any, run: any, providedVersions?: Array<{ version: string }>): EngineeringReportData {
    const inputs = run.inputsSnapshot || {};
    const matSnap = run.materialSnapshot || {};
    const resSnap = run.resultsSnapshot || {};
    const geom = resSnap.geometry || {};
    const kin = resSnap.kinematics || {};
    const forces = resSnap.meshForces || {};
    const lf = resSnap.loadFactors || {};
    const bp = resSnap.bending?.pinion || {};
    const bw = resSnap.bending?.wheel || {};
    const cp = resSnap.contact?.pinion || {};
    const cw = resSnap.contact?.wheel || {};

    const versions = providedVersions ?? getVersionsByProjectId(project.id);
    const latestVersion = run.projectVersionId || (versions.length > 0 ? versions[0].version : 'REV-A');
    const now = new Date().toISOString();
    const dateStr = now.split('T')[0];

    const checks = [
      {
        name: 'Pinion Tooth-Root Bending (ISO 6336-3)',
        evaluatedValue: `σF1=${bp.sigmaFMPa ?? 'N/A'} MPa (SF1=${bp.safetyFactorSF ?? 'N/A'}x)`,
        requiredValue: `≤ ${bp.sigmaFPMPa ?? 'N/A'} MPa (SFmin=${bp.requiredSFmin ?? 'N/A'}x)`,
        status: bp.status === 'PASS' ? 'Pass' : bp.status === 'WARNING' ? 'Warning' : 'Fail',
        standardReference: 'ISO 6336-3:2019',
      },
      {
        name: 'Wheel Tooth-Root Bending (ISO 6336-3)',
        evaluatedValue: `σF2=${bw.sigmaFMPa ?? 'N/A'} MPa (SF2=${bw.safetyFactorSF ?? 'N/A'}x)`,
        requiredValue: `≤ ${bw.sigmaFPMPa ?? 'N/A'} MPa (SFmin=${bw.requiredSFmin ?? 'N/A'}x)`,
        status: bw.status === 'PASS' ? 'Pass' : bw.status === 'WARNING' ? 'Warning' : 'Fail',
        standardReference: 'ISO 6336-3:2019',
      },
      {
        name: 'Pinion Surface Durability / Pitting (ISO 6336-2)',
        evaluatedValue: `σH1=${cp.sigmaHMPa ?? 'N/A'} MPa (SH1=${cp.safetyFactorSH ?? 'N/A'}x)`,
        requiredValue: `≤ ${cp.sigmaHPMPa ?? 'N/A'} MPa (SHmin=${cp.requiredSHmin ?? 'N/A'}x)`,
        status: cp.status === 'PASS' ? 'Pass' : cp.status === 'WARNING' ? 'Warning' : 'Fail',
        standardReference: 'ISO 6336-2:2019',
      },
      {
        name: 'Wheel Surface Durability / Pitting (ISO 6336-2)',
        evaluatedValue: `σH2=${cw.sigmaHMPa ?? 'N/A'} MPa (SH2=${cw.safetyFactorSH ?? 'N/A'}x)`,
        requiredValue: `≤ ${cw.sigmaHPMPa ?? 'N/A'} MPa (SHmin=${cw.requiredSHmin ?? 'N/A'}x)`,
        status: cw.status === 'PASS' ? 'Pass' : cw.status === 'WARNING' ? 'Warning' : 'Fail',
        standardReference: 'ISO 6336-2:2019',
      },
    ];

    const passedCount = checks.filter((c) => c.status === 'Pass').length;
    const warningCount = checks.filter((c) => c.status === 'Warning').length;
    const failedCount = checks.filter((c) => c.status === 'Fail').length;
    const overallStatus = failedCount > 0 ? 'Failed' : warningCount > 0 ? 'Warning' : 'Passed';

    const minSF = Math.min(Number(bp.safetyFactorSF || 0), Number(bw.safetyFactorSF || 0));
    const minSH = Math.min(Number(cp.safetyFactorSH || 0), Number(cw.safetyFactorSH || 0));
    const unsupportedNotes = Array.isArray(resSnap.unsupportedFailureModes)
      ? resSnap.unsupportedFailureModes.map((u: any) => `${u.mode} (${u.standard}): ${u.status} — ${u.reason}`)
      : [];

    return {
      projectId: project.id,
      projectName: project.name,
      partName: 'External Cylindrical Gear Pair (ISO 6336)',
      revision: latestVersion,
      date: dateStr,
      preparedBy: run.requestedBy || 'Quantum MechAI Deterministic Engine',
      executiveSummary: {
        objective: `ISO 6336-1/2/3/5 strength rating for ${geom.pinion?.teeth ?? '?'}/${geom.wheel?.teeth ?? '?'} tooth cylindrical gear pair (mn=${geom.pinion?.normalModuleMm ?? '?'} mm, β=${geom.pinion?.helixAngleDeg ?? 0}°).`,
        operatingConditions: `Pinion ${kin.pinionSpeedRpm ?? inputs.pinionSpeedRpm ?? 'N/A'} RPM, Torque T1=${kin.pinionTorqueNm ?? 'N/A'} N·m, Power=${kin.inputPowerKw ?? 'N/A'} kW, Ft=${forces.tangentialForceN ?? 'N/A'} N (KA=${lf.KA ?? '?'}, Kv=${lf.Kv ?? '?'}, KHβ=${lf.KHbeta ?? '?'}).`,
        materialSummary: String(matSnap.name || 'Gear Steel (ISO 6336-5)'),
        mainDimensions: `Center Distance aw=${geom.workingCenterDistanceMm ?? '?'} mm, d1=${geom.pinion?.pitchDiameterMm ?? '?'} mm, d2=${geom.wheel?.pitchDiameterMm ?? '?'} mm, bw=${geom.commonFaceWidthMm ?? '?'} mm`,
        outcome: `${resSnap.summary || run.overallSummary || ''}`,
        warnings: Array.isArray(resSnap.warnings) ? resSnap.warnings : [],
      },
      designRequirements: {
        torqueNm: Number(kin.pinionTorqueNm ?? inputs.pinionTorqueNm ?? 0),
        rpm: Number(kin.pinionSpeedRpm ?? inputs.pinionSpeedRpm ?? 0),
        radialForceN: Number(forces.radialForceN ?? 0),
        targetSafetyFactor: Number(bp.requiredSFmin ?? 1.0),
        serviceConditions: 'ISO 6336 Constant-Load Cylindrical Gear Transmission',
      },
      material: {
        id: String(matSnap.id || 'gear-steel'),
        name: String(matSnap.name || 'Gear Steel'),
        standard: String(matSnap.specification || 'ISO 6336-5:2016'),
        yieldStrengthMPa: Number(resSnap.pinionMaterial?.sigmaFlimMPa ?? 0),
        tensileStrengthMPa: Number(resSnap.pinionMaterial?.sigmaHlimMPa ?? 0),
        elasticModulusGPa: Number(matSnap.elasticModulus ?? resSnap.pinionMaterial?.elasticModulusGPa ?? 206),
        poissonsRatio: Number(matSnap.poissonsRatio ?? resSnap.pinionMaterial?.poissonsRatio ?? 0.3),
      },
      geometry: {
        totalLengthMm: Number(geom.commonFaceWidthMm ?? 0),
        mainDiameterMm: Number(geom.wheel?.pitchDiameterMm ?? 0),
        journalDiameterMm: Number(geom.pinion?.pitchDiameterMm ?? 0),
        journalLengthMm: Number(geom.workingCenterDistanceMm ?? 0),
        shoulderRadiusMm: Number(geom.pinion?.normalModuleMm ?? 0),
        keywayDimensions: `εα=${geom.profileContactRatio ?? '?'}, εβ=${geom.faceContactRatio ?? '?'}, εγ=${geom.totalContactRatio ?? '?'}`,
        sectionCount: 2,
      },
      calculations: {
        powerKW: Number(kin.inputPowerKw ?? 0),
        torsionalStressMPa: Number(cp.sigmaHMPa ?? 0),
        bendingStressMPa: Number(bp.sigmaFMPa ?? 0),
        equivalentStressMPa: Number(Math.max(Number(bp.sigmaFMPa ?? 0), Number(bw.sigmaFMPa ?? 0))),
        factorOfSafety: Number(Math.min(minSF, minSH).toFixed(3)),
        maxDeflectionMm: 0,
        allowableDeflectionMm: 0,
        deflectionStatus: 'Not applicable (gear tooth rating)',
        failureCriterion: 'ISO 6336-2 Pitting & ISO 6336-3 Tooth-Root Bending',
        fatigueLife: Number(cp.loadCycles ?? 'NOT_COMPUTED'),
      },
      verification: {
        overallStatus: overallStatus as 'Passed' | 'Warning' | 'Failed',
        passedCount,
        warningCount,
        failedCount,
        checks,
      },
      drawing: {
        sheetSize: 'N/A (Gear Rating Snapshot)',
        scale: '1:1',
        projection: 'ISO',
        views: ['Gear Mesh Summary'],
        dimensionCount: 0,
      },
      conclusion: {
        summary:
          overallStatus === 'Passed'
            ? `Persisted ISO 6336 gear rating ${run.id} passed all bending and pitting checks (SF_min=${minSF.toFixed(2)}x, SH_min=${minSH.toFixed(2)}x).`
            : `Persisted ISO 6336 gear rating ${run.id} returned '${overallStatus}'. Limiting mode: ${resSnap.limitingMember ?? '?'} ${resSnap.limitingFailureMode ?? '?'}.`,
        limitations: [...(run.assumptions || []), ...unsupportedNotes],
        isApprovedForManufacture: overallStatus === 'Passed',
      },
      traceability: {
        revisionCode: latestVersion,
        analysisRunId: run.id,
        componentId: run.componentId,
        componentRevision: run.componentRevision,
        calculationMethod: run.calculationMethod || 'ISO 6336-1/2/3/5:2019 Method B',
        solverVersion: run.calculationEngineVersion,
        cadModelId: null,
        cadModelRevision: null,
        calculationTimestamp: run.completedAt || run.startedAt,
        reportTimestamp: now,
      },
    };
  }

  private compileShaftStaticReport(project: any, run: any, providedVersions?: Array<{ version: string }>): EngineeringReportData & { shaftStaticPayload?: any } {
    const resSnap = run.resultsSnapshot || {};
    const matSnap = run.materialSnapshot || {};
    const norm = resSnap.normalizedInputs || {};
    const stresses = resSnap.stresses || {};
    const sf = resSnap.safetyFactor || {};
    const powerRel = resSnap.powerRelationship || null;
    const geom = resSnap.geometry || null;
    const versions = providedVersions ?? getVersionsByProjectId(project.id);
    const latestVersion = run.projectVersionId || versions[0]?.version || project.currentVersion || 'v1.0';
    const now = new Date().toISOString();
    const dateStr = now.split('T')[0];

    const rawStatus = String(resSnap.status || 'ERROR');
    if (rawStatus === 'NEEDS_INPUT' || rawStatus === 'UNSUPPORTED' || rawStatus === 'ERROR') {
      throw new ReportInputError(
        `Cannot generate engineering report for non-completed analysis status '${rawStatus}'.`
      );
    }

    const overallStatus: 'Passed' | 'Warning' | 'Failed' =
      rawStatus === 'PASSED' ? 'Passed' : rawStatus === 'FAILED' ? 'Failed' : 'Warning';

    const actualFoSNum =
      typeof sf.actualSafetyFactor === 'number' && Number.isFinite(sf.actualSafetyFactor)
        ? sf.actualSafetyFactor
        : 0;
    const isUnboundedFoS = typeof sf.actualSafetyFactor === 'object' && sf.actualSafetyFactor?.unbounded === true;
    const requiredFoS = Number(sf.requiredSafetyFactor ?? norm.requiredSafetyFactor ?? 0);
    const bendingStressMPa = Number(stresses.bendingStressMPa ?? 0);
    const torsionalStressMPa = Number(stresses.torsionalShearStressMPa ?? 0);
    const equivalentStressMPa = Number(stresses.vonMisesStressMPa ?? 0);
    const dMinMm = Number(resSnap.theoreticalMinDiameterMm ?? 0);
    const selectedDiameterMm = Number(resSnap.selectedDiameterMm ?? norm.diameterMm ?? dMinMm);
    const torqueNm = Number(norm.torqueNmm ?? 0) / 1000;
    const bendingMomentNm = Number(norm.bendingMomentNmm ?? 0) / 1000;
    const yieldStrengthMPa = Number(matSnap.yieldStrength ?? matSnap.yieldStrengthMPa ?? norm.yieldStrengthMPa ?? 0);

    const checks: EngineeringReportData['verification']['checks'] = [
      {
        name: 'Static Yield Safety Factor (von Mises)',
        evaluatedValue: isUnboundedFoS ? 'Unbounded (zero stress)' : `${actualFoSNum.toFixed(5)}x`,
        requiredValue: `>= ${requiredFoS.toFixed(2)}x`,
        status: sf.satisfied ? 'Pass' : 'Fail',
        standardReference: 'Plane-Stress von Mises Yielding (Sy / sigma_vm)',
      },
      {
        name: 'Theoretical Minimum Shaft Diameter',
        evaluatedValue: `${dMinMm.toFixed(5)} mm`,
        requiredValue: resSnap.selectedDiameterMm ? `Selected d = ${selectedDiameterMm} mm` : 'Sizing only',
        status: resSnap.selectedDiameterMm ? (selectedDiameterMm >= dMinMm ? 'Pass' : 'Fail') : 'Pass',
        standardReference: 'd_min = [(16*n_req/(pi*Sy))*sqrt(4M^2+3T^2)]^(1/3)',
      },
      {
        name: 'Material Provenance & Data Quality',
        evaluatedValue: `${matSnap.provenance || 'UNVERIFIED'} (${matSnap.dataQualityStatus || 'unverified'})`,
        requiredValue: 'Verified source citation required for PASSED status',
        status: rawStatus === 'UNVERIFIED' ? 'Warning' : 'Pass',
        standardReference: String(matSnap.sourceDocument || matSnap.specification || 'No source document recorded'),
      },
    ];

    const passedCount = checks.filter((c) => c.status === 'Pass').length;
    const warningCount = checks.filter((c) => c.status === 'Warning').length;
    const failedCount = checks.filter((c) => c.status === 'Fail').length;

    const equationsList = Array.isArray(resSnap.equationsUsed)
      ? resSnap.equationsUsed.map((eq: any) => `${eq.name}: ${eq.symbolic} | ${eq.substituted} = ${eq.result}`)
      : [];

    const reportData: EngineeringReportData & { shaftStaticPayload?: any } = {
      projectId: project.id,
      projectName: project.name,
      partName: 'Solid Circular Shaft (Static Strength Verification)',
      revision: latestVersion,
      date: dateStr,
      preparedBy: run.requestedBy || 'Quantum MechAI Deterministic Engine',
      executiveSummary: {
        objective: `Static strength sizing and verification for solid circular shaft (${resSnap.solverName || 'solid-circular-shaft-static'} v${resSnap.solverVersion || run.calculationEngineVersion}).`,
        operatingConditions: `Torque T = ${torqueNm.toFixed(3)} N·m, Bending Moment M = ${bendingMomentNm.toFixed(3)} N·m${powerRel ? `, Speed = ${powerRel.rotationalSpeedRpm} RPM, Power = ${Number(powerRel.calculatedPowerKW).toFixed(5)} kW` : ''}.`,
        materialSummary: `${matSnap.name || 'Unspecified Material'} (Sy = ${yieldStrengthMPa} MPa, Provenance: ${matSnap.provenance || 'unverified'}).`,
        mainDimensions: `d_min = ${dMinMm.toFixed(5)} mm${resSnap.selectedDiameterMm ? `, Selected d = ${selectedDiameterMm} mm` : ''}${resSnap.verifiedDiameterMm ? `, Verified d = ${resSnap.verifiedDiameterMm} mm` : ''}.`,
        outcome: `Status: ${rawStatus}. ${run.overallSummary || ''}`,
        warnings: Array.isArray(resSnap.warnings) ? resSnap.warnings : [],
      },
      designRequirements: {
        torqueNm,
        rpm: Number(powerRel?.rotationalSpeedRpm ?? norm.rotationalSpeedRpm ?? 0),
        radialForceN: 0,
        targetSafetyFactor: requiredFoS,
        serviceConditions: `Static loading; resultant bending moment M = ${bendingMomentNm.toFixed(3)} N·m`,
      },
      material: {
        id: String(matSnap.id || matSnap.materialId || 'unspecified'),
        name: String(matSnap.name || 'Unspecified'),
        standard: String(matSnap.sourceDocument || matSnap.specification || 'Unverified / User-Supplied'),
        yieldStrengthMPa,
        tensileStrengthMPa: Number(matSnap.tensileStrength ?? 0),
        elasticModulusGPa: Number(matSnap.elasticModulus ?? 0),
        poissonsRatio: matSnap.poissonsRatio,
        densityKgM3: matSnap.density,
      },
      geometry: {
        totalLengthMm: 0,
        mainDiameterMm: selectedDiameterMm,
        journalDiameterMm: dMinMm,
        journalLengthMm: 0,
        shoulderRadiusMm: 0,
        keywayDimensions: `I=${geom?.secondMomentOfAreaMm4 ? Number(geom.secondMomentOfAreaMm4).toFixed(2) : 'N/A'} mm^4, J=${geom?.polarSecondMomentOfAreaMm4 ? Number(geom.polarSecondMomentOfAreaMm4).toFixed(2) : 'N/A'} mm^4`,
        sectionCount: 1,
      },
      calculations: {
        powerKW: Number(powerRel?.calculatedPowerKW ?? 0),
        torsionalStressMPa,
        bendingStressMPa,
        equivalentStressMPa,
        factorOfSafety: actualFoSNum,
        maxDeflectionMm: 0,
        allowableDeflectionMm: 0,
        deflectionStatus: 'Excluded (static strength MVP)',
        failureCriterion: 'Plane-Stress von Mises Yielding',
        fatigueLife: 'NOT_COMPUTED',
      },
      verification: {
        overallStatus,
        passedCount,
        warningCount,
        failedCount,
        checks,
      },
      drawing: {
        sheetSize: 'N/A (Static Strength Snapshot)',
        scale: '1:1',
        projection: 'N/A',
        views: ['Static Stress Summary'],
        dimensionCount: 0,
      },
      conclusion: {
        summary:
          rawStatus === 'PASSED'
            ? `Solid circular shaft analysis ${run.id} PASSED static yielding criteria (n_actual = ${isUnboundedFoS ? 'unbounded' : actualFoSNum.toFixed(5)} >= ${requiredFoS}, d_min = ${dMinMm.toFixed(5)} mm).`
            : rawStatus === 'UNVERIFIED'
            ? `Solid circular shaft analysis ${run.id} is UNVERIFIED because material provenance is unverified. Do not treat as certified engineering evidence.`
            : `Solid circular shaft analysis ${run.id} FAILED static yielding criteria (n_actual = ${actualFoSNum.toFixed(5)} < ${requiredFoS}, d_min = ${dMinMm.toFixed(5)} mm).`,
        limitations: [
          ...(Array.isArray(resSnap.assumptions) ? resSnap.assumptions : []),
          ...(Array.isArray(resSnap.limitations) ? resSnap.limitations : []),
          ...equationsList,
          String(resSnap.disclaimer || ''),
        ].filter(Boolean),
        isApprovedForManufacture: rawStatus === 'PASSED',
      },
      traceability: {
        revisionCode: latestVersion,
        analysisRunId: run.id,
        componentId: run.componentId,
        componentRevision: run.componentRevision,
        calculationMethod: run.calculationMethod || 'Solid Circular Shaft Static Strength (Plane-Stress von Mises)',
        solverVersion: resSnap.solverVersion || run.calculationEngineVersion,
        cadModelId: null,
        cadModelRevision: null,
        calculationTimestamp: resSnap.timestamp || run.completedAt || run.startedAt,
        reportTimestamp: now,
      },
      shaftStaticPayload: {
        calculationId: resSnap.calculationId || run.id,
        analysisType: run.analysisType,
        solverName: resSnap.solverName,
        solverVersion: resSnap.solverVersion,
        status: rawStatus,
        originalInputs: resSnap.inputSnapshot,
        normalizedInputs: resSnap.normalizedInputs,
        materialProperties: matSnap,
        geometry: geom,
        appliedLoads: {
          torqueNmm: norm.torqueNmm,
          bendingMomentNmm: norm.bendingMomentNmm,
          rotationalSpeedRpm: norm.rotationalSpeedRpm,
          powerRelationship: powerRel,
        },
        equationsUsed: resSnap.equationsUsed,
        results: resSnap.stresses,
        safetyFactor: resSnap.safetyFactor,
        theoreticalMinDiameterMm: resSnap.theoreticalMinDiameterMm,
        selectedDiameterMm: resSnap.selectedDiameterMm,
        verifiedDiameterMm: resSnap.verifiedDiameterMm,
        warnings: resSnap.warnings,
        assumptions: resSnap.assumptions,
        limitations: resSnap.limitations,
        disclaimer: resSnap.disclaimer,
        calculationTimestamp: resSnap.timestamp || run.completedAt || run.startedAt,
      },
    };
    return reportData;
  }

  /**
   * Generates both the structured JSON report and the compiled PDF binary,
   * persists them via fileStorageService and inserts durable records into `reports` + `engineering_documents`.
   */
  public generateAndSaveReportDocuments(
    projectId: string,
    options: { analysisRunId?: string; generatedBy?: string; aiAssisted?: boolean; reportType?: 'PDF_ENGINEERING' | 'AI_ASSISTED' } = {}
  ): {
    reportId: string;
    report: SavedReportRecord;
    reportData: EngineeringReportData;
    jsonDocumentId: string;
    pdfDocumentId: string;
    pdfFileId: string;
    jsonFileId: string;
    pdfFilePath: string;
    pdfDownloadUrl: string;
    reportDownloadUrl: string;
  } {
    const database = getDb();
    const generatedBy = options.generatedBy || 'user-default-owner';
    const reportData = this.compileProjectReport(projectId, { analysisRunId: options.analysisRunId });

    // Ensure calculations produced finite engineering numbers before persisting an artifact
    if (
      (reportData.calculations.factorOfSafety !== null && !Number.isFinite(reportData.calculations.factorOfSafety)) ||
      !Number.isFinite(reportData.calculations.equivalentStressMPa) ||
      !Number.isFinite(reportData.calculations.maxDeflectionMm)
    ) {
      throw new Error('Engineering calculations did not yield finite results; report generation aborted.');
    }

    const now = new Date().toISOString();
    const reportId = `rpt-${randomUUID().slice(0, 12)}`;
    const { buffer: pdfBuffer } = pdfService.generateReportPdfBuffer(reportData);
    const jsonBuffer = Buffer.from(
      JSON.stringify({ reportId, reportGeneratedAt: now, ...reportData }, null, 2),
      'utf8'
    );
    const pdfFilename = `Engineering-Report-${reportData.projectId}-${reportData.revision}.pdf`;
    const jsonFilename = `Engineering-Report-${reportData.projectId}-${reportData.revision}.json`;

    let pdfFile: ReturnType<typeof fileStorageService.storeProjectFile>;
    let jsonFile: ReturnType<typeof fileStorageService.storeProjectFile>;
    const jsonDocId = `doc-report-json-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const pdfDocId = `doc-report-pdf-${Date.now()}-${randomUUID().slice(0, 6)}`;

    runInTransaction(database, () => {
      pdfFile = fileStorageService.storeProjectFile({
        projectId: reportData.projectId,
        category: 'reports',
        originalFilename: pdfFilename,
        buffer: pdfBuffer,
        mimeTypeOverride: 'application/pdf',
        uploadedBy: generatedBy,
        skipAudit: true,
      });

      jsonFile = fileStorageService.storeProjectFile({
        projectId: reportData.projectId,
        category: 'reports',
        originalFilename: jsonFilename,
        buffer: jsonBuffer,
        mimeTypeOverride: 'application/json',
        uploadedBy: generatedBy,
        skipAudit: true,
      });

      const verRow = database
        .prepare('SELECT COALESCE(MAX(version), 0) as maxVer FROM reports WHERE project_id = ?;')
        .get(reportData.projectId) as { maxVer: number };
      const nextVersion = Number(verRow?.maxVer ?? 0) + 1;

      const reportNumber = `RPT-${reportData.projectId.replace(/^proj-/, '').slice(0, 8).toUpperCase()}-V${nextVersion}`;
      const reportType = options.reportType || (options.aiAssisted ? 'AI_ASSISTED' : 'PDF_ENGINEERING');

      database
        .prepare(
          `INSERT INTO reports (
            id, project_id, analysis_run_id, project_version_id, report_name, report_type,
            report_number, version, file_id, json_file_id,
            inputs_snapshot, material_snapshot, results_snapshot, standards_snapshot,
            calculation_engine_version, generation_status, ai_assisted, checksum, generated_by, generated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?);`
        )
        .run(
          reportId,
          reportData.projectId,
          reportData.traceability.analysisRunId || null,
          reportData.revision,
          `${reportData.projectName} - Engineering Design Report (v${nextVersion})`,
          reportType,
          reportNumber,
          nextVersion,
          pdfFile.id,
          jsonFile.id,
          JSON.stringify(reportData.designRequirements),
          JSON.stringify(reportData.material),
          JSON.stringify({
            ...reportData.calculations,
            overallStatus: reportData.verification.overallStatus,
            passedCount: reportData.verification.passedCount,
            failedCount: reportData.verification.failedCount,
            traceability: reportData.traceability,
          }),
          JSON.stringify(reportData.verification.checks.map((c) => c.standardReference)),
          reportData.traceability.solverVersion || '2.4.0',
          options.aiAssisted ? 1 : 0,
          pdfFile.checksum,
          generatedBy,
          now
        );

      documentService.saveDocument({
        id: jsonDocId,
        projectId: reportData.projectId,
        revisionId: reportData.revision,
        documentType: 'REPORT_JSON',
        title: `${reportData.projectName} - Engineering Audit Report`,
        sourceRevision: reportData.revision,
        isStale: false,
        status: 'CURRENT',
        fileLocation: jsonFile.storagePath,
        content: JSON.stringify(reportData, null, 2),
        metadata: {
          reportId,
          fileId: jsonFile.id,
          checksum: jsonFile.checksum,
          factorOfSafety: reportData.calculations.factorOfSafety,
          equivalentStressMPa: reportData.calculations.equivalentStressMPa,
          overallStatus: reportData.verification.overallStatus,
        },
      });

      documentService.saveDocument({
        id: pdfDocId,
        projectId: reportData.projectId,
        revisionId: reportData.revision,
        documentType: 'REPORT_PDF',
        title: `${reportData.projectName} - Certified PDF Report`,
        sourceRevision: reportData.revision,
        isStale: false,
        status: 'CURRENT',
        fileLocation: pdfFile.storagePath,
        metadata: {
          reportId,
          fileId: pdfFile.id,
          filename: pdfFile.originalFilename,
          hash: pdfFile.checksum,
          checksum: pdfFile.checksum,
          sizeBytes: pdfFile.fileSize,
          pageCount: 5,
        },
      });

      recordAuditEvent(
        {
          userId: generatedBy,
          projectId: reportData.projectId,
          actionType: 'report_generated',
          entityType: 'report',
          entityId: reportId,
          actionSummary: `Generated engineering PDF report ${reportNumber} (${reportData.verification.overallStatus})`,
          metadata: {
            reportId,
            fileId: pdfFile.id,
            checksum: pdfFile.checksum,
            factorOfSafety: reportData.calculations.factorOfSafety,
          },
        },
        database
      );
    });

    const savedReport = this.getReportById(reportId)!;
    return {
      reportId,
      report: savedReport,
      reportData,
      jsonDocumentId: jsonDocId,
      pdfDocumentId: pdfDocId,
      pdfFileId: pdfFile!.id,
      jsonFileId: jsonFile!.id,
      pdfFilePath: pdfFile!.storagePath,
      pdfDownloadUrl: `/api/projects/${reportData.projectId}/reports/${reportId}/download`,
      reportDownloadUrl: `/api/reports/${reportId}/download`,
    };
  }
}

export const reportService = new ReportService();
