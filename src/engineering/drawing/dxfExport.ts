import type { ShaftSectionsModel } from './sectionsModel';

export interface ShaftDxfMeta {
  title: string;
  materialName?: string;
  revision?: string;
  scaleNote?: string;
}

export interface ParsedDxfLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  layer: string;
}

export interface ParsedDxfText {
  text: string;
  layer: string;
}

export interface ParsedShaftDxf {
  lines: ParsedDxfLine[];
  texts: ParsedDxfText[];
  insUnits: number | null;
}

const LAYERS = ['PROFILE', 'CENTERLINE', 'DIMENSIONS', 'TEXT'] as const;

function fmt(value: number): string {
  const rounded = Number(value.toFixed(3));
  return String(rounded);
}

function pair(code: number, value: string | number): string {
  return `${code}\n${value}\n`;
}

function lineEntity(layer: string, x1: number, y1: number, x2: number, y2: number): string {
  return (
    pair(0, 'LINE') +
    pair(8, layer) +
    pair(10, fmt(x1)) +
    pair(20, fmt(y1)) +
    pair(30, '0') +
    pair(11, fmt(x2)) +
    pair(21, fmt(y2)) +
    pair(31, '0')
  );
}

function textEntity(layer: string, x: number, y: number, height: number, text: string): string {
  return (
    pair(0, 'TEXT') +
    pair(8, layer) +
    pair(10, fmt(x)) +
    pair(20, fmt(y)) +
    pair(30, '0') +
    pair(40, fmt(height)) +
    pair(1, text)
  );
}

export function generateShaftDxf(model: ShaftSectionsModel, meta: ShaftDxfMeta): string {
  const maxRadius = model.maxDiameterMm / 2;
  const textHeight = Math.max(2.5, maxRadius * 0.18);
  const dimGap = Math.max(4, maxRadius * 0.35);
  const total = model.totalLengthMm;

  let dxf = '';
  dxf += pair(0, 'SECTION') + pair(2, 'HEADER');
  dxf += pair(9, '$ACADVER') + pair(1, 'AC1009');
  dxf += pair(9, '$INSUNITS') + pair(70, '4');
  dxf += pair(9, '$MEASUREMENT') + pair(70, '1');
  dxf += pair(0, 'ENDSEC');

  dxf += pair(0, 'SECTION') + pair(2, 'TABLES');
  dxf += pair(0, 'TABLE') + pair(2, 'LAYER') + pair(70, String(LAYERS.length));
  for (const layer of LAYERS) {
    dxf += pair(0, 'LAYER') + pair(2, layer) + pair(70, '0') + pair(62, '7') + pair(6, 'CONTINUOUS');
  }
  dxf += pair(0, 'ENDTAB') + pair(0, 'ENDSEC');

  dxf += pair(0, 'SECTION') + pair(2, 'ENTITIES');

  // Closed profile outline: top profile, end line, mirrored bottom profile, start line.
  const pts = model.profilePoints;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a.xMm === b.xMm && a.radiusMm === b.radiusMm) continue;
    dxf += lineEntity('PROFILE', a.xMm, a.radiusMm, b.xMm, b.radiusMm);
  }
  const firstRadius = pts[0].radiusMm;
  const lastRadius = pts[pts.length - 1].radiusMm;
  dxf += lineEntity('PROFILE', total, lastRadius, total, -lastRadius);
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i];
    const b = pts[i - 1];
    if (a.xMm === b.xMm && a.radiusMm === b.radiusMm) continue;
    dxf += lineEntity('PROFILE', a.xMm, -a.radiusMm, b.xMm, -b.radiusMm);
  }
  dxf += lineEntity('PROFILE', 0, -firstRadius, 0, firstRadius);

  // Centerline along the shaft axis.
  dxf += lineEntity('CENTERLINE', -dimGap, 0, total + dimGap, 0);

  // Per-section dimensions.
  const lengthDimY = -(maxRadius + dimGap);
  for (const section of model.sections) {
    const midX = (section.xStartMm + section.xEndMm) / 2;
    // Diameter dimension: vertical line through the section at its midpoint.
    dxf += lineEntity('DIMENSIONS', midX, -section.radiusMm, midX, section.radiusMm);
    dxf += textEntity('DIMENSIONS', midX, section.radiusMm + dimGap * 0.4, textHeight, `%%C${fmt(section.diameterMm)}`);
    // Length dimension below the profile.
    dxf += lineEntity('DIMENSIONS', section.xStartMm, lengthDimY, section.xEndMm, lengthDimY);
    dxf += textEntity('DIMENSIONS', midX, lengthDimY - textHeight * 1.4, textHeight, fmt(section.lengthMm));
  }

  // Overall length dimension.
  const overallY = lengthDimY - dimGap * 1.6;
  dxf += lineEntity('DIMENSIONS', 0, overallY, total, overallY);
  dxf += textEntity('DIMENSIONS', total / 2, overallY - textHeight * 1.4, textHeight, `OVERALL ${fmt(total)}`);

  // Title block text.
  const titleX = 0;
  let titleY = maxRadius + dimGap * 2.2;
  const titleLines = [
    meta.title,
    ...(meta.materialName ? [`Material: ${meta.materialName}`] : []),
    ...(meta.revision ? [`Revision: ${meta.revision}`] : []),
    `Units: mm${meta.scaleNote ? ` | ${meta.scaleNote}` : ' | Scale: 1:1 (model units)'}`,
    'Preliminary drawing generated from user-provided section geometry',
  ];
  for (const line of titleLines) {
    dxf += textEntity('TEXT', titleX, titleY, textHeight, line);
    titleY -= textHeight * 1.6;
  }

  dxf += pair(0, 'ENDSEC') + pair(0, 'EOF');
  return dxf;
}

export function parseShaftDxf(dxf: string): ParsedShaftDxf {
  const rawLines = dxf.split(/\r?\n/);
  const pairs: Array<{ code: number; value: string }> = [];
  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    const code = Number.parseInt(rawLines[i].trim(), 10);
    if (Number.isNaN(code)) continue;
    pairs.push({ code, value: rawLines[i + 1] });
  }

  const lines: ParsedDxfLine[] = [];
  const texts: ParsedDxfText[] = [];
  let insUnits: number | null = null;

  let entityType: string | null = null;
  let current: Record<number, string> = {};
  let expectInsUnits = false;

  const flush = () => {
    if (entityType === 'LINE') {
      lines.push({
        x1: Number(current[10]),
        y1: Number(current[20]),
        x2: Number(current[11]),
        y2: Number(current[21]),
        layer: current[8] || '',
      });
    } else if (entityType === 'TEXT') {
      texts.push({ text: current[1] || '', layer: current[8] || '' });
    }
    current = {};
  };

  for (const { code, value } of pairs) {
    if (expectInsUnits && code === 70) {
      insUnits = Number.parseInt(value.trim(), 10);
      expectInsUnits = false;
      continue;
    }
    if (code === 9 && value.trim() === '$INSUNITS') {
      expectInsUnits = true;
      continue;
    }
    if (code === 0) {
      flush();
      entityType = value.trim();
      continue;
    }
    if (entityType === 'LINE' || entityType === 'TEXT') {
      current[code] = value.trim();
    }
  }
  flush();

  return { lines, texts, insUnits };
}
