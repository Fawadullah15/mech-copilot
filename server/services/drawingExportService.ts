import { randomUUID } from 'node:crypto';
import { getProjectById } from './projectService.js';
import { resolveEngineeringMaterial } from './resourceService.js';
import { getVersionsByProjectId } from './versionService.js';
import { computeDrawingLayout } from '../../src/engineering/drawing/drawingGeometry.ts';
import { generateDrawingDimensions } from '../../src/engineering/drawing/dimensionGenerator.ts';
import { fileStorageService, type StoredFileRecord } from './fileStorageService.js';
import { documentService } from './documentService.ts';
import { cadGenerationService } from './cadGenerationService.js';
import { buildShaftSectionsModel, type ShaftSectionInput } from '../../src/engineering/drawing/sectionsModel.ts';
import { generateShaftDxf } from '../../src/engineering/drawing/dxfExport.ts';

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface DrawingExportResult {
  success: boolean;
  status?: 'EXPORTED' | 'NOT_IMPLEMENTED';
  format: string;
  projectId: string;
  filename?: string;
  file?: StoredFileRecord;
  downloadUrl?: string;
  content?: string;
  mimeType?: string;
  message: string;
}

export function generateProjectOrthographicSvg(projectId: string): {
  svg: string;
  filename: string;
  dimensionsCount: number;
  scaleLabel: string;
  projectName: string;
  revision: string;
} {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error(`Project '${projectId}' was not found for drawing export.`);
  }
  const versions = getVersionsByProjectId(project.id);
  let cadSections: ShaftSectionInput[] = [];
  try {
    const models = cadGenerationService.listCadModelsByProject(project.id);
    if (models.length > 0) {
      cadSections = validCadSections(models[0].geometrySpec?.sections);
    }
  } catch {
    cadSections = [];
  }
  return generateOrthographicSvgForProject(project, versions, cadSections);
}

export function generateOrthographicSvgForProject(
  project: { id: string; name: string; currentVersion?: string; parameters?: Record<string, any> },
  versions: Array<{ version: string }> = [],
  cadSections: ShaftSectionInput[] = []
): {
  svg: string;
  filename: string;
  dimensionsCount: number;
  scaleLabel: string;
  projectName: string;
  revision: string;
} {
  const params = { ...(project.parameters || {}) } as Record<string, any>;
  const sections = validCadSections(cadSections);
  if (sections.length > 0) {
    // The SVG traces the actual CAD sections; diameter/length derive from them.
    params.sections = sections;
    params.diameter = Math.max(...sections.map((s) => s.diameterMm));
    params.length = sections.reduce((sum, s) => sum + s.lengthMm, 0);
  }
  const missing: string[] = [];
  if (!(Number(params.diameter) > 0)) missing.push('diameter');
  if (!(Number(params.length) > 0)) missing.push('length');
  if (!params.materialId) missing.push('materialId');
  if (missing.length > 0) {
    const err: any = new Error(
      `Drawing export requires project parameters: ${missing.join(', ')}. No default shaft dimensions or material were substituted.`
    );
    err.code = 'INPUT_INCOMPLETE';
    err.missingInputs = missing;
    throw err;
  }

  const mat = resolveEngineeringMaterial(params.materialId);
  const revision = versions[0]?.version || project.currentVersion || 'v1.0';
  const layout = computeDrawingLayout(params as any, 'A3', 'landscape', 'first-angle');
  const dimensions = generateDrawingDimensions(layout, params as any);

  const w = layout.sheet.viewBoxWidth;
  const h = layout.sheet.viewBoxHeight;
  const margin = layout.sheet.marginMm * 4.0;
  const m = layout.model;

  // Front view shaft outline (centered at frontView.cx, frontView.cy)
  const s = layout.frontView.scale;
  const totalPx = m.totalLength * s;
  const jPx = m.journalLength * s;
  const mainPx = m.mainLength * s;
  const x0 = layout.frontView.originX;
  const cy = layout.frontView.originY;
  const jrH = m.journalRadius * s;
  const mrH = m.mainRadius * s;

  // Top view center
  const topCy = layout.topView.originY;
  const hasKeyway = m.keywayWidth > 0 && m.keywayLength > 0;
  const keyW = hasKeyway ? m.keywayWidth * s : 0;
  const keyL = hasKeyway ? m.keywayLength * s : 0;
  const keyX = x0 + totalPx / 2 - keyL / 2;
  // Front/top profiles trace the actual parametric sections.
  const sectionRects = (centerY: number) =>
    m.sections
      .map((sec) => {
        const sx = x0 + sec.xStartMm * s;
        const sw = sec.lengthMm * s;
        const sr = (sec.diameterMm / 2) * s;
        return `<rect x="${sx.toFixed(1)}" y="${(centerY - sr).toFixed(1)}" width="${sw.toFixed(1)}" height="${(sr * 2).toFixed(1)}" fill="#F1F5F9" stroke="#0F172A" stroke-width="2.2" />`;
      })
      .join('\n    ');

  // Section view (right circle)
  const scx = layout.sideView.cx;
  const scy = layout.sideView.cy;
  const scR = m.mainRadius * s;
  const scJr = m.journalRadius * s;

  const dimSvg = dimensions
    .slice(0, 12)
    .map(
      (d) =>
        `<line x1="${d.x1.toFixed(1)}" y1="${d.y1.toFixed(1)}" x2="${d.x2.toFixed(1)}" y2="${d.y2.toFixed(1)}" stroke="#2563EB" stroke-width="1.2" />` +
        `<text x="${d.textX.toFixed(1)}" y="${d.textY.toFixed(1)}" font-family="monospace" font-size="16" fill="#1D4ED8" text-anchor="middle">${escapeXml(
          `${d.nominalValue} ${d.unit}`
        )}</text>`
    )
    .join('\n    ');

  const tbW = 460;
  const tbH = 140;
  const tbX = w - margin - tbW;
  const tbY = h - margin - tbH;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${layout.sheet.widthMm}mm" height="${layout.sheet.heightMm}mm">
  <rect x="0" y="0" width="${w}" height="${h}" fill="#FFFFFF" />
  <rect x="${margin}" y="${margin}" width="${w - margin * 2}" height="${h - margin * 2}" fill="none" stroke="#0F172A" stroke-width="2.5" />

  <!-- Front Elevation View -->
  <g id="front-view">
    <text x="${layout.frontView.cx}" y="${cy - mrH - 35}" font-family="sans-serif" font-size="18" font-weight="bold" text-anchor="middle" fill="#0F172A">FRONT VIEW (ISO 128 FIRST ANGLE)</text>
    <line x1="${x0 - 20}" y1="${cy}" x2="${x0 + totalPx + 20}" y2="${cy}" stroke="#94A3B8" stroke-dasharray="14 6 3 6" stroke-width="1.2" />
    <!-- Parametric sections -->
    ${sectionRects(cy)}
  </g>

  <!-- Top Plan View -->
  <g id="top-view">
    <text x="${layout.topView.cx}" y="${topCy - mrH - 35}" font-family="sans-serif" font-size="18" font-weight="bold" text-anchor="middle" fill="#0F172A">TOP VIEW${hasKeyway ? ' (WITH KEYWAY)' : ''}</text>
    <line x1="${x0 - 20}" y1="${topCy}" x2="${x0 + totalPx + 20}" y2="${topCy}" stroke="#94A3B8" stroke-dasharray="14 6 3 6" stroke-width="1.2" />
    ${sectionRects(topCy)}
    ${hasKeyway ? `<rect x="${keyX}" y="${topCy - keyW / 2}" width="${keyL}" height="${keyW}" rx="4" fill="#FFFFFF" stroke="#0F172A" stroke-width="1.6" />` : ''}
  </g>

  <!-- Section A-A End View -->
  <g id="section-view">
    <text x="${scx}" y="${scy - scR - 35}" font-family="sans-serif" font-size="18" font-weight="bold" text-anchor="middle" fill="#0F172A">SECTION A-A</text>
    <circle cx="${scx}" cy="${scy}" r="${scR}" fill="#F1F5F9" stroke="#0F172A" stroke-width="2.2" />
    <circle cx="${scx}" cy="${scy}" r="${scJr}" fill="none" stroke="#475569" stroke-dasharray="8 4" stroke-width="1.4" />
    <line x1="${scx - scR - 18}" y1="${scy}" x2="${scx + scR + 18}" y2="${scy}" stroke="#94A3B8" stroke-dasharray="10 4 2 4" stroke-width="1.1" />
    <line x1="${scx}" y1="${scy - scR - 18}" x2="${scx}" y2="${scy + scR + 18}" stroke="#94A3B8" stroke-dasharray="10 4 2 4" stroke-width="1.1" />
  </g>

  <!-- Associative Dimensions -->
  <g id="dimensions">
    ${dimSvg}
  </g>

  <!-- ISO 5457 Title Block -->
  <g id="title-block">
    <rect x="${tbX}" y="${tbY}" width="${tbW}" height="${tbH}" fill="#FFFFFF" stroke="#0F172A" stroke-width="2" />
    <line x1="${tbX}" y1="${tbY + 42}" x2="${tbX + tbW}" y2="${tbY + 42}" stroke="#0F172A" stroke-width="1.2" />
    <line x1="${tbX}" y1="${tbY + 90}" x2="${tbX + tbW}" y2="${tbY + 90}" stroke="#0F172A" stroke-width="1.2" />
    <text x="${tbX + 14}" y="${tbY + 27}" font-family="sans-serif" font-size="18" font-weight="bold" fill="#0F172A">${escapeXml(project.name)}</text>
    <text x="${tbX + 14}" y="${tbY + 70}" font-family="monospace" font-size="15" fill="#334155">MATERIAL: ${escapeXml(mat?.name || params.materialId)}</text>
    <text x="${tbX + 14}" y="${tbY + 120}" font-family="monospace" font-size="15" fill="#334155">SCALE ${escapeXml(layout.scaleLabel)} | REV ${escapeXml(revision)} | SHEET A3</text>
  </g>
</svg>`;

  const safeSlug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'shaft';
  return {
    svg,
    filename: `${safeSlug}-${revision}.svg`,
    dimensionsCount: dimensions.length,
    scaleLabel: layout.scaleLabel,
    projectName: project.name,
    revision,
  };
}

export interface DxfExportResult {
  dxf: string;
  filename: string;
  sectionsCount: number;
  totalLengthMm: number;
}

function validCadSections(raw: unknown): ShaftSectionInput[] {
  if (!Array.isArray(raw)) return [];
  const sections: ShaftSectionInput[] = [];
  for (const entry of raw as Array<Record<string, any>>) {
    const diameterMm = Number(entry?.diameterMm);
    const lengthMm = Number(entry?.lengthMm);
    if (Number.isFinite(diameterMm) && diameterMm > 0 && Number.isFinite(lengthMm) && lengthMm > 0) {
      sections.push({ diameterMm, lengthMm });
    }
  }
  return sections;
}

export function generateProjectDxf(projectId: string): DxfExportResult {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error(`Project '${projectId}' was not found for drawing export.`);
  }
  const versions = getVersionsByProjectId(project.id);
  let cadSections: ShaftSectionInput[] = [];
  try {
    const models = cadGenerationService.listCadModelsByProject(project.id);
    if (models.length > 0) {
      cadSections = validCadSections(models[0].geometrySpec?.sections);
    }
  } catch {
    cadSections = [];
  }
  return generateDxfForProject(project, versions, cadSections);
}

export function generateDxfForProject(
  project: { id: string; name: string; currentVersion?: string; parameters?: Record<string, any> },
  versions: Array<{ version: string }> = [],
  cadSections: ShaftSectionInput[] = []
): DxfExportResult {
  const params = { ...(project.parameters || {}) } as Record<string, any>;

  let sections = validCadSections(cadSections);
  if (sections.length === 0) {
    const missing: string[] = [];
    if (!(Number(params.diameter) > 0)) missing.push('diameter');
    if (!(Number(params.length) > 0)) missing.push('length');
    if (missing.length > 0) {
      const err: any = new Error(
        `DXF drawing export requires shaft section geometry (latest CAD model sections) or project parameters: ${missing.join(', ')}. No default shaft dimensions were substituted.`
      );
      err.code = 'INPUT_INCOMPLETE';
      err.missingInputs = missing;
      throw err;
    }
    sections = [{ diameterMm: Number(params.diameter), lengthMm: Number(params.length) }];
  }

  const model = buildShaftSectionsModel(sections);
  const revision = versions[0]?.version || project.currentVersion || 'v1.0';
  const materialName = params.materialId
    ? resolveEngineeringMaterial(params.materialId)?.name || String(params.materialId)
    : undefined;

  const dxf = generateShaftDxf(model, {
    title: `${project.name} - Shaft Drawing`,
    materialName,
    revision,
  });

  return {
    dxf,
    filename: `shaft-drawing-${project.id}.dxf`,
    sectionsCount: model.sections.length,
    totalLengthMm: model.totalLengthMm,
  };
}

export function exportProjectDrawing(
  projectId: string,
  format: 'svg' | 'png' | 'json' | 'pdf',
  userId = 'user-default-owner'
): DrawingExportResult {
  const project = getProjectById(projectId);
  if (!project) {
    return {
      success: false,
      format,
      projectId,
      message: `Project '${projectId}' not found.`,
    };
  }

  if (format === 'png') {
    return {
      success: false,
      status: 'NOT_IMPLEMENTED',
      format,
      projectId: project.id,
      message: 'Server-side PNG rasterization is not supported yet; export as SVG, PDF, or JSON instead.',
    };
  }

  if (format === 'pdf') {
    return {
      success: true,
      status: 'EXPORTED',
      format: 'pdf',
      projectId: project.id,
      filename: `shaft-drawing-${project.id}.pdf`,
      downloadUrl: `/api/projects/${project.id}/report/pdf`,
      mimeType: 'application/pdf',
      message: 'Drawing sheet and technical engineering specification PDF endpoint ready.',
    };
  }

  const generated = generateProjectOrthographicSvg(project.id);

  if (format === 'json') {
    const layout = computeDrawingLayout(project.parameters as any, 'A3', 'landscape', 'first-angle');
    const dimensions = generateDrawingDimensions(layout, project.parameters as any);
    const jsonPayload = JSON.stringify(
      {
        projectId: project.id,
        projectName: project.name,
        revision: generated.revision,
        scale: generated.scaleLabel,
        layout,
        dimensions,
        exportedAt: new Date().toISOString(),
      },
      null,
      2
    );
    const jsonFilename = generated.filename.replace(/\.svg$/i, '.json');
    const stored = fileStorageService.storeProjectFile({
      projectId: project.id,
      originalFilename: jsonFilename,
      buffer: Buffer.from(jsonPayload, 'utf8'),
      category: 'drawings',
      uploadedBy: userId,
    });

    return {
      success: true,
      status: 'EXPORTED',
      format,
      projectId: project.id,
      filename: stored.originalFilename,
      file: stored,
      downloadUrl: `/api/projects/${project.id}/drawing/export?format=json&fileId=${stored.id}`,
      content: jsonPayload,
      mimeType: 'application/json',
      message: `Drawing metadata exported as JSON (${dimensions.length} dimensions).`,
    };
  }

  const stored = fileStorageService.storeProjectFile({
    projectId: project.id,
    originalFilename: generated.filename,
    buffer: Buffer.from(generated.svg, 'utf8'),
    category: 'drawings',
    uploadedBy: userId,
  });

  documentService.saveDocument({
    id: `doc-dwg-${randomUUID().slice(0, 10)}`,
    projectId: project.id,
    documentType: 'DRAWING_SVG',
    title: `${project.name} Orthographic Drawing (${generated.revision})`,
    sourceRevision: generated.revision,
    isStale: false,
    status: 'CURRENT',
    fileLocation: stored.storagePath,
    metadata: {
      scale: generated.scaleLabel,
      dimensionsCount: generated.dimensionsCount,
      fileId: stored.id,
      checksum: stored.checksum,
    },
    content: generated.svg,
  });

  return {
    success: true,
    status: 'EXPORTED',
    format: 'svg',
    projectId: project.id,
    filename: stored.originalFilename,
    file: stored,
    downloadUrl: `/api/projects/${project.id}/drawing/export?format=svg&fileId=${stored.id}`,
    content: generated.svg,
    mimeType: 'image/svg+xml',
    message: `Generated ISO 5457 orthographic SVG drawing (${generated.dimensionsCount} dimensions, scale ${generated.scaleLabel}).`,
  };
}
