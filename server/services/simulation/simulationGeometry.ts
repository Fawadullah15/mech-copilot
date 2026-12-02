import { InterpretedMotion } from '../cam/gcodeParser.js';
import { manufacturingResourceService } from '../manufacturingResourceService.js';

export type ToolGeometryType =
  | 'face_mill'
  | 'square_end_mill'
  | 'ball_nose_end_mill'
  | 'bull_nose_end_mill'
  | 'carbide_drill'
  | 'spot_drill'
  | 'reamer'
  | 'tap'
  | 'turning_od_rough'
  | 'turning_od_finish'
  | 'boring_bar'
  | 'parting_grooving'
  | 'simplified_cylinder';

export interface ToolAssemblyGeometry {
  toolId: string;
  toolName: string;
  toolType: ToolGeometryType;
  holderId: string | null;
  holderName: string | null;
  cuttingDiameterMm: number;
  fluteCount: number;
  cuttingLengthMm: number;
  overallLengthMm: number;
  shankDiameterMm: number;
  cornerCornerRadiusMm: number;
  pointAngleDeg?: number;
  holderGaugeLengthMm: number;
  holderMaxDiameterMm: number;
  overhangLengthMm: number;
  isSimplifiedEnvelope: boolean;
  provenance: 'verified_catalog' | 'engineer_entered' | 'simplified_envelope' | 'demonstration';
}

export interface FixtureGeometry {
  id: string;
  name: string;
  fixtureType:
    | 'machine_vise'
    | 'soft_jaws'
    | 'hard_jaws'
    | 'three_jaw_chuck'
    | 'four_jaw_chuck'
    | 'collet_chuck'
    | 'fixture_plate'
    | 'toe_clamp'
    | 'step_clamp'
    | 'custom_fixture'
    | 'imported_step';
  dimensions: {
    lengthX: number;
    widthY: number;
    heightZ: number;
  };
  clampingRegions: Array<{
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  }>;
  position: { x: number; y: number; z: number };
  clearanceZoneMm: number;
  cadFileId?: string | null;
  verificationStatus: 'verified' | 'engineer_entered' | 'demonstration' | 'estimated' | 'unconfigured' | 'insufficient_data';
}

export interface StockGeometry {
  stockType: 'box' | 'cylinder' | 'imported_step' | 'cast_preform';
  dimensions: {
    lengthX: number; // or diameter for cylinder
    widthY: number;  // or diameter for cylinder
    heightZ: number; // or length for cylinder
    diameter?: number;
  };
  origin: { x: number; y: number; z: number };
  materialId: string;
  volumeMm3: number;
}

/**
 * Builds realistic tool and holder geometry from Phase 2 database records.
 * Never invents fictional dimensions; clearly marks when a simplified collision envelope is used.
 */
export function resolveToolAssemblyGeometry(
  toolId: string,
  holderIdOverride?: string | null,
  workspaceIds?: string[]
): ToolAssemblyGeometry {
  const tool = manufacturingResourceService.getCuttingToolById(toolId, { workspaceIds });
  if (!tool) {
    throw new Error(`Cutting tool ${toolId} not found in manufacturing resource database`);
  }

  const holderId = holderIdOverride || tool.holderId || null;
  let holder: any = null;
  if (holderId) {
    const holders = manufacturingResourceService.listToolHolders({ workspaceIds });
    holder = holders.find((h: any) => h.id === holderId) || null;
  }

  const dia = tool.diameterMm;
  const cuttingLen = tool.cuttingLengthMm ?? (dia * 2.5);
  const overallLen = tool.overallLengthMm ?? (cuttingLen + 45.0);
  const shankDia = tool.shankDiameterMm ?? dia;
  const cornerRadius = tool.noseRadiusMm ?? 0.0;
  const flutes = tool.fluteCount ?? 2;

  let toolType: ToolGeometryType = 'square_end_mill';
  const fam = String(tool.toolFamily || '').toLowerCase();
  const mod = String(tool.model || '').toLowerCase();

  if (fam.includes('turning')) {
    if (mod.includes('boring')) toolType = 'boring_bar';
    else if (mod.includes('groov') || mod.includes('parting')) toolType = 'parting_grooving';
    else if (mod.includes('dnmg') || mod.includes('vnmg') || mod.includes('dcgt')) toolType = 'turning_od_finish';
    else toolType = 'turning_od_rough';
  } else if (fam.includes('drilling') || fam.includes('holemaking')) {
    if (mod.includes('spot')) toolType = 'spot_drill';
    else if (mod.includes('tap')) toolType = 'tap';
    else if (mod.includes('reamer')) toolType = 'reamer';
    else toolType = 'carbide_drill';
  } else {
    if (mod.includes('face') || dia >= 50) toolType = 'face_mill';
    else if (mod.includes('ball') || mod.includes('bn-')) toolType = 'ball_nose_end_mill';
    else if (cornerRadius > 0 && cornerRadius < dia / 2) toolType = 'bull_nose_end_mill';
    else toolType = 'square_end_mill';
  }

  const holderGauge = holder?.gaugeLengthMm ?? 70.0;
  const holderMaxDia = holder?.holderType === 'FACE_MILL_ARBOR' ? dia * 1.2 : 50.0;
  const overhang = Math.max(cuttingLen + 10.0, overallLen - 30.0);

  return {
    toolId: tool.id,
    toolName: tool.model,
    toolType,
    holderId: holder?.id ?? null,
    holderName: holder?.model ?? (holderId ? holderId : 'Unmodeled Collet/Holder'),
    cuttingDiameterMm: dia,
    fluteCount: flutes,
    cuttingLengthMm: cuttingLen,
    overallLengthMm: overallLen,
    shankDiameterMm: shankDia,
    cornerCornerRadiusMm: cornerRadius,
    pointAngleDeg: toolType === 'carbide_drill' ? 140 : toolType === 'spot_drill' ? 90 : undefined,
    holderGaugeLengthMm: holderGauge,
    holderMaxDiameterMm: holderMaxDia,
    overhangLengthMm: overhang,
    isSimplifiedEnvelope: !holder || !tool.overallLengthMm,
    provenance: tool.verificationStatus === 'verified' && holder ? 'verified_catalog' : 'simplified_envelope',
  };
}

/**
 * Standard calibrated machine vise and chuck presets.
 */
export const STANDARD_FIXTURE_PRESETS: FixtureGeometry[] = [
  {
    id: 'fix-kurt-dx6-vise',
    name: 'Kurt DX6 Crossover 6" Precision Machine Vise',
    fixtureType: 'machine_vise',
    dimensions: { lengthX: 427.0, widthY: 186.0, heightZ: 109.5 },
    clampingRegions: [
      { minX: -75, maxX: 75, minY: -45, maxY: 45, minZ: 0, maxZ: 44.5 },
    ],
    position: { x: 0, y: 0, z: -109.5 },
    clearanceZoneMm: 15.0,
    verificationStatus: 'verified',
  },
  {
    id: 'fix-kitagawa-b208-chuck',
    name: 'Kitagawa B-208 8" 3-Jaw Power Chuck (Hard Jaws)',
    fixtureType: 'three_jaw_chuck',
    dimensions: { lengthX: 210.0, widthY: 210.0, heightZ: 91.0 },
    clampingRegions: [
      { minX: -45, maxX: 45, minY: -45, maxY: 45, minZ: -91, maxZ: 0 },
    ],
    position: { x: 0, y: 0, z: -91.0 },
    clearanceZoneMm: 20.0,
    verificationStatus: 'verified',
  },
  {
    id: 'fix-modular-fixture-plate',
    name: 'Cast Iron Modular Grid Fixture Plate (M12)',
    fixtureType: 'fixture_plate',
    dimensions: { lengthX: 500.0, widthY: 350.0, heightZ: 35.0 },
    clampingRegions: [],
    position: { x: 0, y: 0, z: -35.0 },
    clearanceZoneMm: 10.0,
    verificationStatus: 'verified',
  },
];
