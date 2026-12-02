import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectStoragePaths } from '../config/storageConfig.js';
import { atomicWriteFileSync, fileStorageService } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';
import {
  runOcpWorkerAsync,
  type OcpAnalysisResponse,
  type OcpGeometricRisk,
  type OcpRecognizedFeature,
} from './cadProcessors/ocpBridge.js';

export class GeometryIntelligenceService {
  private get db(): DatabaseSync {
    return getDb();
  }

  private runningControllers = new Map<string, AbortController>();
  private runningWaiters = new Map<string, Array<() => void>>();

  public startGeometryAnalysis(
    fileId: string,
    actorUserId: string,
    options?: { timeoutMs?: number }
  ): any {
    const fileRow = this.db
      .prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL LIMIT 1;')
      .get(fileId) as any;
    if (!fileRow) {
      throw new Error('File not found');
    }

    const formatCode = (fileRow.format_code || '').toUpperCase();
    if (!['STEP', 'IGES', 'STL', 'OBJ', 'DXF'].includes(formatCode)) {
      throw new Error(
        `Geometry inspection is not supported for format "${formatCode || fileRow.file_type}". Export STEP, IGES, STL, OBJ, or DXF first.`
      );
    }

    const verRow = this.db
      .prepare('SELECT COALESCE(MAX(analysis_version), 0) AS maxVer FROM cad_geometry_analyses WHERE file_id = ?;')
      .get(fileId) as { maxVer: number };
    const nextVersion = Number(verRow?.maxVer || 0) + 1;

    const analysisId = `geom-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const isBrep = formatCode === 'STEP' || formatCode === 'IGES';

    runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO cad_geometry_analyses (
            id, file_id, project_id, source_file_checksum, analysis_version,
            status, kernel_name, measurement_basis, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?);`
        )
        .run(
          analysisId,
          fileId,
          fileRow.project_id,
          fileRow.checksum,
          nextVersion,
          isBrep ? 'OpenCASCADE OCP' : formatCode === 'DXF' ? 'dxf_processor' : 'mesh_processor',
          isBrep ? 'brep_exact' : formatCode === 'DXF' ? 'drawing_vector' : 'mesh_approximation',
          actorUserId,
          now
        );

      recordAuditEvent(
        {
          userId: actorUserId,
          projectId: fileRow.project_id,
          actionType: 'cad_geometry_analysis_started',
          entityType: 'cad_geometry_analysis',
          entityId: analysisId,
          actionSummary: `Started ${formatCode} geometry analysis v${nextVersion} for "${fileRow.original_filename}"`,
        },
        this.db
      );
    });

    const controller = new AbortController();
    this.runningControllers.set(analysisId, controller);

    setImmediate(() => {
      this.executeAnalysis(analysisId, fileRow, options?.timeoutMs ?? 30000, controller.signal)
        .catch((err) => {
          console.error('[GeometryIntelligenceService] Execution error:', err?.message);
        })
        .finally(() => {
          this.runningControllers.delete(analysisId);
          const waiters = this.runningWaiters.get(analysisId) || [];
          this.runningWaiters.delete(analysisId);
          waiters.forEach((fn) => fn());
        });
    });

    return this.getAnalysisById(analysisId);
  }

  public waitForAnalysis(analysisId: string, maxWaitMs = 35000): Promise<any> {
    const curr = this.getAnalysisById(analysisId);
    if (!curr) return Promise.resolve(null);
    if (['completed', 'failed', 'cancelled', 'timed_out'].includes(curr.status)) {
      return Promise.resolve(curr);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.getAnalysisById(analysisId)), maxWaitMs);
      const arr = this.runningWaiters.get(analysisId) || [];
      arr.push(() => {
        clearTimeout(timer);
        resolve(this.getAnalysisById(analysisId));
      });
      this.runningWaiters.set(analysisId, arr);
    });
  }

  public cancelAnalysis(analysisId: string): any {
    const ctrl = this.runningControllers.get(analysisId);
    if (ctrl) {
      ctrl.abort();
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE cad_geometry_analyses SET status = 'cancelled', completed_at = ? WHERE id = ? AND status IN ('queued', 'running');"
      )
      .run(now, analysisId);
    return this.getAnalysisById(analysisId);
  }

  private async executeAnalysis(
    analysisId: string,
    fileRow: any,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<void> {
    try {
      if (signal.aborted) throw new Error('PROCESSING_CANCELLED: Analysis cancelled before start');
      if (timeoutMs <= 0) throw new Error(`PROCESSING_TIMEOUT: exceeded ${timeoutMs}ms`);

      this.db
        .prepare("UPDATE cad_geometry_analyses SET status = 'running' WHERE id = ?;")
        .run(analysisId);

      const { file } = fileStorageService.readVerifiedFile(fileRow.id);
      const formatCode = (fileRow.format_code || '').toUpperCase();
      const procRes = this.db
        .prepare('SELECT * FROM file_processing_results WHERE file_id = ? LIMIT 1;')
        .get(fileRow.id) as any;

      if (formatCode === 'STEP' || formatCode === 'IGES') {
        const ocp: OcpAnalysisResponse = await runOcpWorkerAsync(file.storagePath, formatCode as 'STEP' | 'IGES', {
          timeoutMs,
          maxTriangles: 120000,
          deepInspect: true,
          signal,
        });

        if (ocp.available && ocp.ok) {
          this.persistOcpAnalysis(analysisId, fileRow, ocp, procRes);
          return;
        }
        throw new Error(ocp.error || ocp.reason || `OpenCASCADE failed to analyze ${formatCode} geometry`);
      }

      // STL, OBJ, DXF: use verified Prompt 4 extraction cleanly without fabricating B-rep properties
      if (!procRes) {
        throw new Error('File must complete base ingestion before geometry inspection');
      }

      const bbox = procRes.bounding_box_json ? JSON.parse(procRes.bounding_box_json) : null;
      const geomMeta = JSON.parse(procRes.geometry_metadata_json || '{}');
      const extMeta = JSON.parse(procRes.extracted_metadata_json || '{}');
      const warnings: string[] = JSON.parse(procRes.warnings_json || '[]');
      const risks: OcpGeometricRisk[] = [];
      const features: OcpRecognizedFeature[] = [];

      if (formatCode === 'STL' || formatCode === 'OBJ') {
        if (geomMeta.watertight === false) {
          risks.push({
            riskType: 'geometry_validity',
            severity: 'warning',
            measuredValue: geomMeta.openBoundaryEdges ?? null,
            unit: 'open_edges',
            location: null,
            affectedFaceIndices: [],
            calculationMethod: 'mesh_half_edge_manifold_check',
            confidence: 'high',
            explanation: `Mesh is not watertight (${geomMeta.openBoundaryEdges} open boundary edges); wall thickness & exact B-rep features cannot be computed reliably from an open triangle mesh.`,
          });
        }
        warnings.push(
          'Mesh-based analysis (STL/OBJ): exact B-rep topology, fillet radii, and ray-cast B-rep wall thickness are unavailable; use STEP/IGES for full B-rep feature inspection.'
        );
      } else if (formatCode === 'DXF' && procRes.viewer_payload_path && fs.existsSync(procRes.viewer_payload_path)) {
        const dxf = JSON.parse(fs.readFileSync(procRes.viewer_payload_path, 'utf8'));
        let idx = 1;
        for (const ent of dxf.entities || []) {
          if (ent.type === 'CIRCLE' && ent.r > 0) {
            features.push({
              id: `dxf-feat-${idx++}`,
              featureType: 'through_hole',
              position: [ent.cx || 0, ent.cy || 0, 0],
              orientation: [0, 0, 1],
              dimensions: { diameterMm: Math.round(ent.r * 2 * 10000) / 10000 },
              depthMm: null,
              diameterMm: Math.round(ent.r * 2 * 10000) / 10000,
              radiusMm: ent.r,
              confidence: 0.72,
              recognitionMethod: 'dxf_2d_circle_hole_candidate',
              supportingFaceIndices: [],
              uncertainReason: '2D DXF circle lacks Z depth; treated as possible hole candidate requiring 3D thickness confirmation.',
            });
          }
        }
      }

      const summary = {
        boundingBox: bbox,
        overallLengthMm: bbox?.dimensions?.[0] ?? null,
        overallWidthMm: bbox?.dimensions?.[1] ?? null,
        overallHeightMm: bbox?.dimensions?.[2] ?? null,
        volumeMm3: geomMeta.volume ?? null,
        surfaceAreaMm2: geomMeta.surfaceArea ?? null,
        solidCount: geomMeta.solidCount ?? null,
        shellCount: geomMeta.shellCount ?? null,
        faceCount: geomMeta.faceCount ?? null,
        edgeCount: geomMeta.edgeCount ?? null,
        vertexCount: geomMeta.vertexCount ?? null,
        triangleCount: geomMeta.triangleCount ?? null,
        watertight: geomMeta.watertight ?? null,
        connectedComponents: geomMeta.connectedComponents ?? null,
        centerOfMass: geomMeta.centerOfMass ?? null,
        extractedMetadata: extMeta,
      };

      const now = new Date().toISOString();
      runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE cad_geometry_analyses SET
              status = 'completed',
              kernel_version = ?,
              measurement_basis = ?,
              source_units = ?,
              units_assumed = ?,
              is_valid_brep = NULL,
              summary_json = ?,
              wall_thickness_json = NULL,
              geometric_risks_json = ?,
              warnings_json = ?,
              viewer_payload_path = ?,
              completed_at = ?
             WHERE id = ?;`
          )
          .run(
            '1.0.0',
            procRes.measurement_basis,
            procRes.units,
            procRes.units_assumed,
            JSON.stringify(summary),
            JSON.stringify(risks),
            JSON.stringify(warnings),
            procRes.viewer_payload_path,
            now,
            analysisId
          );

        this.insertFeatures(analysisId, fileRow.id, features);
      });
    } catch (err: any) {
      const msg = err?.message || 'Geometry analysis failed';
      const isTimeout = msg.includes('PROCESSING_TIMEOUT');
      const isCancel = msg.includes('PROCESSING_CANCELLED');
      const doneAt = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE cad_geometry_analyses
           SET status = ?, error_details = ?, completed_at = ?
           WHERE id = ?;`
        )
        .run(isCancel ? 'cancelled' : isTimeout ? 'timed_out' : 'failed', msg, doneAt, analysisId);
    }
  }

  private persistOcpAnalysis(
    analysisId: string,
    fileRow: any,
    ocp: OcpAnalysisResponse,
    procRes: any
  ): void {
    const now = new Date().toISOString();
    const units = ocp.sourceUnits || 'mm';
    const bbox = ocp.boundingBox ? { ...ocp.boundingBox, units } : null;

    let viewerPayloadPath: string | null = procRes?.viewer_payload_path || null;
    if (ocp.positions && ocp.positions.length > 0 && bbox) {
      const dirs = getProjectStoragePaths(fileRow.project_id, true);
      viewerPayloadPath = path.join(dirs.analysisDir, `${fileRow.id}.viewer.json`);
      const existingEdgePositions =
        procRes?.viewer_payload_path && fs.existsSync(procRes.viewer_payload_path)
          ? JSON.parse(fs.readFileSync(procRes.viewer_payload_path, 'utf8')).edgePositions
          : undefined;
      atomicWriteFileSync(
        viewerPayloadPath,
        JSON.stringify({
          kind: 'mesh',
          units,
          positions: ocp.positions,
          edgePositions: existingEdgePositions,
          faceTriangleRanges: ocp.faceTriangleRanges || [],
          boundingBox: bbox,
        })
      );
    }

    const summary = {
      boundingBox: bbox,
      overallLengthMm: bbox?.dimensions?.[0] ?? null,
      overallWidthMm: bbox?.dimensions?.[1] ?? null,
      overallHeightMm: bbox?.dimensions?.[2] ?? null,
      volumeMm3: ocp.volume ?? null,
      surfaceAreaMm2: ocp.surfaceArea ?? null,
      solidCount: ocp.solidCount ?? 0,
      shellCount: ocp.shellCount ?? 0,
      openShellCount: ocp.openShellCount ?? 0,
      closedShellCount: ocp.closedShellCount ?? 0,
      faceCount: ocp.faceCount ?? 0,
      edgeCount: ocp.edgeCount ?? 0,
      vertexCount: ocp.vertexCount ?? 0,
      planarFaceCount: ocp.planarFaceCount ?? 0,
      curvedFaceCount: ocp.curvedFaceCount ?? 0,
      surfaceTypeCounts: ocp.surfaceTypeCounts || {},
      centerOfMass: ocp.centerOfMass ?? null,
      principalAxes: ocp.principalAxes ?? null,
      principalMoments: ocp.principalMoments ?? null,
      assemblyComponents: ocp.assemblyComponents || [],
      interferencePairs: ocp.interferencePairs || [],
      triangleCount: ocp.triangleCount ?? null,
      coordinateSystem: 'Right-handed Cartesian (X, Y, Z)',
    };

    const warnings: string[] = [...(ocp.validityIssues || [])];
    if ((ocp.openShellCount || 0) > 0) {
      warnings.push(`${ocp.openShellCount} open shell(s) detected; solid volume only reflects closed B-rep solids.`);
    }

    runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE cad_geometry_analyses SET
            status = 'completed',
            kernel_name = 'OpenCASCADE OCP',
            kernel_version = ?,
            measurement_basis = 'brep_exact',
            source_units = ?,
            units_assumed = 0,
            is_valid_brep = ?,
            summary_json = ?,
            wall_thickness_json = ?,
            geometric_risks_json = ?,
            warnings_json = ?,
            viewer_payload_path = ?,
            completed_at = ?
           WHERE id = ?;`
        )
        .run(
          ocp.kernelVersion || '8.0.1.1',
          units,
          ocp.isValidBrep ? 1 : 0,
          JSON.stringify(summary),
          ocp.wallThickness ? JSON.stringify(ocp.wallThickness) : null,
          JSON.stringify(ocp.geometricRisks || []),
          JSON.stringify(warnings),
          viewerPayloadPath,
          now,
          analysisId
        );

      this.insertFeatures(analysisId, fileRow.id, ocp.features || []);

      if (viewerPayloadPath && procRes) {
        this.db
          .prepare('UPDATE file_processing_results SET viewer_payload_path = ?, updated_at = ? WHERE file_id = ?;')
          .run(viewerPayloadPath, now, fileRow.id);
      }
    });
  }

  private insertFeatures(analysisId: string, fileId: string, features: OcpRecognizedFeature[]): void {
    const stmt = this.db.prepare(
      `INSERT INTO cad_recognized_features (
        id, analysis_id, file_id, feature_type, position_json, orientation_json,
        dimensions_json, depth_mm, diameter_mm, radius_mm, confidence,
        recognition_method, supporting_faces_json, uncertain_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    );
    for (const f of features) {
      stmt.run(
        `${analysisId}-${f.id}`,
        analysisId,
        fileId,
        f.featureType,
        JSON.stringify(f.position),
        JSON.stringify(f.orientation),
        JSON.stringify(f.dimensions || {}),
        f.depthMm ?? null,
        f.diameterMm ?? null,
        f.radiusMm ?? null,
        f.confidence,
        f.recognitionMethod,
        JSON.stringify(f.supportingFaceIndices || []),
        f.uncertainReason ?? null
      );
    }
  }

  public getAnalysisById(analysisId: string): any | null {
    const row = this.db.prepare('SELECT * FROM cad_geometry_analyses WHERE id = ? LIMIT 1;').get(analysisId) as any;
    if (!row) return null;
    const features = (
      this.db
        .prepare('SELECT * FROM cad_recognized_features WHERE analysis_id = ? ORDER BY id ASC;')
        .all(analysisId) as any[]
    ).map((f) => ({
      id: f.id,
      featureType: f.feature_type,
      position: JSON.parse(f.position_json),
      orientation: JSON.parse(f.orientation_json),
      dimensions: JSON.parse(f.dimensions_json || '{}'),
      depthMm: f.depth_mm ?? null,
      diameterMm: f.diameter_mm ?? null,
      radiusMm: f.radius_mm ?? null,
      confidence: Number(f.confidence),
      recognitionMethod: f.recognition_method,
      supportingFaceIndices: JSON.parse(f.supporting_faces_json || '[]'),
      uncertainReason: f.uncertain_reason || null,
    }));

    return {
      id: row.id,
      fileId: row.file_id,
      projectId: row.project_id,
      sourceFileChecksum: row.source_file_checksum,
      analysisVersion: Number(row.analysis_version),
      status: row.status,
      kernelName: row.kernel_name,
      kernelVersion: row.kernel_version || null,
      measurementBasis: row.measurement_basis,
      sourceUnits: row.source_units || null,
      unitsAssumed: Boolean(row.units_assumed),
      isValidBrep: row.is_valid_brep === null ? null : Boolean(row.is_valid_brep),
      summary: JSON.parse(row.summary_json || '{}'),
      wallThickness: row.wall_thickness_json ? JSON.parse(row.wall_thickness_json) : null,
      geometricRisks: JSON.parse(row.geometric_risks_json || '[]'),
      warnings: JSON.parse(row.warnings_json || '[]'),
      errorDetails: row.error_details || null,
      hasViewerGeometry: Boolean(row.viewer_payload_path && fs.existsSync(row.viewer_payload_path)),
      features,
      createdBy: row.created_by,
      createdAt: row.created_at,
      completedAt: row.completed_at || null,
    };
  }

  public getLatestAnalysisForFile(fileId: string): any | null {
    const row = this.db
      .prepare('SELECT id FROM cad_geometry_analyses WHERE file_id = ? ORDER BY analysis_version DESC LIMIT 1;')
      .get(fileId) as { id: string } | undefined;
    return row ? this.getAnalysisById(row.id) : null;
  }

  public listAnalysesForFile(fileId: string): any[] {
    const rows = this.db
      .prepare('SELECT id FROM cad_geometry_analyses WHERE file_id = ? ORDER BY analysis_version DESC;')
      .all(fileId) as Array<{ id: string }>;
    return rows.map((r) => this.getAnalysisById(r.id)).filter(Boolean);
  }
}

export const geometryIntelligenceService = new GeometryIntelligenceService();
