import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectById } from './projectService.js';
import { getVersionsByProjectId } from './versionService.js';
import { resolveShaftAnalysisInputs } from './shaftAnalysisInputService.js';
import { fileStorageService } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';
import { checkProjectPermission, type AuthUser } from './authService.js';
import { calculateFullShaftAnalysis } from '../../src/engineering/index.ts';
import type { AnalysisResult, DesignParameters } from '../../src/types/index.ts';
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
  const sigmaB = analysis.bending.result.bendingStressMPa;
  const tau = analysis.torsion.result.shearStressMPa;
  const vonMisesStress = Math.sqrt(sigmaB ** 2 + 3 * tau ** 2);
  return {
    vonMisesStress,
    equivalentStress,
    shearStress: analysis.torsion.result.shearStressMPa,
    bendingStress: analysis.bending.result.bendingStressMPa,
    yieldStrength: yieldStrengthMPa,
    factorOfSafety: analysis.safetyFactor.result.factorOfSafety,
    maxDeflection: analysis.deflection.result.maxDeflectionMm,
    torqueCapacity: Math.round(((yieldStrengthMPa / (2 * safetyFactor)) * 1e6 * Math.PI * Math.pow(diameterMm / 1000, 3)) / 16),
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
    const project = getProjectById(projectId);
    if (!project) {
      throw new Error(`Project '${projectId}' was not found. Create a project before generating its engineering report.`);
    }

    const params = project.parameters || {};
    const targetProjId = project.id;
    const projName = project.name;

    // Reports use the same strict input contract as the primary shaft solver.
    const { inputs: analysisInputs, material: mat } = resolveShaftAnalysisInputs(params);
    const designParams: DesignParameters = {
      materialId: mat.id,
      diameter: analysisInputs.diameterMm,
      length: analysisInputs.lengthMm,
      torque: analysisInputs.torqueNm,
      force: analysisInputs.radialForceN,
      rpm: analysisInputs.rpm,
      safetyFactor: analysisInputs.targetSafetyFactor,
      temperature: analysisInputs.operatingTempC,
      bendingLoadCase: analysisInputs.bendingLoadCase,
      criterion: analysisInputs.criterion,
      deflectionLimitRatio: analysisInputs.deflectionLimitRatio,
    };

    // 2. Resolve geometry & drawing layout from the same validated inputs as the solver.
    const geom = computeShaftGeometryModel(designParams);
    if (Math.abs(geom.totalLength - designParams.length) > 1e-9 || Math.abs(geom.mainDia - designParams.diameter) > 1e-9) {
      throw new Error('Engineering report generation blocked: the CAD preview would clamp the recorded shaft envelope dimensions. Correct the project dimensions or update the preview model before generating a report.');
    }
    const layout = computeDrawingLayout(designParams, 'A3', 'landscape', 'first-angle');
    const dimensions = generateDrawingDimensions(layout, designParams);

    // 3. Run deterministic calculations (elasticModulus is already in GPa)
    const analysis = calculateFullShaftAnalysis(analysisInputs);

    // 4. Run design verification using properly typed AnalysisResult
    const verificationAnalysis = toVerificationAnalysisResult(
      analysis,
      mat.yieldStrength,
      designParams.diameter,
      designParams.safetyFactor
    );
    const verificationReport = runDesignVerification(designParams, mat, verificationAnalysis);

    // 5. Revision & history
    const versions = getVersionsByProjectId(targetProjId);
    const latestVersion = versions.length > 0 ? versions[0].version : 'UNVERSIONED';

    const now = new Date().toISOString();
    const dateStr = now.split('T')[0];

    const report: EngineeringReportData = {
      projectId: targetProjId,
      projectName: projName,
      partName: 'Solid Circular Shaft Analysis (Preview Only)',
      revision: latestVersion,
      date: dateStr,
      preparedBy: 'Quantum MechAI deterministic reporting service',
      executiveSummary: {
        objective: `Evaluate static shaft stress and deflection for the recorded envelope and operating inputs. This report is not a complete component design or manufacturing approval.`,
        operatingConditions: `Continuous operation at ${designParams.rpm} RPM with ${designParams.torque} N*m torque and ${designParams.force} N transverse radial load.`,
        materialSummary: `${mat.name} (${mat.specification || mat.standardDesignation || mat.designation || 'Catalog standard not recorded'}) with Sy = ${mat.yieldStrength} MPa, Su = ${mat.tensileStrength} MPa`,
        mainDimensions: `Recorded envelope: length = ${designParams.length} mm, main diameter = ${designParams.diameter} mm. Journal, shoulder, keyway and gear dimensions are not specified in the approved project inputs.`,
        outcome: `${designParams.criterion} equivalent stress of ${analysis.combinedStress.result.equivalentStressMPa.toFixed(1)} MPa gives a calculated FoS of ${analysis.safetyFactor.result.factorOfSafety.toFixed(2)}x against the stated target of ${designParams.safetyFactor.toFixed(1)}x. Solver status: ${analysis.overallStatus.toUpperCase()}.`,
        warnings: [
          ...(analysis.overallStatus === 'fail' ? ['Static stress or deflection checks did not meet the stated design criteria.'] : []),
          'Fatigue life was not evaluated by this static shaft analysis.',
          'This report is not a manufacturing release and requires authorized engineering review.',
        ],
      },
      designRequirements: {
        torqueNm: designParams.torque,
        rpm: designParams.rpm,
        radialForceN: designParams.force,
        targetSafetyFactor: designParams.safetyFactor,
        operatingTemperatureC: designParams.temperature,
        serviceConditions: 'Only the recorded torque, speed, transverse load and temperature are represented; duty cycle, shock factors and service class are not specified.',
      },
      material: {
        id: mat.id,
        name: mat.name,
        standard: mat.specification || mat.standardDesignation || mat.designation || 'Catalog standard not recorded',
        yieldStrengthMPa: mat.yieldStrength,
        tensileStrengthMPa: mat.tensileStrength,
        elasticModulusGPa: mat.elasticModulus,
        poissonsRatio: mat.poissonsRatio ?? undefined,
        densityKgM3: mat.density,
        condition: mat.condition || mat.heatTreatmentConditions || null,
        verificationStatus: mat.verificationStatus || 'unverified',
        sourceCitation: mat.sourceCitation || mat.source?.sourceName || 'Source citation not recorded',
        sourceReferenceUrl: mat.source?.referenceUrl || null,
        sourcePublicationDate: mat.source?.publicationDate || null,
        sourceRetrievalDate: mat.source?.retrievalDate || null,
        sourceConditions: mat.source?.conditions || null,
      },
      geometry: {
        totalLengthMm: geom.totalLength,
        mainDiameterMm: geom.mainDia,
        journalDiameterMm: null,
        journalLengthMm: null,
        shoulderRadiusMm: null,
        keywayDimensions: 'Not specified in project inputs. CAD preview features are visual defaults only and are not manufacturing dimensions.',
        sectionCount: null,
      },
      calculations: {
        powerKW: analysis.power.result.powerKW,
        torsionalStressMPa: analysis.torsion.result.shearStressMPa,
        bendingStressMPa: analysis.bending.result.bendingStressMPa,
        equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
        factorOfSafety: analysis.safetyFactor.result.factorOfSafety,
        maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
        allowableDeflectionMm: analysis.deflection.result.allowableDeflectionMm!,
        deflectionStatus: analysis.deflection.status === 'pass' ? 'Compliant' : analysis.deflection.status === 'warning' ? 'Review' : 'Exceeds Limit',
        failureCriterion: analysis.combinedStress.result.criterion,
      },
      verification: {
        overallStatus: verificationReport.overallStatus,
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
        sheetSize: 'A3 draft layout, ISO 5457 compliance not evaluated',
        scale: layout.scaleLabel,
        projection: 'First-angle preview setting, not independently checked',
        views: ['Front view planned', 'Top view planned', 'Section A-A planned', 'Isometric view planned'],
        dimensionCount: dimensions.length,
      },
      conclusion: {
        summary: `Static shaft checks were evaluated using the stated inputs. Factor of safety (${analysis.safetyFactor.result.factorOfSafety.toFixed(2)}x) was compared with the specified target (${designParams.safetyFactor.toFixed(1)}x). Fatigue life was not evaluated.`,
        limitations: [
          'Calculations assume linear elastic material behavior and uniform torsional shear distribution.',
          'Fatigue life, shock loading and dynamic thermal effects were not evaluated in this static analysis.',
          'Keyway and shoulder stress concentration effects are not included in the basic solid-shaft stress solver.',
          'Authorized engineer review is required before manufacturing release.',
        ],
        isApprovedForManufacture: false,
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
    const generatedBy = options.generatedBy || 'system';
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
        title: `${reportData.projectName} - Engineering PDF Report`,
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
