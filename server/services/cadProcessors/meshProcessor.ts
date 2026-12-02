import type { BoundingBox3D, CadProcessingOutput, ViewerMeshPayload } from './types.js';

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function vertexKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
}

interface MeshMetrics {
  triangleCount: number;
  uniqueVertexCount: number;
  surfaceArea: number;
  signedVolume: number;
  centerOfMass: [number, number, number] | null;
  isWatertight: boolean;
  openBoundaryEdges: number;
  nonManifoldEdges: number;
  connectedComponents: number;
  boundingBox: BoundingBox3D;
}

function analyzeTriangleSoup(positions: number[], units: string): MeshMetrics {
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) {
    throw new Error('Mesh contains zero triangles');
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let totalArea = 0;
  let signedVol6 = 0;
  let cxSum = 0, cySum = 0, czSum = 0;
  let areaCxSum = 0, areaCySum = 0, areaCzSum = 0;

  const vertexIndexMap = new Map<string, number>();
  const triVerts: Array<[number, number, number]> = new Array(triCount);
  const edgeCounts = new Map<string, number>();
  const vertToTris = new Map<number, number[]>();

  for (let t = 0; t < triCount; t++) {
    const base = t * 9;
    const x0 = positions[base], y0 = positions[base + 1], z0 = positions[base + 2];
    const x1 = positions[base + 3], y1 = positions[base + 4], z1 = positions[base + 5];
    const x2 = positions[base + 6], y2 = positions[base + 7], z2 = positions[base + 8];

    minX = Math.min(minX, x0, x1, x2);
    minY = Math.min(minY, y0, y1, y2);
    minZ = Math.min(minZ, z0, z1, z2);
    maxX = Math.max(maxX, x0, x1, x2);
    maxY = Math.max(maxY, y0, y1, y2);
    maxZ = Math.max(maxZ, z0, z1, z2);

    // Cross product (v1 - v0) x (v2 - v0)
    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
    const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area = 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    totalArea += area;

    // Signed tetrahedron volume * 6 = v0 . (v1 x v2)
    const tet6 =
      x0 * (y1 * z2 - z1 * y2) -
      y0 * (x1 * z2 - z1 * x2) +
      z0 * (x1 * y2 - y1 * x2);
    signedVol6 += tet6;
    cxSum += tet6 * (x0 + x1 + x2) * 0.25;
    cySum += tet6 * (y0 + y1 + y2) * 0.25;
    czSum += tet6 * (z0 + z1 + z2) * 0.25;

    areaCxSum += area * ((x0 + x1 + x2) / 3);
    areaCySum += area * ((y0 + y1 + y2) / 3);
    areaCzSum += area * ((z0 + z1 + z2) / 3);

    const idxTuple: [number, number, number] = [0, 0, 0];
    const coords: Array<[number, number, number]> = [
      [x0, y0, z0],
      [x1, y1, z1],
      [x2, y2, z2],
    ];
    for (let k = 0; k < 3; k++) {
      const key = vertexKey(coords[k][0], coords[k][1], coords[k][2]);
      let vIdx = vertexIndexMap.get(key);
      if (vIdx === undefined) {
        vIdx = vertexIndexMap.size;
        vertexIndexMap.set(key, vIdx);
        vertToTris.set(vIdx, []);
      }
      idxTuple[k] = vIdx;
      vertToTris.get(vIdx)!.push(t);
    }
    triVerts[t] = idxTuple;

    for (let e = 0; e < 3; e++) {
      const a = idxTuple[e];
      const b = idxTuple[(e + 1) % 3];
      const undirected = a < b ? `${a}:${b}` : `${b}:${a}`;
      edgeCounts.set(undirected, (edgeCounts.get(undirected) || 0) + 1);
    }
  }

  let openBoundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const cnt of edgeCounts.values()) {
    if (cnt === 1) openBoundaryEdges++;
    else if (cnt > 2) nonManifoldEdges++;
  }
  const isWatertight = openBoundaryEdges === 0 && nonManifoldEdges === 0;

  // Connected components via BFS across shared vertices
  const visited = new Uint8Array(triCount);
  let connectedComponents = 0;
  for (let t = 0; t < triCount; t++) {
    if (visited[t]) continue;
    connectedComponents++;
    const queue: number[] = [t];
    visited[t] = 1;
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      const [v0, v1, v2] = triVerts[curr];
      for (const vid of [v0, v1, v2]) {
        const neighbors = vertToTris.get(vid)!;
        for (const nb of neighbors) {
          if (!visited[nb]) {
            visited[nb] = 1;
            queue.push(nb);
          }
        }
      }
    }
  }

  const volume = Math.abs(signedVol6) / 6.0;
  let centerOfMass: [number, number, number] | null = null;
  if (isWatertight && Math.abs(signedVol6) > 1e-12) {
    centerOfMass = [round4(cxSum / signedVol6), round4(cySum / signedVol6), round4(czSum / signedVol6)];
  } else if (totalArea > 1e-12) {
    centerOfMass = [round4(areaCxSum / totalArea), round4(areaCySum / totalArea), round4(areaCzSum / totalArea)];
  }

  return {
    triangleCount: triCount,
    uniqueVertexCount: vertexIndexMap.size,
    surfaceArea: round4(totalArea),
    signedVolume: round4(volume),
    centerOfMass,
    isWatertight,
    openBoundaryEdges,
    nonManifoldEdges,
    connectedComponents,
    boundingBox: {
      min: [round4(minX), round4(minY), round4(minZ)],
      max: [round4(maxX), round4(maxY), round4(maxZ)],
      dimensions: [round4(maxX - minX), round4(maxY - minY), round4(maxZ - minZ)],
      center: [round4((minX + maxX) / 2), round4((minY + maxY) / 2), round4((minZ + maxZ) / 2)],
      units,
    },
  };
}

export function processStlBuffer(buffer: Buffer, originalFilename: string): CadProcessingOutput {
  const head = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').trimStart();
  const isAscii = head.toLowerCase().startsWith('solid ') && buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8').toLowerCase().includes('facet');

  const positions: number[] = [];
  const normals: number[] = [];
  let headerLabel: string | null = null;
  let encoding: 'ascii' | 'binary' = 'binary';

  if (isAscii) {
    encoding = 'ascii';
    const text = buffer.toString('utf8');
    const lines = text.split(/\r?\n/);
    const first = lines[0]?.trim() || '';
    headerLabel = first.replace(/^solid\s*/i, '').trim() || null;

    let currentNormal: [number, number, number] = [0, 0, 1];
    let facetVerts: number[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line.toLowerCase().startsWith('facet normal')) {
        const parts = line.split(/\s+/);
        currentNormal = [Number(parts[2]) || 0, Number(parts[3]) || 0, Number(parts[4]) || 0];
        facetVerts = [];
      } else if (line.toLowerCase().startsWith('vertex')) {
        const parts = line.split(/\s+/);
        const x = Number(parts[1]);
        const y = Number(parts[2]);
        const z = Number(parts[3]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          facetVerts.push(x, y, z);
        }
      } else if (line.toLowerCase().startsWith('endfacet')) {
        if (facetVerts.length === 9) {
          positions.push(...facetVerts);
          normals.push(...currentNormal, ...currentNormal, ...currentNormal);
        }
        facetVerts = [];
      }
    }
  } else {
    if (buffer.length < 84) {
      throw new Error('Corrupted binary STL: smaller than 84-byte header');
    }
    headerLabel = buffer.subarray(0, 80).toString('utf8').replace(/\0+$/, '').trim() || null;
    const triCount = buffer.readUInt32LE(80);
    if (buffer.length !== 84 + triCount * 50) {
      throw new Error(`Corrupted binary STL: expected ${84 + triCount * 50} bytes for ${triCount} triangles, got ${buffer.length}`);
    }
    for (let i = 0; i < triCount; i++) {
      const off = 84 + i * 50;
      const nx = buffer.readFloatLE(off);
      const ny = buffer.readFloatLE(off + 4);
      const nz = buffer.readFloatLE(off + 8);
      for (let v = 0; v < 3; v++) {
        const vOff = off + 12 + v * 12;
        positions.push(
          buffer.readFloatLE(vOff),
          buffer.readFloatLE(vOff + 4),
          buffer.readFloatLE(vOff + 8)
        );
        normals.push(nx, ny, nz);
      }
    }
  }

  const metrics = analyzeTriangleSoup(positions, 'mm');
  const warnings: string[] = [
    'STL format does not encode physical units in its specification; dimensions default to millimeters (mm).',
  ];
  if (!metrics.isWatertight) {
    warnings.push(
      `Mesh is not watertight (${metrics.openBoundaryEdges} open boundary edges, ${metrics.nonManifoldEdges} non-manifold edges); enclosed volume is approximate.`
    );
  }

  const viewerPayload: ViewerMeshPayload = {
    kind: 'mesh',
    units: 'mm',
    positions,
    normals,
    boundingBox: metrics.boundingBox,
  };

  return {
    formatCode: 'STL',
    supportStatus: 'SUPPORTED',
    processorName: 'stl_processor',
    processorVersion: '1.0.0',
    measurementBasis: 'mesh_approximation',
    units: 'mm',
    unitsAssumed: true,
    documentName: headerLabel || originalFilename,
    author: null,
    creationTimestamp: null,
    boundingBox: metrics.boundingBox,
    extractedMetadata: {
      encoding,
      stlHeader: headerLabel,
    },
    geometryMetadata: {
      triangleCount: metrics.triangleCount,
      vertexCount: metrics.uniqueVertexCount,
      surfaceArea: metrics.surfaceArea,
      surfaceAreaUnit: 'mm^2',
      volume: metrics.isWatertight ? metrics.signedVolume : null,
      approximateVolume: metrics.signedVolume,
      volumeUnit: 'mm^3',
      centerOfMass: metrics.centerOfMass,
      watertight: metrics.isWatertight,
      openBoundaryEdges: metrics.openBoundaryEdges,
      nonManifoldEdges: metrics.nonManifoldEdges,
      connectedComponents: metrics.connectedComponents,
    },
    assemblyHierarchy: null,
    viewerPayload,
    warnings,
    provenance: {
      source: 'stl_processor',
      method: `STL ${encoding} parser with signed tetrahedron volume & half-edge manifoldness check`,
      exactBrep: false,
    },
  };
}

export function processObjBuffer(buffer: Buffer, originalFilename: string): CadProcessingOutput {
  const text = buffer.toString('utf8');
  const vertices: Array<[number, number, number]> = [];
  const positions: number[] = [];
  const components: Array<{ name: string; triangleStart: number; triangleCount: number }> = [];
  let currentGroup = originalFilename;
  let groupStartTri = 0;

  const flushGroup = () => {
    const totalTris = Math.floor(positions.length / 9);
    if (totalTris > groupStartTri) {
      components.push({
        name: currentGroup,
        triangleStart: groupStartTri,
        triangleCount: totalTris - groupStartTri,
      });
      groupStartTri = totalTris;
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const tag = parts[0];

    if (tag === 'v' && parts.length >= 4) {
      const x = Number(parts[1]), y = Number(parts[2]), z = Number(parts[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        vertices.push([x, y, z]);
      }
    } else if ((tag === 'o' || tag === 'g') && parts.length >= 2) {
      flushGroup();
      currentGroup = parts.slice(1).join(' ');
    } else if (tag === 'f' && parts.length >= 4) {
      const faceIndices: number[] = [];
      for (let i = 1; i < parts.length; i++) {
        const idxStr = parts[i].split('/')[0];
        let idx = parseInt(idxStr, 10);
        if (Number.isNaN(idx)) continue;
        if (idx < 0) idx = vertices.length + idx;
        else idx = idx - 1;
        if (idx >= 0 && idx < vertices.length) {
          faceIndices.push(idx);
        }
      }
      // Fan triangulation for triangles, quads, and polygons
      for (let i = 1; i + 1 < faceIndices.length; i++) {
        const a = vertices[faceIndices[0]];
        const b = vertices[faceIndices[i]];
        const c = vertices[faceIndices[i + 1]];
        positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      }
    }
  }
  flushGroup();

  const metrics = analyzeTriangleSoup(positions, 'mm');
  const warnings: string[] = [
    'Wavefront OBJ does not mandate physical units; coordinates are treated as millimeters (mm) unless scaled downstream.',
  ];
  if (!metrics.isWatertight) {
    warnings.push(`OBJ mesh is open (${metrics.openBoundaryEdges} boundary edges); solid volume is omitted.`);
  }

  const viewerPayload: ViewerMeshPayload = {
    kind: 'mesh',
    units: 'mm',
    positions,
    boundingBox: metrics.boundingBox,
    components: components.length > 0 ? components : undefined,
  };

  return {
    formatCode: 'OBJ',
    supportStatus: 'SUPPORTED',
    processorName: 'obj_processor',
    processorVersion: '1.0.0',
    measurementBasis: 'mesh_approximation',
    units: 'mm',
    unitsAssumed: true,
    documentName: originalFilename,
    author: null,
    creationTimestamp: null,
    boundingBox: metrics.boundingBox,
    extractedMetadata: {
      objectGroups: components.map((c) => c.name),
      componentCount: components.length || 1,
    },
    geometryMetadata: {
      triangleCount: metrics.triangleCount,
      vertexCount: metrics.uniqueVertexCount,
      surfaceArea: metrics.surfaceArea,
      surfaceAreaUnit: 'mm^2',
      volume: metrics.isWatertight ? metrics.signedVolume : null,
      volumeUnit: 'mm^3',
      centerOfMass: metrics.centerOfMass,
      watertight: metrics.isWatertight,
      openBoundaryEdges: metrics.openBoundaryEdges,
      nonManifoldEdges: metrics.nonManifoldEdges,
      connectedComponents: metrics.connectedComponents,
    },
    assemblyHierarchy:
      components.length > 1
        ? components.map((c, idx) => ({
            id: `obj-grp-${idx + 1}`,
            name: c.name,
            children: [],
          }))
        : null,
    viewerPayload,
    warnings,
    provenance: {
      source: 'obj_processor',
      method: 'Wavefront OBJ triangulated mesh parser',
      exactBrep: false,
    },
  };
}
