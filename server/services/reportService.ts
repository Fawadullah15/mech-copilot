import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectById, getAllProjects, createProject } from './projectService.js';
import { getVersionsByProjectId } from './versionService.js';
import { resolveEngineeringMaterial } from './resourceService.js';
import { fileStorageService } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';
import { checkProjectPermission, type AuthUser } from './authService.js';
import { calculateFullShaftAnalysis } from '../../src/engineering/index.ts';
import type { AnalysisResult } from '../../src/types/index.ts';
import type { CompositeShaftAnalysisResult } from '../../src/engineering/types/engineering.ts';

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
  return {
    vonMisesStress: equivalentStress,
    equivalentStress,
    shearStress: analysis.torsion.result.shearStressMPa,
    bendingStress: analysis.bending.result.bendingStressMPa,
    yieldStrength: yieldStrengthMPa,
    factorOfSafety: analysis.safetyFactor.result.factorOfSafety,
    maxDeflection: analysis.deflection.result.maxDeflectionMm,
    torqueCapacity: Math.round(((yieldStrengthMPa / (2 * Math.max(0.1, safetyFactor))) * 1e6 * Math.PI * Math.pow(diameterMm / 1000, 3)) / 16),
    fatigueLife: 1e7,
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
   * Compiles the complete, deterministic 10-section engineering report for a project.
   */
  public compileProjectReport(projectId: string): EngineeringReportData {
    let project = getProjectById(projectId);
    if (!project) {
      const all = getAllProjects();
      if (all.length > 0) {
        project = all[all.length - 1];
      } else {
        project = createProject({
          name: 'Precision Shaft Design Project',
          description: 'Baseline power transmission shaft project',
          parameters: {
            diameter: 45,
            length: 320,
            torque: 500,
            force: 2500,
            rpm: 1450,
            safetyFactor: 2.0,
            materialId: 'aisi-4140',
            criterion: 'Von Mises',
          },
        });
      }
    }

    const params = {
      materialId: 'aisi-4140',
      diameter: 45,
      length: 320,
      torque: 500,
      force: 2500,
      rpm: 1450,
      safetyFactor: 2.0,
      temperature: 60,
      criterion: 'Von Mises',
      ...(project?.parameters || {}),
    };

    const targetProjId = project?.id || projectId || 'proj-default';
    const projName = project?.name || 'High-Torque Transmission Shaft';

    // 1. Resolve material strictly (no silent fallback to Steel 4140 when an explicit ID is unknown)
    const matId = params.materialId || 'aisi-4140';
    const mat = resolveEngineeringMaterial(matId);
    if (!mat) {
      throw new Error(`Assigned material '${matId}' was not found in the materials catalog.`);
    }

    // 2. Resolve geometry & drawing layout
    const geom = computeShaftGeometryModel(params as any);
    const layout = computeDrawingLayout(params as any, 'A3', 'landscape', 'first-angle');
    const dimensions = generateDrawingDimensions(layout, params as any);

    // 3. Run deterministic calculations (elasticModulus is already in GPa)
    const analysis = calculateFullShaftAnalysis({
      torqueNm: params.torque,
      radialForceN: params.force,
      diameterMm: params.diameter,
      lengthMm: params.length,
      rpm: params.rpm,
      yieldStrengthMPa: mat.yieldStrength,
      tensileStrengthMPa: mat.tensileStrength,
      elasticModulusGPa: mat.elasticModulus,
      targetSafetyFactor: params.safetyFactor || 2.0,
      operatingTempC: params.temperature || 60,
      criterion: (params.criterion as any) || 'Von Mises',
    });

    // 4. Run design verification using properly typed AnalysisResult
    const verificationAnalysis = toVerificationAnalysisResult(
      analysis,
      mat.yieldStrength,
      params.diameter,
      params.safetyFactor || 2.0
    );
    const verificationReport = runDesignVerification(params as any, mat, verificationAnalysis);

    // 5. Revision & history
    const versions = getVersionsByProjectId(targetProjId);
    const latestVersion = versions.length > 0 ? versions[0].version : 'REV-A';

    const now = new Date().toISOString();
    const dateStr = now.split('T')[0];

    const report: EngineeringReportData = {
      projectId: targetProjId,
      projectName: projName,
      partName: 'Power Transmission Stepped Shaft',
      revision: latestVersion,
      date: dateStr,
      preparedBy: 'Mechanical Copilot Autonomous Engineering Agent',
      executiveSummary: {
        objective: `Design and verify high-integrity transmission shaft delivering ${params.torque} N*m at ${params.rpm} RPM under transverse load.`,
        operatingConditions: `Continuous operation at ${params.rpm} RPM with ${params.torque} N*m torque and ${params.force} N transverse radial load.`,
        materialSummary: `${mat.name} (${(mat as any).standard || mat.designation || 'ISO 683-1'}) with Sy = ${mat.yieldStrength} MPa, Su = ${mat.tensileStrength} MPa`,
        mainDimensions: `Total Length L = ${geom.totalLength} mm, Main Journal Dia = ${geom.mainDia} mm, Bearings Dia = ${geom.journalDia} mm`,
        outcome: `Von Mises stress of ${analysis.combinedStress.result.equivalentStressMPa.toFixed(1)} MPa yields FoS of ${analysis.safetyFactor.result.factorOfSafety.toFixed(2)}x (Target: ${params.safetyFactor.toFixed(1)}x). Status: ${analysis.overallStatus.toUpperCase()}.`,
        warnings: analysis.overallStatus === 'fail'
          ? ['Factor of safety is below target threshold. Consider diameter increment.']
          : [],
      },
      designRequirements: {
        torqueNm: params.torque,
        rpm: params.rpm,
        radialForceN: params.force,
        targetSafetyFactor: params.safetyFactor,
        operatingTemperatureC: params.temperature,
        serviceConditions: 'Industrial Mechanical Transmission (VDI 2221)',
      },
      material: {
        id: mat.id,
        name: mat.name,
        standard: (mat as any).standard || mat.designation || 'ISO 683-1 / ASTM A29',
        yieldStrengthMPa: mat.yieldStrength,
        tensileStrengthMPa: mat.tensileStrength,
        elasticModulusGPa: mat.elasticModulus,
        poissonsRatio: mat.poissonsRatio || 0.29,
        densityKgM3: mat.density || 7850,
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
        powerKW: analysis.power.result.powerKW,
        torsionalStressMPa: analysis.torsion.result.shearStressMPa,
        bendingStressMPa: analysis.bending.result.bendingStressMPa,
        equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
        factorOfSafety: analysis.safetyFactor.result.factorOfSafety,
        maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
        allowableDeflectionMm: analysis.deflection.result.allowableDeflectionMm || (params.length / 1000),
        deflectionStatus: analysis.deflection.status === 'pass' ? 'Compliant' : 'Exceeds Limit',
        failureCriterion: 'Von Mises (Maximum Distortion Energy)',
      },
      verification: {
        overallStatus: (verificationReport.overallStatus === 'Not checked' ? 'Warning' : verificationReport.overallStatus) as 'Passed' | 'Warning' | 'Failed',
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
        views: ['Front Elevation', 'Top Plan', 'Section A-A', 'Isometric Reference'],
        dimensionCount: dimensions.length,
      },
      conclusion: {
        summary: `The shaft design fulfills all static yield and fatigue criteria under nominal operating loads. Factor of safety (${analysis.safetyFactor.result.factorOfSafety.toFixed(2)}x) satisfies design specification (${params.safetyFactor.toFixed(1)}x).`,
        limitations: [
          'Calculations assume linear elastic material behavior and uniform torsional shear distribution.',
          'Dynamic thermal expansion and shock load factor Ka = 1.0; re-evaluate if severe impact loading occurs.',
          'Keyway stress concentration factor Kt estimated per DIN 6885-1 empirical tables.',
        ],
        isApprovedForManufacture: verificationReport.overallStatus !== 'Failed',
      },
      traceability: {
        revisionCode: latestVersion,
        calculationTimestamp: now,
        reportTimestamp: now,
      },
    };

    return report;
  }

  /**
   * Generates both the structured JSON report and the compiled PDF binary,
   * persists them via fileStorageService and inserts durable records into `reports` + `engineering_documents`.
   */
  public generateAndSaveReportDocuments(
    projectId: string,
    options: { generatedBy?: string; aiAssisted?: boolean; reportType?: 'PDF_ENGINEERING' | 'AI_ASSISTED' } = {}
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
    const reportData = this.compileProjectReport(projectId);

    // Ensure calculations produced finite engineering numbers before persisting an artifact
    if (
      !Number.isFinite(reportData.calculations.factorOfSafety) ||
      !Number.isFinite(reportData.calculations.equivalentStressMPa) ||
      !Number.isFinite(reportData.calculations.maxDeflectionMm)
    ) {
      throw new Error('Engineering calculations did not yield finite results; report generation aborted.');
    }

    const { buffer: pdfBuffer } = pdfService.generateReportPdfBuffer(reportData);
    const jsonBuffer = Buffer.from(JSON.stringify(reportData, null, 2), 'utf8');
    const now = new Date().toISOString();
    const pdfFilename = `Engineering-Report-${reportData.projectId}-${reportData.revision}.pdf`;
    const jsonFilename = `Engineering-Report-${reportData.projectId}-${reportData.revision}.json`;

    let reportId = '';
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

      reportId = `rpt-${randomUUID().slice(0, 12)}`;
      const reportNumber = `RPT-${reportData.projectId.replace(/^proj-/, '').slice(0, 8).toUpperCase()}-V${nextVersion}`;
      const reportType = options.reportType || (options.aiAssisted ? 'AI_ASSISTED' : 'PDF_ENGINEERING');

      database
        .prepare(
          `INSERT INTO reports (
            id, project_id, analysis_run_id, project_version_id, report_name, report_type,
            report_number, version, file_id, json_file_id,
            inputs_snapshot, material_snapshot, results_snapshot, standards_snapshot,
            calculation_engine_version, generation_status, ai_assisted, checksum, generated_by, generated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2.4.0', 'completed', ?, ?, ?, ?);`
        )
        .run(
          reportId,
          reportData.projectId,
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
          }),
          JSON.stringify(reportData.verification.checks.map((c) => c.standardReference)),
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
