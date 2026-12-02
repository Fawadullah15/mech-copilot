import type { CadProcessingOutput, DxfEntityItem, ViewerDxfPayload } from './types.js';

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

const INSUNITS_MAP: Record<number, string> = {
  0: 'unitless',
  1: 'in',
  2: 'ft',
  4: 'mm',
  5: 'cm',
  6: 'm',
};

interface DxfPair {
  code: number;
  value: string;
}

function parseDxfPairs(text: string): DxfPair[] {
  const lines = text.split(/\r?\n/);
  const pairs: DxfPair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (!Number.isNaN(code)) {
      pairs.push({ code, value: lines[i + 1].trim() });
    }
  }
  return pairs;
}

export function processDxfBuffer(buffer: Buffer, originalFilename: string): CadProcessingOutput {
  const text = buffer.toString('utf8');
  const pairs = parseDxfPairs(text);
  if (pairs.length < 4) {
    throw new Error('Invalid DXF file: insufficient group-code pairs');
  }

  let section = '';
  let tableName = '';
  let acadVersion: string | null = null;
  let units: string | null = null;
  let unitsAssumed = false;
  let currentHeaderVar = '';

  const layersMap = new Map<string, { name: string; colorIndex: number; visible: boolean; frozen: boolean }>();
  const blocks: string[] = [];
  const entities: DxfEntityItem[] = [];
  const unsupportedEntityCounts: Record<string, number> = {};

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const expandBounds = (x?: number, y?: number) => {
    if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  };

  let i = 0;
  while (i < pairs.length) {
    const { code, value } = pairs[i];

    if (code === 0 && value === 'SECTION') {
      i++;
      if (i < pairs.length && pairs[i].code === 2) {
        section = pairs[i].value.toUpperCase();
      }
      i++;
      continue;
    }
    if (code === 0 && value === 'ENDSEC') {
      section = '';
      tableName = '';
      i++;
      continue;
    }

    if (section === 'HEADER') {
      if (code === 9) {
        currentHeaderVar = value;
      } else if (currentHeaderVar === '$ACADVER' && code === 1) {
        acadVersion = value;
      } else if (currentHeaderVar === '$INSUNITS' && code === 70) {
        const uCode = parseInt(value, 10);
        units = INSUNITS_MAP[uCode] || 'mm';
      }
      i++;
      continue;
    }

    if (section === 'TABLES') {
      if (code === 0 && value === 'TABLE') {
        i++;
        if (i < pairs.length && pairs[i].code === 2) tableName = pairs[i].value.toUpperCase();
        i++;
        continue;
      }
      if (code === 0 && value === 'LAYER' && tableName === 'LAYER') {
        let name = '0';
        let colorIndex = 7;
        let flags = 0;
        i++;
        while (i < pairs.length && pairs[i].code !== 0) {
          const p = pairs[i];
          if (p.code === 2) name = p.value;
          else if (p.code === 62) colorIndex = parseInt(p.value, 10) || 7;
          else if (p.code === 70) flags = parseInt(p.value, 10) || 0;
          i++;
        }
        layersMap.set(name, {
          name,
          colorIndex: Math.abs(colorIndex),
          visible: colorIndex >= 0,
          frozen: (flags & 1) !== 0,
        });
        continue;
      }
      i++;
      continue;
    }

    if (section === 'BLOCKS') {
      if (code === 0 && value === 'BLOCK') {
        i++;
        while (i < pairs.length && pairs[i].code !== 0) {
          if (pairs[i].code === 2 && pairs[i].value && !pairs[i].value.startsWith('*')) {
            blocks.push(pairs[i].value);
          }
          i++;
        }
        continue;
      }
      i++;
      continue;
    }

    if (section === 'ENTITIES' && code === 0) {
      const entityType = value.toUpperCase();
      if (entityType === 'SEQEND') {
        i++;
        continue;
      }

      const props: DxfPair[] = [];
      i++;
      while (i < pairs.length && pairs[i].code !== 0) {
        props.push(pairs[i]);
        i++;
      }

      const getVal = (c: number): string | undefined => props.find((p) => p.code === c)?.value;
      const getNum = (c: number): number | undefined => {
        const v = getVal(c);
        if (v === undefined) return undefined;
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
      };
      const layer = getVal(8) || '0';
      if (!layersMap.has(layer)) {
        layersMap.set(layer, { name: layer, colorIndex: 7, visible: true, frozen: false });
      }
      const colorIndex = getNum(62);

      if (entityType === 'LINE') {
        const x1 = getNum(10) ?? 0, y1 = getNum(20) ?? 0;
        const x2 = getNum(11) ?? 0, y2 = getNum(21) ?? 0;
        expandBounds(x1, y1);
        expandBounds(x2, y2);
        entities.push({ type: 'LINE', layer, colorIndex, x1, y1, x2, y2 });
      } else if (entityType === 'CIRCLE') {
        const cx = getNum(10) ?? 0, cy = getNum(20) ?? 0, r = getNum(40) ?? 0;
        expandBounds(cx - r, cy - r);
        expandBounds(cx + r, cy + r);
        entities.push({ type: 'CIRCLE', layer, colorIndex, cx, cy, r });
      } else if (entityType === 'ARC') {
        const cx = getNum(10) ?? 0, cy = getNum(20) ?? 0, r = getNum(40) ?? 0;
        const startAngle = getNum(50) ?? 0, endAngle = getNum(51) ?? 360;
        expandBounds(cx - r, cy - r);
        expandBounds(cx + r, cy + r);
        entities.push({ type: 'ARC', layer, colorIndex, cx, cy, r, startAngle, endAngle });
      } else if (entityType === 'LWPOLYLINE' || entityType === 'SPLINE') {
        const pts: Array<[number, number]> = [];
        let pendingX: number | null = null;
        for (const p of props) {
          if (p.code === 10 || p.code === 11) {
            pendingX = Number(p.value);
          } else if ((p.code === 20 || p.code === 21) && pendingX !== null) {
            const py = Number(p.value);
            if (Number.isFinite(pendingX) && Number.isFinite(py)) {
              pts.push([pendingX, py]);
              expandBounds(pendingX, py);
            }
            pendingX = null;
          }
        }
        const closed = ((getNum(70) || 0) & 1) !== 0;
        entities.push({ type: entityType as 'LWPOLYLINE' | 'SPLINE', layer, colorIndex, points: pts, closed });
      } else if (entityType === 'TEXT' || entityType === 'MTEXT') {
        const x1 = getNum(10) ?? 0, y1 = getNum(20) ?? 0;
        const height = getNum(40) ?? 2.5;
        const textVal = getVal(1) || '';
        expandBounds(x1, y1);
        entities.push({ type: entityType as 'TEXT' | 'MTEXT', layer, colorIndex, x1, y1, height, text: textVal });
      } else if (entityType === 'DIMENSION') {
        const x1 = getNum(10) ?? 0, y1 = getNum(20) ?? 0;
        const x2 = getNum(13) ?? getNum(11) ?? x1;
        const y2 = getNum(23) ?? getNum(21) ?? y1;
        const textVal = getVal(1) || '';
        expandBounds(x1, y1);
        expandBounds(x2, y2);
        entities.push({ type: 'DIMENSION', layer, colorIndex, x1, y1, x2, y2, text: textVal });
      } else if (entityType === 'INSERT') {
        const x1 = getNum(10) ?? 0, y1 = getNum(20) ?? 0;
        const blockName = getVal(2) || 'BLOCK';
        expandBounds(x1, y1);
        entities.push({ type: 'INSERT', layer, colorIndex, x1, y1, blockName });
      } else if (entityType === 'POLYLINE') {
        const pts: Array<[number, number]> = [];
        const closed = ((getNum(70) || 0) & 1) !== 0;
        while (i < pairs.length) {
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'VERTEX') {
            i++;
            let vx: number | undefined, vy: number | undefined;
            while (i < pairs.length && pairs[i].code !== 0) {
              if (pairs[i].code === 10) vx = Number(pairs[i].value);
              if (pairs[i].code === 20) vy = Number(pairs[i].value);
              i++;
            }
            if (vx !== undefined && vy !== undefined && Number.isFinite(vx) && Number.isFinite(vy)) {
              pts.push([vx, vy]);
              expandBounds(vx, vy);
            }
          } else if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'SEQEND') {
            i++;
            break;
          } else {
            break;
          }
        }
        entities.push({ type: 'POLYLINE', layer, colorIndex, points: pts, closed });
      } else {
        unsupportedEntityCounts[entityType] = (unsupportedEntityCounts[entityType] || 0) + 1;
      }
      continue;
    }

    i++;
  }

  if (!units || units === 'unitless') {
    units = 'mm';
    unitsAssumed = true;
  }

  const safeMinX = Number.isFinite(minX) ? round4(minX) : 0;
  const safeMinY = Number.isFinite(minY) ? round4(minY) : 0;
  const safeMaxX = Number.isFinite(maxX) ? round4(maxX) : 0;
  const safeMaxY = Number.isFinite(maxY) ? round4(maxY) : 0;

  const layers = Array.from(layersMap.values());
  const warnings: string[] = [];
  if (unitsAssumed) {
    warnings.push('DXF $INSUNITS was missing or unitless; 2D extents are displayed assuming millimeters (mm).');
  }
  const unsupportedTotal = Object.values(unsupportedEntityCounts).reduce((a, b) => a + b, 0);
  if (unsupportedTotal > 0) {
    warnings.push(
      `Drawing contains ${unsupportedTotal} unsupported DXF entity record(s) (${Object.keys(unsupportedEntityCounts).join(', ')}); tracked explicitly without silent removal.`
    );
  }

  const viewerPayload: ViewerDxfPayload = {
    kind: 'dxf_2d',
    units,
    acadVersion,
    layers,
    entities,
    unsupportedEntityCounts,
    extents: {
      minX: safeMinX,
      minY: safeMinY,
      maxX: safeMaxX,
      maxY: safeMaxY,
      width: round4(safeMaxX - safeMinX),
      height: round4(safeMaxY - safeMinY),
    },
  };

  return {
    formatCode: 'DXF',
    supportStatus: 'SUPPORTED',
    processorName: 'dxf_processor',
    processorVersion: '1.0.0',
    measurementBasis: 'drawing_vector',
    units,
    unitsAssumed,
    documentName: originalFilename,
    author: null,
    creationTimestamp: null,
    boundingBox: {
      min: [safeMinX, safeMinY, 0],
      max: [safeMaxX, safeMaxY, 0],
      dimensions: [round4(safeMaxX - safeMinX), round4(safeMaxY - safeMinY), 0],
      center: [round4((safeMinX + safeMaxX) / 2), round4((safeMinY + safeMaxY) / 2), 0],
      units,
    },
    extractedMetadata: {
      acadVersion,
      layerCount: layers.length,
      blockCount: blocks.length,
      blocks,
      entityCount: entities.length,
      unsupportedEntityCounts,
    },
    geometryMetadata: {
      lineCount: entities.filter((e) => e.type === 'LINE').length,
      circleCount: entities.filter((e) => e.type === 'CIRCLE').length,
      arcCount: entities.filter((e) => e.type === 'ARC').length,
      polylineCount: entities.filter((e) => e.type === 'LWPOLYLINE' || e.type === 'POLYLINE').length,
      splineCount: entities.filter((e) => e.type === 'SPLINE').length,
      dimensionCount: entities.filter((e) => e.type === 'DIMENSION').length,
      textCount: entities.filter((e) => e.type === 'TEXT' || e.type === 'MTEXT').length,
      width: round4(safeMaxX - safeMinX),
      height: round4(safeMaxY - safeMinY),
    },
    assemblyHierarchy: null,
    viewerPayload,
    warnings,
    provenance: {
      source: 'dxf_processor',
      method: 'AutoCAD DXF group-code section & vector entity parser',
      exactBrep: false,
    },
  };
}
