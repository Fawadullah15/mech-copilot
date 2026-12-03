import type { AssemblyNode, BoundingBox3D, CadProcessingOutput, ViewerMeshPayload } from './types.js';
import { runOcpWorkerAsync } from './ocpBridge.js';

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

async function tryInvokeOcpWorker(filePath: string, format: 'STEP' | 'IGES') {
  try {
    return await runOcpWorkerAsync(filePath, format, { timeoutMs: 25000, maxTriangles: 120000, deepInspect: false });
  } catch {
    return null;
  }
}

/**
 * Generates clean faceted box/wireframe fallback geometry when OpenCASCADE OCP
 * is not installed, using real parsed STEP/IGES coordinate edges & points.
 */
function buildPreviewFromEdgesOrPoints(
  edgeSegments: number[],
  points: Array<[number, number, number]>,
  bbox: BoundingBox3D | null,
  units: string
): ViewerMeshPayload | null {
  if (!bbox && edgeSegments.length === 0 && points.length === 0) return null;

  const finalBbox: BoundingBox3D = bbox || {
    min: [0, 0, 0],
    max: [10, 10, 10],
    dimensions: [10, 10, 10],
    center: [5, 5, 5],
    units,
  };

  const [x0, y0, z0] = finalBbox.min;
  const [x1, y1, z1] = finalBbox.max;
  // Build light bounding-envelope triangles so Three.js has renderable solid/wireframe geometry
  // overlaid with actual extracted CAD edge segments.
  const boxVerts: number[] = [
    // Front z1
    x0, y0, z1, x1, y0, z1, x1, y1, z1,
    x0, y0, z1, x1, y1, z1, x0, y1, z1,
    // Back z0
    x1, y0, z0, x0, y0, z0, x0, y1, z0,
    x1, y0, z0, x0, y1, z0, x1, y1, z0,
    // Top y1
    x0, y1, z1, x1, y1, z1, x1, y1, z0,
    x0, y1, z1, x1, y1, z0, x0, y1, z0,
    // Bottom y0
    x0, y0, z0, x1, y0, z0, x1, y0, z1,
    x0, y0, z0, x1, y0, z1, x0, y0, z1,
    // Right x1
    x1, y0, z1, x1, y0, z0, x1, y1, z0,
    x1, y0, z1, x1, y1, z0, x1, y1, z1,
    // Left x0
    x0, y0, z0, x0, y0, z1, x0, y1, z1,
    x0, y0, z0, x0, y1, z1, x0, y1, z0,
  ];

  return {
    kind: 'mesh',
    units,
    positions: boxVerts,
    edgePositions: edgeSegments.length > 0 ? edgeSegments : undefined,
    boundingBox: finalBbox,
  };
}

export async function processStepBuffer(
  buffer: Buffer,
  filePath: string,
  originalFilename: string
): Promise<CadProcessingOutput> {
  const text = buffer.toString('utf8');
  if (!text.toUpperCase().includes('ISO-10303-21')) {
    throw new Error('Invalid STEP file: missing ISO-10303-21 exchange header');
  }

  // Extract HEADER metadata
  const fileNameMatch = /FILE_NAME\s*\(([\s\S]*?)\)\s*;/i.exec(text);
  const schemaMatch = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(text);
  let docName: string | null = originalFilename;
  let timestamp: string | null = null;
  let author: string | null = null;
  let originatingSystem: string | null = null;

  if (fileNameMatch) {
    const strArgs = Array.from(fileNameMatch[1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
    if (strArgs[0]) docName = strArgs[0];
    if (strArgs[1]) timestamp = strArgs[1];
    if (strArgs[2]) author = strArgs[2];
    if (strArgs[5]) originatingSystem = strArgs[5];
  }

  // Detect units
  let units = 'mm';
  let unitsAssumed = false;
  if (/CONVERSION_BASED_UNIT\s*\(\s*'INCH'/i.test(text)) {
    units = 'in';
  } else if (/SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)/i.test(text)) {
    units = 'mm';
  } else if (/SI_UNIT\s*\(\s*\$\s*,\s*\.METRE\.\s*\)/i.test(text)) {
    units = 'm';
  } else {
    unitsAssumed = true;
  }

  // Parse STEP entities (#id = TYPE(...);)
  const entityRegex = /#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*?)\)\s*;/gi;
  const cartesianPoints = new Map<number, [number, number, number]>();
  const vertexPoints = new Map<number, number>(); // vertex #id -> cartesian #id
  const edgeSegments: number[] = [];

  const counts = {
    solidCount: 0,
    shellCount: 0,
    faceCount: 0,
    edgeCount: 0,
    vertexCount: 0,
    cartesianPointCount: 0,
  };

  const products = new Map<number, string>();
  const productDefs = new Map<number, number>(); // product_def #id -> product_formation #id -> product
  const prodFormations = new Map<number, number>();
  const assemblyLinks: Array<{ parentDefId: number; childDefId: number; name: string }> = [];

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let m: RegExpExecArray | null;
  while ((m = entityRegex.exec(text)) !== null) {
    const eid = Number(m[1]);
    const type = m[2].toUpperCase();
    const args = m[3];

    if (type === 'CARTESIAN_POINT') {
      counts.cartesianPointCount++;
      const coordsMatch = /\(\s*([-+\d.eE]+)\s*,\s*([-+\d.eE]+)\s*,\s*([-+\d.eE]+)\s*\)/.exec(args);
      if (coordsMatch) {
        const x = Number(coordsMatch[1]);
        const y = Number(coordsMatch[2]);
        const z = Number(coordsMatch[3]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          cartesianPoints.set(eid, [x, y, z]);
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          minZ = Math.min(minZ, z);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
          maxZ = Math.max(maxZ, z);
        }
      }
    } else if (type === 'VERTEX_POINT') {
      counts.vertexCount++;
      const ptRef = /#(\d+)/.exec(args);
      if (ptRef) vertexPoints.set(eid, Number(ptRef[1]));
    } else if (type === 'EDGE_CURVE') {
      counts.edgeCount++;
      const refs = Array.from(args.matchAll(/#(\d+)/g)).map((r) => Number(r[1]));
      if (refs.length >= 2) {
        const c1 = cartesianPoints.get(vertexPoints.get(refs[0]) || -1);
        const c2 = cartesianPoints.get(vertexPoints.get(refs[1]) || -1);
        if (c1 && c2) {
          edgeSegments.push(c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]);
        }
      }
    } else if (type === 'ADVANCED_FACE' || type === 'FACE_SURFACE') {
      counts.faceCount++;
    } else if (type === 'CLOSED_SHELL' || type === 'OPEN_SHELL') {
      counts.shellCount++;
    } else if (type === 'MANIFOLD_SOLID_BREP' || type === 'BREP_WITH_VOIDS' || type === 'FACETED_BREP') {
      counts.solidCount++;
    } else if (type === 'PRODUCT') {
      const nameMatch = /'([^']*)'/.exec(args);
      products.set(eid, nameMatch?.[1] || `Product_${eid}`);
    } else if (type === 'PRODUCT_DEFINITION_FORMATION' || type === 'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE') {
      const prodRef = /#(\d+)/.exec(args);
      if (prodRef) prodFormations.set(eid, Number(prodRef[1]));
    } else if (type === 'PRODUCT_DEFINITION') {
      const formRef = /#(\d+)/.exec(args);
      if (formRef) productDefs.set(eid, Number(formRef[1]));
    } else if (type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
      const nameMatch = /'([^']*)'/.exec(args);
      const refs = Array.from(args.matchAll(/#(\d+)/g)).map((r) => Number(r[1]));
      if (refs.length >= 2) {
        assemblyLinks.push({
          parentDefId: refs[0],
          childDefId: refs[1],
          name: nameMatch?.[1] || `Component_${eid}`,
        });
      }
    }
  }

  const resolveProductName = (defId: number): string => {
    const formId = productDefs.get(defId);
    const prodId = formId !== undefined ? prodFormations.get(formId) : undefined;
    return (prodId !== undefined ? products.get(prodId) : undefined) || `Part_${defId}`;
  };

  const assemblyHierarchy: AssemblyNode[] | null =
    assemblyLinks.length > 0
      ? assemblyLinks.map((lnk, idx) => ({
          id: `step-asm-${idx + 1}`,
          name: lnk.name,
          referenceName: resolveProductName(lnk.childDefId),
          children: [],
        }))
      : products.size > 0
      ? Array.from(products.entries()).map(([pid, pname]) => ({
          id: `step-prod-${pid}`,
          name: pname,
          children: [],
        }))
      : null;

  let bbox: BoundingBox3D | null =
    Number.isFinite(minX) && Number.isFinite(maxX)
      ? {
          min: [round4(minX), round4(minY), round4(minZ)],
          max: [round4(maxX), round4(maxY), round4(maxZ)],
          dimensions: [round4(maxX - minX), round4(maxY - minY), round4(maxZ - minZ)],
          center: [round4((minX + maxX) / 2), round4((minY + maxY) / 2), round4((minZ + maxZ) / 2)],
          units,
        }
      : null;

  const warnings: string[] = [];
  if (unitsAssumed) {
    warnings.push('STEP file omitted explicit length unit entity; defaulting to millimeters (mm).');
  }

  // Attempt isolated OpenCASCADE/OCP exact B-rep kernel pass
  const ocp = await tryInvokeOcpWorker(filePath, 'STEP');
  let exactBrep = false;
  let volume: number | null = null;
  let surfaceArea: number | null = null;
  let centerOfMass: [number, number, number] | null = null;
  let triangleCount: number | null = null;
  let viewerPayload: ViewerMeshPayload | null = null;

  if (ocp && ocp.available && ocp.ok && ocp.positions && ocp.positions.length > 0) {
    exactBrep = true;
    counts.solidCount = ocp.solidCount ?? counts.solidCount;
    counts.shellCount = ocp.shellCount ?? counts.shellCount;
    counts.faceCount = ocp.faceCount ?? counts.faceCount;
    counts.edgeCount = ocp.edgeCount ?? counts.edgeCount;
    counts.vertexCount = ocp.vertexCount ?? counts.vertexCount;
    volume = ocp.volume != null ? round4(ocp.volume) : null;
    surfaceArea = ocp.surfaceArea != null ? round4(ocp.surfaceArea) : null;
    centerOfMass = ocp.centerOfMass ? [round4(ocp.centerOfMass[0]), round4(ocp.centerOfMass[1]), round4(ocp.centerOfMass[2])] : null;
    triangleCount = ocp.triangleCount ?? null;
    if (ocp.boundingBox) {
      bbox = {
        min: ocp.boundingBox.min.map(round4) as [number, number, number],
        max: ocp.boundingBox.max.map(round4) as [number, number, number],
        dimensions: ocp.boundingBox.dimensions.map(round4) as [number, number, number],
        center: ocp.boundingBox.center.map(round4) as [number, number, number],
        units,
      };
    }
    viewerPayload = {
      kind: 'mesh',
      units,
      positions: ocp.positions,
      edgePositions: edgeSegments.length > 0 ? edgeSegments : undefined,
      faceTriangleRanges: ocp.faceTriangleRanges,
      boundingBox: bbox!,
    };
  } else {
    warnings.push(
      'OpenCASCADE (OCP) Python bindings unavailable on host; extracted exact ISO-10303-21 B-rep topology counts, coordinate bounding box, and wireframe edge preview. Exact analytical solid volume requires OCP.'
    );
    viewerPayload = buildPreviewFromEdgesOrPoints(
      edgeSegments,
      Array.from(cartesianPoints.values()),
      bbox,
      units
    );
  }

  return {
    formatCode: 'STEP',
    supportStatus: 'SUPPORTED',
    processorName: exactBrep ? 'ocp_step_processor' : 'step_processor',
    processorVersion: '1.0.0',
    measurementBasis: exactBrep ? 'brep_exact' : 'none',
    units,
    unitsAssumed,
    documentName: docName,
    author,
    creationTimestamp: timestamp,
    boundingBox: bbox,
    extractedMetadata: {
      stepSchema: schemaMatch?.[1] || 'ISO-10303-21',
      originatingSystem,
      componentCount: Math.max(products.size, 1),
      bodyCount: counts.solidCount || counts.shellCount || 1,
      assemblyOccurrences: assemblyLinks.length,
    },
    geometryMetadata: {
      solidCount: counts.solidCount,
      shellCount: counts.shellCount,
      faceCount: counts.faceCount,
      edgeCount: counts.edgeCount,
      vertexCount: counts.vertexCount,
      cartesianPointCount: counts.cartesianPointCount,
      volume,
      volumeUnit: volume !== null ? `${units}^3` : null,
      surfaceArea,
      surfaceAreaUnit: surfaceArea !== null ? `${units}^2` : null,
      centerOfMass,
      triangleCount,
      exactBrepEvaluated: exactBrep,
    },
    assemblyHierarchy,
    viewerPayload,
    warnings,
    provenance: {
      source: exactBrep ? 'cad_geometry_worker.py (OpenCASCADE OCP)' : 'step_processor (ISO-10303-21 parser)',
      method: exactBrep
        ? 'OpenCASCADE B-rep solid evaluation and surface tessellation'
        : 'ISO-10303-21 entity & coordinate topology parser',
      exactBrep,
    },
  };
}

export async function processIgesBuffer(
  buffer: Buffer,
  filePath: string,
  originalFilename: string
): Promise<CadProcessingOutput> {
  const text = buffer.toString('utf8');
  const lines = text.split(/\r?\n/).filter((l) => l.length >= 73);
  if (lines.length === 0) {
    throw new Error('Invalid IGES file: no 80-column section records found');
  }

  let globalData = '';
  const dirTypes = new Map<number, number>();
  const edgeSegments: number[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let paramText = '';
  for (const line of lines) {
    const sec = line[72];
    const payload = line.slice(0, 72);
    if (sec === 'G') globalData += payload;
    else if (sec === 'D') {
      const entityNum = parseInt(payload.slice(0, 8).trim(), 10);
      if (Number.isFinite(entityNum) && entityNum > 0) {
        dirTypes.set(entityNum, (dirTypes.get(entityNum) || 0) + 1);
      }
    } else if (sec === 'P') {
      paramText += line.slice(0, 64);
    }
  }

  // Parse Global Section Hollerith strings & units flag (field 14: 1=in, 2=mm, 6=m)
  const hollerithMatches = Array.from(globalData.matchAll(/\d+H([^,;]+)/g)).map((m) => m[1].trim());
  const globalFields = globalData.split(',');
  const unitsFlag = parseInt((globalFields[13] || '').trim(), 10);
  let units = 'mm';
  let unitsAssumed = false;
  if (unitsFlag === 1) units = 'in';
  else if (unitsFlag === 2) units = 'mm';
  else if (unitsFlag === 6) units = 'm';
  else unitsAssumed = true;

  // Extract IGES Type 110 lines & Type 116 points from parameter records
  for (const rec of paramText.split(';')) {
    const trimmed = rec.trim();
    if (!trimmed) continue;
    const vals = trimmed.split(',').map((s) => Number(s.trim()));
    const etype = vals[0];
    if (etype === 110 && vals.length >= 7 && vals.slice(1, 7).every(Number.isFinite)) {
      const [x1, y1, z1, x2, y2, z2] = vals.slice(1, 7);
      edgeSegments.push(x1, y1, z1, x2, y2, z2);
      minX = Math.min(minX, x1, x2); minY = Math.min(minY, y1, y2); minZ = Math.min(minZ, z1, z2);
      maxX = Math.max(maxX, x1, x2); maxY = Math.max(maxY, y1, y2); maxZ = Math.max(maxZ, z1, z2);
    } else if (etype === 116 && vals.length >= 4 && vals.slice(1, 4).every(Number.isFinite)) {
      const [x, y, z] = vals.slice(1, 4);
      minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
    }
  }

  let bbox: BoundingBox3D | null =
    Number.isFinite(minX) && Number.isFinite(maxX)
      ? {
          min: [round4(minX), round4(minY), round4(minZ)],
          max: [round4(maxX), round4(maxY), round4(maxZ)],
          dimensions: [round4(maxX - minX), round4(maxY - minY), round4(maxZ - minZ)],
          center: [round4((minX + maxX) / 2), round4((minY + maxY) / 2), round4((minZ + maxZ) / 2)],
          units,
        }
      : null;

  const warnings: string[] = [
    'IGES is a legacy surface/wireframe exchange format; export STEP AP214/AP242 for full closed B-rep solid guarantees.',
  ];
  if (unitsAssumed) warnings.push('IGES Global section omitted explicit unit flag; defaulting to mm.');

  const ocp = await tryInvokeOcpWorker(filePath, 'IGES');
  const exactBrep = Boolean(ocp && ocp.available && ocp.ok && ocp.positions && ocp.positions.length > 0);
  if (exactBrep && ocp?.boundingBox) {
    bbox = {
      min: ocp.boundingBox.min.map(round4) as [number, number, number],
      max: ocp.boundingBox.max.map(round4) as [number, number, number],
      dimensions: ocp.boundingBox.dimensions.map(round4) as [number, number, number],
      center: ocp.boundingBox.center.map(round4) as [number, number, number],
      units,
    };
  }

  const viewerPayload: ViewerMeshPayload | null = exactBrep && ocp?.positions
    ? {
        kind: 'mesh',
        units,
        positions: ocp.positions,
        edgePositions: edgeSegments.length > 0 ? edgeSegments : undefined,
        boundingBox: bbox!,
      }
    : buildPreviewFromEdgesOrPoints(edgeSegments, [], bbox, units);

  // IGES Directory Entry uses 2 lines per entity, so divide counts by 2
  const entityCount = (code: number) => Math.ceil((dirTypes.get(code) || 0) / 2);

  return {
    formatCode: 'IGES',
    supportStatus: 'PARTIALLY_SUPPORTED',
    processorName: exactBrep ? 'ocp_iges_processor' : 'iges_processor',
    processorVersion: '1.0.0',
    measurementBasis: exactBrep ? 'brep_exact' : 'none',
    units,
    unitsAssumed,
    documentName: hollerithMatches[2] || originalFilename,
    author: hollerithMatches[7] || null,
    creationTimestamp: null,
    boundingBox: bbox,
    extractedMetadata: {
      originatingSystem: hollerithMatches[3] || null,
      circularArcs: entityCount(100),
      lines: entityCount(110),
      nurbsCurves: entityCount(126),
      nurbsSurfaces: entityCount(128),
      trimmedSurfaces: entityCount(144),
    },
    geometryMetadata: {
      solidCount: ocp?.solidCount ?? entityCount(186),
      surfaceCount: entityCount(120) + entityCount(128) + entityCount(144),
      faceCount: ocp?.faceCount ?? entityCount(144),
      edgeCount: ocp?.edgeCount ?? entityCount(110) + entityCount(100) + entityCount(126),
      vertexCount: ocp?.vertexCount ?? entityCount(116),
      volume: exactBrep && ocp?.volume != null ? round4(ocp.volume) : null,
      surfaceArea: exactBrep && ocp?.surfaceArea != null ? round4(ocp.surfaceArea) : null,
      exactBrepEvaluated: exactBrep,
    },
    assemblyHierarchy: null,
    viewerPayload,
    warnings,
    provenance: {
      source: exactBrep ? 'cad_geometry_worker.py (OpenCASCADE OCP)' : 'iges_processor (IGES 5.x 80-col parser)',
      method: exactBrep ? 'OpenCASCADE IGES reader' : 'IGES Global/Directory/Parameter parser',
      exactBrep,
    },
  };
}
