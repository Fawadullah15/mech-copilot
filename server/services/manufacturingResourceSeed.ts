export type ResourceSourceType =
  | 'manufacturer_spec'
  | 'standard_derived'
  | 'supplier_quotation'
  | 'engineer_entered'
  | 'demonstration'
  | 'unverified_estimate';

export type ResourceVerificationStatus =
  | 'verified'
  | 'unverified'
  | 'unconfigured'
  | 'superseded'
  | 'archived';

export interface SeedSourceSpec {
  id: string;
  sourceName: string;
  sourceType: ResourceSourceType;
  referenceUrl: string | null;
  documentId: string;
  publicationDate: string | null;
  retrievalDate: string;
  conditions: string;
  verificationStatus: ResourceVerificationStatus;
  notes: string;
}

export const SEED_RESOURCE_SOURCES: SeedSourceSpec[] = [
  {
    id: 'src-asm-handbook-vol1',
    sourceName: 'ASM Handbook Vol. 1 & ASTM A29 / A322 / A108 / A48',
    sourceType: 'standard_derived',
    referenceUrl: 'https://www.astm.org/a0029_a0029m-20.html',
    documentId: 'ASM-HB-V1 / ASTM-A29',
    publicationDate: '2020-01-01',
    retrievalDate: '2026-11-29',
    conditions: 'Room temperature 20 C, annealed or normalized/tempered bar stock per ASTM tables',
    verificationStatus: 'verified',
    notes: 'Published baseline mechanical, thermal, and hardness values.',
  },
  {
    id: 'src-mmpds-14',
    sourceName: 'MMPDS-14 Metallic Materials Properties Development and Standardization',
    sourceType: 'standard_derived',
    referenceUrl: 'https://www.mmpds.org/',
    documentId: 'MMPDS-14',
    publicationDate: '2019-07-01',
    retrievalDate: '2026-11-29',
    conditions: 'Aluminum and Titanium aerospace bar/extrusion S-basis values at 20 C',
    verificationStatus: 'verified',
    notes: 'Authoritative Al 6061-T6, Al 7075-T6, Ti-6Al-4V, and Inconel 718 properties.',
  },
  {
    id: 'src-astm-stainless-cda',
    sourceName: 'ASTM A276 / Special Metals Technical Bulletin / CDA C93200',
    sourceType: 'standard_derived',
    referenceUrl: null,
    documentId: 'ASTM-A276 / CDA-932',
    publicationDate: '2020-01-01',
    retrievalDate: '2026-11-29',
    conditions: 'Standard wrought austenitic stainless & continuous cast bronze baseline properties',
    verificationStatus: 'verified',
    notes: 'Verified stainless steel and bearing bronze handbooks.',
  },
  {
    id: 'src-plastics-datasheet',
    sourceName: 'ISO 29988 POM-C Engineering Acetal Copolymer Baseline Reference',
    sourceType: 'standard_derived',
    referenceUrl: null,
    documentId: 'ISO-29988-POM-C',
    publicationDate: '2019-01-01',
    retrievalDate: '2026-11-29',
    conditions: '23 C dry state standard extruded acetal copolymer rod',
    verificationStatus: 'verified',
    notes: 'Baseline polymer mechanical and thermal data; machinability unrated against AISI B1112.',
  },
  {
    id: 'src-iso-513-kienzle',
    sourceName: 'ISO 513 Material Classification & Kienzle Specific Cutting Force Reference Tables',
    sourceType: 'standard_derived',
    referenceUrl: 'https://www.iso.org/standard/50666.html',
    documentId: 'ISO-513 / DIN-6584',
    publicationDate: '2012-10-01',
    retrievalDate: '2026-11-29',
    conditions: 'Reference orthogonal cutting at h = 1.0 mm, b = 1.0 mm, rake angle +6 deg, flood emulsion where applicable',
    verificationStatus: 'verified',
    notes: 'Baseline ISO group P/M/K/N/S/H classification, kc1.1, and reference starting Vc/f/ap envelopes.',
  },
  {
    id: 'src-cnc-machine-catalog',
    sourceName: 'Public CNC Machine Builder Published Brochure Envelopes (Haas / DMG MORI / Mazak Reference Class)',
    sourceType: 'manufacturer_spec',
    referenceUrl: 'https://www.haascnc.com/machines.html',
    documentId: 'OEM-BROCHURE-REF-2025',
    publicationDate: '2025-01-01',
    retrievalDate: '2026-11-29',
    conditions: 'Standard 400V/50Hz or 440V/60Hz shop power; S6/peak vs continuous duty noted per spindle curve point',
    verificationStatus: 'verified',
    notes: 'Travel, spindle RPM bounds, power/torque operating points from published builder specifications; shop-specific hourly rates remain unconfigured.',
  },
  {
    id: 'src-tooling-catalog-ref',
    sourceName: 'ISO 1832 Indexable Insert & Solid Carbide Tooling Geometry Reference',
    sourceType: 'standard_derived',
    referenceUrl: 'https://www.iso.org/standard/51500.html',
    documentId: 'ISO-1832 / ISO-13399',
    publicationDate: '2019-01-01',
    retrievalDate: '2026-11-29',
    conditions: 'Reference starting tool geometry and uncoated/PVD/CVD application envelopes',
    verificationStatus: 'verified',
    notes: 'Starting reference cutting-parameter ranges require machine rigidity and workholding check on shop floor.',
  },
  {
    id: 'src-pricing-unconfigured',
    sourceName: 'Unconfigured Regional Rate Record (Awaiting Verified Supplier / Facility Tariff)',
    sourceType: 'unverified_estimate',
    referenceUrl: null,
    documentId: 'UNCONFIGURED-PRICING-POLICY',
    publicationDate: null,
    retrievalDate: '2026-11-29',
    conditions: 'Pending administrator entry from active mill quote, utility tariff, and labor ledger',
    verificationStatus: 'unconfigured',
    notes: 'No default or invented price is stored; administrator must configure and verify live local rates before cost estimation.',
  },
];

export interface AdditionalMaterialSeed {
  id: string;
  name: string;
  grade: string;
  category: string;
  designation: string;
  condition: string;
  specification: string;
  yieldStrength: number;
  tensileStrength: number;
  density: number;
  elasticModulus: number;
  poissonsRatio: number;
  shearModulus: number;
  thermalExpansion: number;
  hardnessHB: number | null;
  hardnessHRC: number | null;
  hardnessHV: number | null;
  thermalConductivityWmK: number | null;
  specificHeatJKgK: number | null;
  maxOperatingTempC: number | null;
  isoGroup: 'P' | 'M' | 'K' | 'N' | 'S' | 'H';
  machinabilityPercent: number | null;
  machinabilityMethod: string | null;
  suitableProcesses: string[];
  costCategory: 'Low' | 'Medium' | 'High' | 'Very High';
  sourceId: string;
  description: string;
}

export const ADDITIONAL_SYSTEM_MATERIALS: AdditionalMaterialSeed[] = [
  {
    id: 'astm-a48-class30',
    name: 'Gray Cast Iron Class 30',
    grade: 'ASTM A48 Class 30',
    category: 'Cast Iron',
    designation: 'UNS F12101',
    condition: 'As-Cast Flake Graphite Matrix',
    specification: 'ASTM A48 Class 30 / ISO 185 EN-GJL-200',
    yieldStrength: 170,
    tensileStrength: 214,
    density: 7150,
    elasticModulus: 103,
    poissonsRatio: 0.26,
    shearModulus: 40.9,
    thermalExpansion: 10.5,
    hardnessHB: 190,
    hardnessHRC: null,
    hardnessHV: null,
    thermalConductivityWmK: 46,
    specificHeatJKgK: 490,
    maxOperatingTempC: 370,
    isoGroup: 'K',
    machinabilityPercent: 75,
    machinabilityMethod: 'ASM Metals Handbook Machinability Rating (% relative to AISI B1112 = 100%)',
    suitableProcesses: ['CNC Turning', 'CNC Milling', 'Boring', 'Drilling', 'Face Milling'],
    costCategory: 'Low',
    sourceId: 'src-asm-handbook-vol1',
    description: 'Pearlitic gray cast iron offering high vibration damping, compressive strength, and free-machining graphite flakes for machine beds, housings, and bearing brackets.',
  },
  {
    id: 'pom-c-acetal',
    name: 'Acetal Copolymer (POM-C)',
    grade: 'POM-C Extruded',
    category: 'Engineering Plastic',
    designation: 'ISO 29988 POM-K',
    condition: 'As-Extruded Stress-Relieved Stock',
    specification: 'ISO 29988 / ASTM D6778',
    yieldStrength: 62,
    tensileStrength: 65,
    density: 1410,
    elasticModulus: 2.8,
    poissonsRatio: 0.35,
    shearModulus: 1.04,
    thermalExpansion: 110,
    hardnessHB: null,
    hardnessHRC: null,
    hardnessHV: null,
    thermalConductivityWmK: 0.31,
    specificHeatJKgK: 1470,
    maxOperatingTempC: 90,
    isoGroup: 'N',
    machinabilityPercent: null,
    machinabilityMethod: null,
    suitableProcesses: ['CNC Turning', '3-Axis CNC Milling', 'Drilling', 'Reaming'],
    costCategory: 'Low',
    sourceId: 'src-plastics-datasheet',
    description: 'Low-friction crystalline engineering thermoplastic with high dimensional stability for rollers, wear pads, bushings, and non-structural precision parts.',
  },
];

export const MATERIAL_METADATA_BACKFILL: Record<
  string,
  {
    grade: string;
    isoGroup: 'P' | 'M' | 'K' | 'N' | 'S' | 'H';
    hardnessHB: number | null;
    hardnessHRC: number | null;
    thermalConductivityWmK: number | null;
    specificHeatJKgK: number | null;
    machinabilityMethod: string | null;
    heatTreatmentConditions: string;
    suitableProcesses: string[];
    sourceId: string;
    kc11: number | null;
    kcMc: number | null;
    kcConditions: string;
    vcMin: number;
    vcMax: number;
    feedMin: number;
    feedMax: number;
    docMin: number;
    docMax: number;
    coolant: string;
  }
> = {
  'aisi-4140': {
    grade: 'AISI 4140 / SAE 4140',
    isoGroup: 'P',
    hardnessHB: 302,
    hardnessHRC: 32,
    thermalConductivityWmK: 42.6,
    specificHeatJKgK: 473,
    machinabilityMethod: 'ASM Metals Handbook (% relative to AISI B1112)',
    heatTreatmentConditions: 'Normalized 870 C, Quenched & Tempered 595 C (28-32 HRC)',
    suitableProcesses: ['CNC Turning', 'CNC Milling', 'Drilling', 'Keyway Slotting', 'Induction Hardening'],
    sourceId: 'src-asm-handbook-vol1',
    kc11: 2150,
    kcMc: 0.25,
    kcConditions: 'ISO 513 Group P low-alloy steel ~300 HB, uncoated/coated carbide rake +6 deg',
    vcMin: 110,
    vcMax: 210,
    feedMin: 0.12,
    feedMax: 0.35,
    docMin: 0.5,
    docMax: 4.0,
    coolant: 'Flood emulsion (5-8%)',
  },
  'aisi-1045': {
    grade: 'AISI 1045 / C45',
    isoGroup: 'P',
    hardnessHB: 179,
    hardnessHRC: null,
    thermalConductivityWmK: 49.8,
    specificHeatJKgK: 486,
    machinabilityMethod: 'ASM Metals Handbook (% relative to AISI B1112)',
    heatTreatmentConditions: 'Cold Drawn / Normalized 850 C (~179 HB)',
    suitableProcesses: ['CNC Turning', 'CNC Milling', 'Drilling', 'Thread Cutting', 'Surface Grinding'],
    sourceId: 'src-asm-handbook-vol1',
    kc11: 1800,
    kcMc: 0.24,
    kcConditions: 'ISO 513 Group P unalloyed medium carbon steel ~180 HB',
    vcMin: 140,
    vcMax: 260,
    feedMin: 0.15,
    feedMax: 0.40,
    docMin: 0.5,
    docMax: 5.0,
    coolant: 'Flood emulsion (5-8%)',
  },
  'al-6061-t6': {
    grade: 'AA 6061-T6',
    isoGroup: 'N',
    hardnessHB: 95,
    hardnessHRC: null,
    thermalConductivityWmK: 167,
    specificHeatJKgK: 896,
    machinabilityMethod: 'Aluminum Association machinability index',
    heatTreatmentConditions: 'T6 Solution Heat Treated 530 C + Artificially Aged 175 C',
    suitableProcesses: ['High-Speed CNC Milling', 'CNC Turning', 'Drilling', 'Tapping'],
    sourceId: 'src-mmpds-14',
    kc11: 700,
    kcMc: 0.23,
    kcConditions: 'ISO 513 Group N wrought Al-Mg-Si alloy (~95 HB), sharp positive rake',
    vcMin: 250,
    vcMax: 650,
    feedMin: 0.10,
    feedMax: 0.35,
    docMin: 0.5,
    docMax: 6.0,
    coolant: 'Flood emulsion or MQL mist (high chip evacuation)',
  },
  'ss-304': {
    grade: 'AISI 304 / EN 1.4301',
    isoGroup: 'M',
    hardnessHB: 170,
    hardnessHRC: null,
    thermalConductivityWmK: 16.2,
    specificHeatJKgK: 500,
    machinabilityMethod: 'ASM Metals Handbook (% relative to AISI B1112)',
    heatTreatmentConditions: 'Solution Annealed 1040 C + Water Quenched',
    suitableProcesses: ['CNC Turning', 'CNC Milling', 'Drilling (Rigid Setup)'],
    sourceId: 'src-astm-stainless-cda',
    kc11: 2100,
    kcMc: 0.24,
    kcConditions: 'ISO 513 Group M austenitic stainless steel ~170 HB, sharp positive PVD carbide',
    vcMin: 80,
    vcMax: 165,
    feedMin: 0.10,
    feedMax: 0.28,
    docMin: 0.5,
    docMax: 3.0,
    coolant: 'High-pressure flood emulsion (8-10% EP additive)',
  },
  'ti-grade-5': {
    grade: 'Ti-6Al-4V Grade 5',
    isoGroup: 'S',
    hardnessHB: 334,
    hardnessHRC: 36,
    thermalConductivityWmK: 6.7,
    specificHeatJKgK: 526,
    machinabilityMethod: 'MMPDS / ASM Titanium Machinability Index',
    heatTreatmentConditions: 'Mill Annealed 730 C',
    suitableProcesses: ['Low-Speed Rigid CNC Turning', 'CNC Milling', 'Precision Grinding'],
    sourceId: 'src-mmpds-14',
    kc11: 1450,
    kcMc: 0.22,
    kcConditions: 'ISO 513 Group S alpha-beta titanium ~334 HB, strict thermal limit',
    vcMin: 35,
    vcMax: 70,
    feedMin: 0.08,
    feedMax: 0.20,
    docMin: 0.3,
    docMax: 2.5,
    coolant: 'High-pressure flood emulsion (>= 40 bar recommended)',
  },
  'aisi-4340': {
    grade: 'AISI 4340 / EN 24',
    isoGroup: 'P',
    hardnessHB: 321,
    hardnessHRC: 34,
    thermalConductivityWmK: 44.5,
    specificHeatJKgK: 475,
    machinabilityMethod: 'ASM Metals Handbook (% relative to AISI B1112)',
    heatTreatmentConditions: 'Oil Quenched 845 C + Tempered 540 C (~34 HRC)',
    suitableProcesses: ['CNC Turning', 'CNC Milling', 'Drilling', 'Precision Grinding'],
    sourceId: 'src-asm-handbook-vol1',
    kc11: 2300,
    kcMc: 0.25,
    kcConditions: 'ISO 513 Group P high-strength Ni-Cr-Mo alloy steel ~320 HB',
    vcMin: 95,
    vcMax: 185,
    feedMin: 0.10,
    feedMax: 0.30,
    docMin: 0.5,
    docMax: 3.5,
    coolant: 'Flood emulsion (6-8%)',
  },
  'inconel-718': {
    grade: 'Alloy 718 / UNS N07718',
    isoGroup: 'S',
    hardnessHB: 363,
    hardnessHRC: 39,
    thermalConductivityWmK: 11.4,
    specificHeatJKgK: 435,
    machinabilityMethod: 'Special Metals / ASM HRSA Rating (% vs AISI B1112)',
    heatTreatmentConditions: 'AMS 5662 Solution Treated + Double Aged',
    suitableProcesses: ['Slow-Speed Rigid CNC Turning', 'Ceramic / Carbide Indexing Milling'],
    sourceId: 'src-astm-stainless-cda',
    kc11: 2950,
    kcMc: 0.28,
    kcConditions: 'ISO 513 Group S precipitation-hardened Ni-based superalloy ~38 HRC',
    vcMin: 22,
    vcMax: 48,
    feedMin: 0.06,
    feedMax: 0.18,
    docMin: 0.25,
    docMax: 2.0,
    coolant: 'High-pressure flood emulsion (70 bar preferred)',
  },
  'bronze-c932': {
    grade: 'SAE 660 / C93200',
    isoGroup: 'N',
    hardnessHB: 65,
    hardnessHRC: null,
    thermalConductivityWmK: 59,
    specificHeatJKgK: 377,
    machinabilityMethod: 'CDA Copper Alloy Machinability Rating (% vs C36000 / B1112)',
    heatTreatmentConditions: 'Continuous Cast As-Cast',
    suitableProcesses: ['CNC Turning', 'Boring', 'Drilling', 'Reaming', 'Grooving'],
    sourceId: 'src-astm-stainless-cda',
    kc11: 950,
    kcMc: 0.20,
    kcConditions: 'ISO 513 Group N high-leaded tin bronze, sharp uncoated or TiN carbide',
    vcMin: 180,
    vcMax: 380,
    feedMin: 0.12,
    feedMax: 0.32,
    docMin: 0.3,
    docMax: 4.0,
    coolant: 'Dry or neat oil / light synthetic coolant',
  },
  'ss-316': {
    grade: 'AISI 316 / EN 1.4401',
    isoGroup: 'M',
    hardnessHB: 160,
    hardnessHRC: null,
    thermalConductivityWmK: 16.3,
    specificHeatJKgK: 500,
    machinabilityMethod: 'ASM Metals Handbook (% relative to AISI B1112)',
    heatTreatmentConditions: 'Solution Annealed 1050 C + Water Quenched',
    suitableProcesses: ['CNC Turning', 'CNC Milling', 'Drilling'],
    sourceId: 'src-astm-stainless-cda',
    kc11: 2150,
    kcMc: 0.24,
    kcConditions: 'ISO 513 Group M Mo-alloyed austenitic stainless steel ~160 HB',
    vcMin: 75,
    vcMax: 155,
    feedMin: 0.10,
    feedMax: 0.26,
    docMin: 0.5,
    docMax: 3.0,
    coolant: 'High-pressure flood emulsion (8-10%)',
  },
  'al-7075-t6': {
    grade: 'AA 7075-T651',
    isoGroup: 'N',
    hardnessHB: 150,
    hardnessHRC: null,
    thermalConductivityWmK: 130,
    specificHeatJKgK: 960,
    machinabilityMethod: 'Aluminum Association machinability index',
    heatTreatmentConditions: 'T651 Solution Treated, Stretched, Aged 120 C',
    suitableProcesses: ['High-Speed CNC Milling', 'CNC Turning', 'Drilling', 'Precision Boring'],
    sourceId: 'src-mmpds-14',
    kc11: 820,
    kcMc: 0.23,
    kcConditions: 'ISO 513 Group N high-strength Al-Zn-Mg-Cu alloy ~150 HB',
    vcMin: 220,
    vcMax: 550,
    feedMin: 0.10,
    feedMax: 0.32,
    docMin: 0.5,
    docMax: 5.5,
    coolant: 'Flood emulsion or MQL mist',
  },
  'astm-a48-class30': {
    grade: 'ASTM A48 Class 30',
    isoGroup: 'K',
    hardnessHB: 190,
    hardnessHRC: null,
    thermalConductivityWmK: 46,
    specificHeatJKgK: 490,
    machinabilityMethod: 'ASM Metals Handbook (% relative to AISI B1112)',
    heatTreatmentConditions: 'As-Cast Pearlitic Gray Iron',
    suitableProcesses: ['CNC Turning', 'Face Milling', 'Boring', 'Drilling'],
    sourceId: 'src-asm-handbook-vol1',
    kc11: 1250,
    kcMc: 0.26,
    kcConditions: 'ISO 513 Group K flake-graphite gray cast iron ~190 HB',
    vcMin: 150,
    vcMax: 290,
    feedMin: 0.15,
    feedMax: 0.42,
    docMin: 0.5,
    docMax: 5.0,
    coolant: 'Dry air blast preferred or flood emulsion to control dust',
  },
  'pom-c-acetal': {
    grade: 'POM-C Extruded',
    isoGroup: 'N',
    hardnessHB: null,
    hardnessHRC: null,
    thermalConductivityWmK: 0.31,
    specificHeatJKgK: 1470,
    machinabilityMethod: null,
    heatTreatmentConditions: 'Stress-Relieved Extruded Stock',
    suitableProcesses: ['CNC Turning', '3-Axis CNC Milling', 'Drilling'],
    sourceId: 'src-plastics-datasheet',
    kc11: null,
    kcMc: null,
    kcConditions: 'Kienzle kc1.1 not standardized in ISO 513 metals tables; use sharp polished high-rake tools to prevent melting >90 C',
    vcMin: 180,
    vcMax: 450,
    feedMin: 0.08,
    feedMax: 0.25,
    docMin: 0.25,
    docMax: 3.5,
    coolant: 'Compressed air or water-soluble coolant mist',
  },
};

export interface SeedMachineSpec {
  id: string;
  manufacturer: string;
  model: string;
  machineCategory: '2_AXIS_LATHE' | 'TURNING_CENTER' | '3_AXIS_VMC' | '3_AXIS_HMC' | '4_AXIS_MC' | '5_AXIS_MC';
  controlledAxes: number;
  description: string;
  controlSystem: string;
  maxWorkpieceLengthMm: number | null;
  maxWorkpieceWidthMm: number | null;
  maxWorkpieceHeightMm: number | null;
  xTravelMm: number | null;
  yTravelMm: number | null;
  zTravelMm: number | null;
  maxTurningDiameterMm: number | null;
  maxTurningLengthMm: number | null;
  tableLengthMm: number | null;
  tableWidthMm: number | null;
  maxWorkpieceWeightKg: number | null;
  spindleSpeedMinRpm: number;
  spindleSpeedMaxRpm: number;
  maxSpindlePowerKw: number;
  continuousSpindlePowerKw: number | null;
  maxSpindleTorqueNm: number;
  toolChangerCapacity: number;
  maxFeedRateMmMin: number;
  rapidTraverseXMmMin: number | null;
  rapidTraverseYMmMin: number | null;
  rapidTraverseZMmMin: number | null;
  workholdingCompatibility: string[];
  coolantSystems: string[];
  sourceId: string;
  axes: { axisName: string; axisType: 'linear' | 'rotary'; minLimit: number; maxLimit: number; unit: string; maxFeedRate: number | null; rapidRate: number | null }[];
  spindleCurve: { rpm: number; powerKw: number; torqueNm: number; dutyRating: 'continuous' | 'intermittent_s6' | 'peak'; gearRange: string; notes: string }[];
}

export const SEED_MACHINES: SeedMachineSpec[] = [
  {
    id: 'mach-haas-st20',
    manufacturer: 'Haas Automation',
    model: 'ST-20 CNC Lathe (Reference Class)',
    machineCategory: '2_AXIS_LATHE',
    controlledAxes: 2,
    description: '2-axis CNC turning lathe with 203 mm (8 in) hydraulic chuck, BOT/VDI turret, and vector spindle drive for steel/alloy shafts.',
    controlSystem: 'Haas Next Generation Control (ISO G-Code)',
    maxWorkpieceLengthMm: 572,
    maxWorkpieceWidthMm: 298,
    maxWorkpieceHeightMm: 298,
    xTravelMm: 200,
    yTravelMm: null,
    zTravelMm: 572,
    maxTurningDiameterMm: 298,
    maxTurningLengthMm: 572,
    tableLengthMm: null,
    tableWidthMm: null,
    maxWorkpieceWeightKg: 270,
    spindleSpeedMinRpm: 50,
    spindleSpeedMaxRpm: 4000,
    maxSpindlePowerKw: 14.9,
    continuousSpindlePowerKw: 11.2,
    maxSpindleTorqueNm: 203,
    toolChangerCapacity: 12,
    maxFeedRateMmMin: 12000,
    rapidTraverseXMmMin: 24000,
    rapidTraverseYMmMin: null,
    rapidTraverseZMmMin: 24000,
    workholdingCompatibility: ['203 mm 3-Jaw Hydraulic Chuck', 'ER/5C Collet Nose', 'Tailstock Live Center'],
    coolantSystems: ['Standard Flood Coolant (15 bar opt)', '208 L Coolant Tank'],
    sourceId: 'src-cnc-machine-catalog',
    axes: [
      { axisName: 'X', axisType: 'linear', minLimit: 0, maxLimit: 200, unit: 'mm', maxFeedRate: 12000, rapidRate: 24000 },
      { axisName: 'Z', axisType: 'linear', minLimit: 0, maxLimit: 572, unit: 'mm', maxFeedRate: 12000, rapidRate: 24000 },
    ],
    spindleCurve: [
      { rpm: 50, powerKw: 1.06, torqueNm: 203, dutyRating: 'peak', gearRange: 'Direct Vector', notes: 'Constant torque limit 203 Nm at low RPM' },
      { rpm: 500, powerKw: 10.6, torqueNm: 203, dutyRating: 'peak', gearRange: 'Direct Vector', notes: 'Base knee torque point before constant-power region' },
      { rpm: 700, powerKw: 14.9, torqueNm: 203, dutyRating: 'intermittent_s6', gearRange: 'Direct Vector', notes: 'Peak 14.9 kW reached around base speed ~700 RPM' },
      { rpm: 1500, powerKw: 14.9, torqueNm: 94.9, dutyRating: 'continuous', gearRange: 'Direct Vector', notes: 'Constant-power band; torque tapers inverse to RPM' },
      { rpm: 3000, powerKw: 14.9, torqueNm: 47.4, dutyRating: 'continuous', gearRange: 'Direct Vector', notes: 'High-speed aluminum/finishing envelope' },
      { rpm: 4000, powerKw: 11.2, torqueNm: 26.7, dutyRating: 'continuous', gearRange: 'Direct Vector', notes: 'Continuous high-RPM derating' },
    ],
  },
  {
    id: 'mach-dmg-clx350',
    manufacturer: 'DMG MORI',
    model: 'CLX 350 Universal Turning Center',
    machineCategory: 'TURNING_CENTER',
    controlledAxes: 3,
    description: 'Universal CNC turning center with X, Z, and C-axis spindle indexing plus VDI-30 driven tool stations.',
    controlSystem: 'Siemens SINUMERIK / FANUC Option',
    maxWorkpieceLengthMm: 530,
    maxWorkpieceWidthMm: 320,
    maxWorkpieceHeightMm: 320,
    xTravelMm: 242,
    yTravelMm: null,
    zTravelMm: 530,
    maxTurningDiameterMm: 320,
    maxTurningLengthMm: 530,
    tableLengthMm: null,
    tableWidthMm: null,
    maxWorkpieceWeightKg: 250,
    spindleSpeedMinRpm: 30,
    spindleSpeedMaxRpm: 5000,
    maxSpindlePowerKw: 16.5,
    continuousSpindlePowerKw: 11.0,
    maxSpindleTorqueNm: 168,
    toolChangerCapacity: 12,
    maxFeedRateMmMin: 15000,
    rapidTraverseXMmMin: 30000,
    rapidTraverseYMmMin: null,
    rapidTraverseZMmMin: 36000,
    workholdingCompatibility: ['210 mm 3-Jaw Chuck', 'Collet Chuck', 'Programmable Tailstock'],
    coolantSystems: ['Flood Coolant 6-20 bar', 'Chip Conveyor'],
    sourceId: 'src-cnc-machine-catalog',
    axes: [
      { axisName: 'X', axisType: 'linear', minLimit: 0, maxLimit: 242, unit: 'mm', maxFeedRate: 15000, rapidRate: 30000 },
      { axisName: 'Z', axisType: 'linear', minLimit: 0, maxLimit: 530, unit: 'mm', maxFeedRate: 15000, rapidRate: 36000 },
      { axisName: 'C', axisType: 'rotary', minLimit: 0, maxLimit: 360, unit: 'deg', maxFeedRate: 3600, rapidRate: 7200 },
    ],
    spindleCurve: [
      { rpm: 100, powerKw: 1.76, torqueNm: 168, dutyRating: 'intermittent_s6', gearRange: 'Belt Drive', notes: 'Constant torque envelope up to ~900 RPM' },
      { rpm: 940, powerKw: 16.5, torqueNm: 168, dutyRating: 'intermittent_s6', gearRange: 'Belt Drive', notes: 'S6 rated knee point' },
      { rpm: 2500, powerKw: 16.5, torqueNm: 63.0, dutyRating: 'continuous', gearRange: 'Belt Drive', notes: 'Optimal steel finishing band' },
      { rpm: 5000, powerKw: 11.0, torqueNm: 21.0, dutyRating: 'continuous', gearRange: 'Belt Drive', notes: 'Continuous upper speed rating' },
    ],
  },
  {
    id: 'mach-haas-vf2',
    manufacturer: 'Haas Automation',
    model: 'VF-2 3-Axis Vertical Machining Center',
    machineCategory: '3_AXIS_VMC',
    controlledAxes: 3,
    description: '3-axis vertical machining center with 40-taper 8,100 RPM inline direct-drive spindle and 20-pocket carousel ATC.',
    controlSystem: 'Haas Next Generation Control',
    maxWorkpieceLengthMm: 914,
    maxWorkpieceWidthMm: 356,
    maxWorkpieceHeightMm: 508,
    xTravelMm: 762,
    yTravelMm: 406,
    zTravelMm: 508,
    maxTurningDiameterMm: null,
    maxTurningLengthMm: null,
    tableLengthMm: 914,
    tableWidthMm: 356,
    maxWorkpieceWeightKg: 1361,
    spindleSpeedMinRpm: 50,
    spindleSpeedMaxRpm: 8100,
    maxSpindlePowerKw: 22.4,
    continuousSpindlePowerKw: 14.9,
    maxSpindleTorqueNm: 122,
    toolChangerCapacity: 20,
    maxFeedRateMmMin: 16500,
    rapidTraverseXMmMin: 25400,
    rapidTraverseYMmMin: 25400,
    rapidTraverseZMmMin: 25400,
    workholdingCompatibility: ['T-Slot Table (16mm)', '6-inch Kurt Precision Vises', 'Zero-Point Plates'],
    coolantSystems: ['Flood Coolant', 'Through-Spindle Air Blast'],
    sourceId: 'src-cnc-machine-catalog',
    axes: [
      { axisName: 'X', axisType: 'linear', minLimit: 0, maxLimit: 762, unit: 'mm', maxFeedRate: 16500, rapidRate: 25400 },
      { axisName: 'Y', axisType: 'linear', minLimit: 0, maxLimit: 406, unit: 'mm', maxFeedRate: 16500, rapidRate: 25400 },
      { axisName: 'Z', axisType: 'linear', minLimit: 0, maxLimit: 508, unit: 'mm', maxFeedRate: 16500, rapidRate: 25400 },
    ],
    spindleCurve: [
      { rpm: 250, powerKw: 3.19, torqueNm: 122, dutyRating: 'peak', gearRange: 'Inline Direct 40T', notes: 'Low-RPM constant torque cap; power severely restricted below 1,500 RPM' },
      { rpm: 1000, powerKw: 12.78, torqueNm: 122, dutyRating: 'peak', gearRange: 'Inline Direct 40T', notes: 'Peak torque limit holds up to ~1,750 RPM' },
      { rpm: 1750, powerKw: 22.4, torqueNm: 122, dutyRating: 'intermittent_s6', gearRange: 'Inline Direct 40T', notes: 'Peak 22.4 kW knee speed' },
      { rpm: 4000, powerKw: 22.4, torqueNm: 53.5, dutyRating: 'continuous', gearRange: 'Inline Direct 40T', notes: 'Constant-power band' },
      { rpm: 8100, powerKw: 14.9, torqueNm: 17.6, dutyRating: 'continuous', gearRange: 'Inline Direct 40T', notes: 'Max RPM continuous rating (17.6 Nm limit for high-speed end mills)' },
    ],
  },
  {
    id: 'mach-mazak-hmc',
    manufacturer: 'Yamazaki Mazak',
    model: 'HCN-4000 Horizontal Machining Center',
    machineCategory: '3_AXIS_HMC',
    controlledAxes: 3,
    description: '3-axis horizontal machining center with 400x400 mm twin-pallet system, BT40 high-rigidity spindle, and through-spindle coolant.',
    controlSystem: 'MAZATROL SmoothG',
    maxWorkpieceLengthMm: 630,
    maxWorkpieceWidthMm: 630,
    maxWorkpieceHeightMm: 900,
    xTravelMm: 560,
    yTravelMm: 640,
    zTravelMm: 640,
    maxTurningDiameterMm: null,
    maxTurningLengthMm: null,
    tableLengthMm: 400,
    tableWidthMm: 400,
    maxWorkpieceWeightKg: 400,
    spindleSpeedMinRpm: 35,
    spindleSpeedMaxRpm: 12000,
    maxSpindlePowerKw: 26.0,
    continuousSpindlePowerKw: 18.5,
    maxSpindleTorqueNm: 145,
    toolChangerCapacity: 43,
    maxFeedRateMmMin: 60000,
    rapidTraverseXMmMin: 60000,
    rapidTraverseYMmMin: 60000,
    rapidTraverseZMmMin: 60000,
    workholdingCompatibility: ['400x400mm Tombstones', 'Hydraulic Pallet Clamp'],
    coolantSystems: ['Flood Coolant', 'Through-Spindle Coolant 70 bar'],
    sourceId: 'src-cnc-machine-catalog',
    axes: [
      { axisName: 'X', axisType: 'linear', minLimit: 0, maxLimit: 560, unit: 'mm', maxFeedRate: 60000, rapidRate: 60000 },
      { axisName: 'Y', axisType: 'linear', minLimit: 0, maxLimit: 640, unit: 'mm', maxFeedRate: 60000, rapidRate: 60000 },
      { axisName: 'Z', axisType: 'linear', minLimit: 0, maxLimit: 640, unit: 'mm', maxFeedRate: 60000, rapidRate: 60000 },
    ],
    spindleCurve: [
      { rpm: 500, powerKw: 7.59, torqueNm: 145, dutyRating: 'peak', gearRange: 'Dual Winding BT40', notes: 'Low winding torque region' },
      { rpm: 1700, powerKw: 26.0, torqueNm: 145, dutyRating: 'intermittent_s6', gearRange: 'Dual Winding BT40', notes: 'Max power knee point' },
      { rpm: 6000, powerKw: 26.0, torqueNm: 41.4, dutyRating: 'continuous', gearRange: 'Dual Winding BT40', notes: 'Mid-high speed milling envelope' },
      { rpm: 12000, powerKw: 18.5, torqueNm: 14.7, dutyRating: 'continuous', gearRange: 'Dual Winding BT40', notes: 'High-speed aluminum continuous power rating' },
    ],
  },
];

export const SEED_TOOL_HOLDERS = [
  {
    id: 'holder-iso40-er32',
    manufacturer: 'ISO 7388-1',
    model: 'SK40-ER32x70 Collet Chuck',
    holderType: 'ER32_COLLET',
    spindleInterface: 'BT40 / CT40 / ISO40',
    clampingDiameterMinMm: 2,
    clampingDiameterMaxMm: 20,
    gaugeLengthMm: 70,
    maxRpm: 15000,
    coolantThrough: 1,
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'holder-iso40-fmb22',
    manufacturer: 'DIN 6357',
    model: 'CT40-FMB22x45 Shell Face Mill Arbor',
    holderType: 'FACE_MILL_ARBOR',
    spindleInterface: 'BT40 / CT40 / ISO40',
    clampingDiameterMinMm: 22,
    clampingDiameterMaxMm: 22,
    gaugeLengthMm: 45,
    maxRpm: 12000,
    coolantThrough: 1,
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'holder-dclnr-2525',
    manufacturer: 'ISO 5608',
    model: 'DCLNR 2525 M12 External Turning Holder',
    holderType: 'EXTERNAL_TURN_SHANK',
    spindleInterface: '25x25 mm Turret Pocket / BMT',
    clampingDiameterMinMm: null,
    clampingDiameterMaxMm: null,
    gaugeLengthMm: 150,
    maxRpm: null,
    coolantThrough: 1,
    sourceId: 'src-tooling-catalog-ref',
  },
];

export interface SeedToolSpec {
  id: string;
  manufacturer: string;
  model: string;
  toolType:
    | 'external_turning_insert'
    | 'internal_turning_tool'
    | 'grooving_tool'
    | 'threading_tool'
    | 'parting_tool'
    | 'boring_bar'
    | 'flat_end_mill'
    | 'ball_nose_end_mill'
    | 'bull_nose_end_mill'
    | 'face_mill'
    | 'roughing_cutter'
    | 'finishing_cutter'
    | 'twist_drill'
    | 'carbide_drill'
    | 'reamer'
    | 'tap'
    | 'boring_tool'
    | 'countersink';
  toolFamily: 'turning' | 'milling' | 'drilling_holemaking';
  isIndexableInsert: boolean;
  holderId: string | null;
  insertIsoDesignation: string | null;
  cuttingMaterial: string;
  substrate: string;
  coating: string;
  diameterMm: number;
  fluteCount: number | null;
  cuttingLengthMm: number | null;
  overallLengthMm: number | null;
  shankDiameterMm: number | null;
  noseRadiusMm: number | null;
  maxRpm: number | null;
  recommendedApplication: string;
  compatibleIsoGroups: ('P' | 'M' | 'K' | 'N' | 'S' | 'H')[];
  recCuttingSpeedMinMMin: number | null;
  recCuttingSpeedMaxMMin: number | null;
  recFeedMin: number | null;
  recFeedMax: number | null;
  feedUnit: 'mm/rev' | 'mm/tooth';
  expectedToolLifeMin: number | null;
  toolLifeConditions: string | null;
  sourceId: string;
}

export const SEED_CUTTING_TOOLS: SeedToolSpec[] = [
  {
    id: 'tool-cnmg-120408-pm',
    manufacturer: 'ISO Reference Carbide',
    model: 'CNMG 120408-PM Carbide Turning Insert',
    toolType: 'external_turning_insert',
    toolFamily: 'turning',
    isIndexableInsert: true,
    holderId: 'holder-dclnr-2525',
    insertIsoDesignation: 'CNMG 120408-PM',
    cuttingMaterial: 'Cemented Carbide',
    substrate: 'WC-Co Gradient Sintered Carbide',
    coating: 'TiCN + Al2O3 + TiN CVD',
    diameterMm: 12.7,
    fluteCount: 1,
    cuttingLengthMm: 12.9,
    overallLengthMm: null,
    shankDiameterMm: 25,
    noseRadiusMm: 0.8,
    maxRpm: null,
    recommendedApplication: 'Medium roughing to semi-finishing OD turning of carbon, alloy, and stainless steels',
    compatibleIsoGroups: ['P', 'M', 'K'],
    recCuttingSpeedMinMMin: 110,
    recCuttingSpeedMaxMMin: 260,
    recFeedMin: 0.15,
    recFeedMax: 0.40,
    feedUnit: 'mm/rev',
    expectedToolLifeMin: 15,
    toolLifeConditions: 'Taylor T=15 min reference at Vc nominal in AISI 4140 with flood coolant',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-dcmt-11t304-alu',
    manufacturer: 'ISO Reference Carbide',
    model: 'DCGT 11T304-AL Polished Carbide Insert',
    toolType: 'external_turning_insert',
    toolFamily: 'turning',
    isIndexableInsert: true,
    holderId: 'holder-dclnr-2525',
    insertIsoDesignation: 'DCGT 11T304-AL',
    cuttingMaterial: 'Uncoated Polished Carbide',
    substrate: 'Fine-Grain WC-Co',
    coating: 'Uncoated Ground Positive Geometry',
    diameterMm: 9.525,
    fluteCount: 1,
    cuttingLengthMm: 11.6,
    overallLengthMm: null,
    shankDiameterMm: 25,
    noseRadiusMm: 0.4,
    maxRpm: null,
    recommendedApplication: 'High-shear non-ferrous and engineering plastic turning preventing built-up edge',
    compatibleIsoGroups: ['N'],
    recCuttingSpeedMinMMin: 200,
    recCuttingSpeedMaxMMin: 600,
    recFeedMin: 0.08,
    recFeedMax: 0.30,
    feedUnit: 'mm/rev',
    expectedToolLifeMin: 45,
    toolLifeConditions: 'Al 6061-T6 / Bronze turning with flood emulsion or mist',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-boring-s20q-sclcr09',
    manufacturer: 'ISO Reference Tooling',
    model: 'S20Q-SCLCR 09 Steel Boring Bar (Min Bore 25mm)',
    toolType: 'boring_bar',
    toolFamily: 'turning',
    isIndexableInsert: true,
    holderId: null,
    insertIsoDesignation: 'CCMT 09T304',
    cuttingMaterial: 'Cemented Carbide Insert / Steel Shank',
    substrate: 'WC-Co',
    coating: 'TiAlN PVD',
    diameterMm: 20,
    fluteCount: 1,
    cuttingLengthMm: 80,
    overallLengthMm: 180,
    shankDiameterMm: 20,
    noseRadiusMm: 0.4,
    maxRpm: null,
    recommendedApplication: 'Internal bore sizing and bearing housing seat turning up to 3xD overhang',
    compatibleIsoGroups: ['P', 'M', 'K', 'N'],
    recCuttingSpeedMinMMin: 80,
    recCuttingSpeedMaxMMin: 200,
    recFeedMin: 0.08,
    recFeedMax: 0.22,
    feedUnit: 'mm/rev',
    expectedToolLifeMin: 20,
    toolLifeConditions: 'At <= 3xD overhang with flood coolant',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-grooving-mgmn300',
    manufacturer: 'ISO Reference Carbide',
    model: 'MGMN 300-M 3.0mm Grooving & Parting Insert',
    toolType: 'grooving_tool',
    toolFamily: 'turning',
    isIndexableInsert: true,
    holderId: null,
    insertIsoDesignation: 'MGMN 300-M',
    cuttingMaterial: 'Cemented Carbide',
    substrate: 'Tough Submicron Carbide',
    coating: 'TiAlN PVD',
    diameterMm: 3.0,
    fluteCount: 1,
    cuttingLengthMm: 18,
    overallLengthMm: null,
    shankDiameterMm: 20,
    noseRadiusMm: 0.2,
    maxRpm: null,
    recommendedApplication: 'Retaining ring grooves, shoulder relief undercuts, and bar cutoff',
    compatibleIsoGroups: ['P', 'M', 'K', 'N'],
    recCuttingSpeedMinMMin: 70,
    recCuttingSpeedMaxMMin: 160,
    recFeedMin: 0.05,
    recFeedMax: 0.14,
    feedUnit: 'mm/rev',
    expectedToolLifeMin: null,
    toolLifeConditions: 'Depends strongly on groove depth/width ratio and chip evacuation',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-em-flat-12-4fl',
    manufacturer: 'Solid Carbide Reference',
    model: 'EM-4FL-12x26-TiAlN 12mm Flat End Mill',
    toolType: 'flat_end_mill',
    toolFamily: 'milling',
    isIndexableInsert: false,
    holderId: 'holder-iso40-er32',
    insertIsoDesignation: null,
    cuttingMaterial: 'Solid Submicron Carbide',
    substrate: 'WC-10%Co Ultra-Fine',
    coating: 'AlTiN / TiAlN PVD',
    diameterMm: 12,
    fluteCount: 4,
    cuttingLengthMm: 26,
    overallLengthMm: 83,
    shankDiameterMm: 12,
    noseRadiusMm: 0,
    maxRpm: 18000,
    recommendedApplication: 'Shoulder milling, shaft keyways, pockets, and profile finishing across steels and cast irons',
    compatibleIsoGroups: ['P', 'M', 'K', 'S'],
    recCuttingSpeedMinMMin: 70,
    recCuttingSpeedMaxMMin: 180,
    recFeedMin: 0.04,
    recFeedMax: 0.10,
    feedUnit: 'mm/tooth',
    expectedToolLifeMin: 45,
    toolLifeConditions: 'Peripheral climb milling ae <= 0.35*D with flood coolant',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-facemill-63-5fl',
    manufacturer: 'ISO Reference Indexable',
    model: 'FM-63-5Z-45Deg 63mm Indexable Face Mill',
    toolType: 'face_mill',
    toolFamily: 'milling',
    isIndexableInsert: true,
    holderId: 'holder-iso40-fmb22',
    insertIsoDesignation: 'SEKT 1204AFTN',
    cuttingMaterial: 'Indexable Carbide',
    substrate: 'WC-Co',
    coating: 'Al2O3/TiCN CVD',
    diameterMm: 63,
    fluteCount: 5,
    cuttingLengthMm: 6,
    overallLengthMm: 45,
    shankDiameterMm: 22,
    noseRadiusMm: 0.8,
    maxRpm: 9500,
    recommendedApplication: 'High-MRR planar face milling of steel plates, housings, and cast iron datum surfaces',
    compatibleIsoGroups: ['P', 'M', 'K', 'N'],
    recCuttingSpeedMinMMin: 120,
    recCuttingSpeedMaxMMin: 350,
    recFeedMin: 0.10,
    recFeedMax: 0.25,
    feedUnit: 'mm/tooth',
    expectedToolLifeMin: 30,
    toolLifeConditions: 'ae ~ 0.65*D, ap <= 3.0 mm',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-ballnose-10-2fl',
    manufacturer: 'Solid Carbide Reference',
    model: 'BN-2FL-10x20-TiAlN 10mm Ball Nose End Mill',
    toolType: 'ball_nose_end_mill',
    toolFamily: 'milling',
    isIndexableInsert: false,
    holderId: 'holder-iso40-er32',
    insertIsoDesignation: null,
    cuttingMaterial: 'Solid Submicron Carbide',
    substrate: 'WC-Co',
    coating: 'TiAlN PVD',
    diameterMm: 10,
    fluteCount: 2,
    cuttingLengthMm: 20,
    overallLengthMm: 72,
    shankDiameterMm: 10,
    noseRadiusMm: 5.0,
    maxRpm: 24000,
    recommendedApplication: '3D contoured surfaces, fillet transitions, and finishing passes',
    compatibleIsoGroups: ['P', 'M', 'K', 'N', 'S'],
    recCuttingSpeedMinMMin: 90,
    recCuttingSpeedMaxMMin: 280,
    recFeedMin: 0.04,
    recFeedMax: 0.12,
    feedUnit: 'mm/tooth',
    expectedToolLifeMin: 60,
    toolLifeConditions: 'Finishing pass ae <= 0.1*D',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-drill-carbide-85',
    manufacturer: 'Solid Carbide Reference',
    model: 'CD-5D-8.5mm Through-Coolant Carbide Drill',
    toolType: 'carbide_drill',
    toolFamily: 'drilling_holemaking',
    isIndexableInsert: false,
    holderId: 'holder-iso40-er32',
    insertIsoDesignation: null,
    cuttingMaterial: 'Solid Carbide',
    substrate: 'Micro-Grain WC-Co',
    coating: 'AlTiN + Polished Flutes',
    diameterMm: 8.5,
    fluteCount: 2,
    cuttingLengthMm: 47,
    overallLengthMm: 89,
    shankDiameterMm: 10,
    noseRadiusMm: null,
    maxRpm: 16000,
    recommendedApplication: 'High-accuracy hole drilling (M10 tap core) up to 5xD without peck cycle',
    compatibleIsoGroups: ['P', 'M', 'K', 'N'],
    recCuttingSpeedMinMMin: 65,
    recCuttingSpeedMaxMMin: 160,
    recFeedMin: 0.12,
    recFeedMax: 0.28,
    feedUnit: 'mm/rev',
    expectedToolLifeMin: 35,
    toolLifeConditions: 'Internal coolant >= 15 bar or flood emulsion',
    sourceId: 'src-tooling-catalog-ref',
  },
  {
    id: 'tool-tap-m10-hsse',
    manufacturer: 'DIN 371 Reference',
    model: 'M10x1.5 HSS-E TiCN Spiral Point Tap',
    toolType: 'tap',
    toolFamily: 'drilling_holemaking',
    isIndexableInsert: false,
    holderId: 'holder-iso40-er32',
    insertIsoDesignation: null,
    cuttingMaterial: 'HSS-E Cobalt High-Speed Steel',
    substrate: 'M35 Cobalt HSS',
    coating: 'TiCN PVD',
    diameterMm: 10.0,
    fluteCount: 3,
    cuttingLengthMm: 22,
    overallLengthMm: 100,
    shankDiameterMm: 10,
    noseRadiusMm: null,
    maxRpm: 2500,
    recommendedApplication: 'Through-hole rigid synchronized tapping M10x1.5 ISO metric thread',
    compatibleIsoGroups: ['P', 'M', 'K', 'N'],
    recCuttingSpeedMinMMin: 8,
    recCuttingSpeedMaxMMin: 28,
    recFeedMin: 1.5,
    recFeedMax: 1.5,
    feedUnit: 'mm/rev',
    expectedToolLifeMin: null,
    toolLifeConditions: 'Exact feed locked to 1.50 mm/rev thread pitch under rigid tapping',
    sourceId: 'src-tooling-catalog-ref',
  },
];

export const SEED_OPERATIONS = [
  { id: 'op-od-turning', code: 'OD_TURNING', name: 'External OD Turning', operationFamily: 'turning', description: 'Continuous external cylindrical/taper turning along X/Z lathe axes', feedUnit: 'mm/rev', defaultAxesRequired: 2 },
  { id: 'op-id-boring', code: 'ID_BORING', name: 'Internal Boring', operationFamily: 'turning', description: 'Internal cylindrical bore enlargement and finish sizing', feedUnit: 'mm/rev', defaultAxesRequired: 2 },
  { id: 'op-grooving-parting', code: 'GROOVING_PARTING', name: 'Grooving & Cutoff', operationFamily: 'turning', description: 'Plunge radial grooving, shoulder relief, and bar parting', feedUnit: 'mm/rev', defaultAxesRequired: 2 },
  { id: 'op-thread-turning', code: 'THREAD_TURNING', name: 'Single-Point Threading', operationFamily: 'turning', description: 'Synchronized multi-pass external or internal thread cutting', feedUnit: 'mm/rev', defaultAxesRequired: 2 },
  { id: 'op-face-milling', code: 'FACE_MILLING', name: 'Face Milling', operationFamily: 'milling', description: 'Planar surface facing with multi-tooth indexable cutter', feedUnit: 'mm/tooth', defaultAxesRequired: 3 },
  { id: 'op-peripheral-milling', code: 'PERIPHERAL_MILLING', name: 'Peripheral / Shoulder Milling', operationFamily: 'milling', description: 'Slotting, profiling, and keyway milling along X/Y/Z', feedUnit: 'mm/tooth', defaultAxesRequired: 3 },
  { id: 'op-3d-finishing', code: '3D_SURFACE_FINISHING', name: '3D Contour Finishing', operationFamily: 'milling', description: 'Ball/bull-nose multi-pass 3-axis contour surfacing', feedUnit: 'mm/tooth', defaultAxesRequired: 3 },
  { id: 'op-drilling', code: 'DRILLING', name: 'Twist / Carbide Drilling', operationFamily: 'holemaking', description: 'Axial hole drilling cycle', feedUnit: 'mm/rev', defaultAxesRequired: 2 },
  { id: 'op-tapping-reaming', code: 'TAPPING_REAMING', name: 'Rigid Tapping / Reaming', operationFamily: 'holemaking', description: 'Precision finishing of drilled holes and threads', feedUnit: 'mm/rev', defaultAxesRequired: 3 },
];

export interface SeedCuttingParameterSpec {
  id: string;
  materialId: string;
  toolId: string;
  operationId: string;
  machiningCondition: 'roughing' | 'semi_finishing' | 'finishing';
  cuttingSpeedMMin: number;
  cuttingSpeedMinMMin: number;
  cuttingSpeedMaxMMin: number;
  feedPerRevMm: number | null;
  feedPerToothMm: number | null;
  depthOfCutMm: number;
  widthOfCutMm: number | null;
  recommendedCoolant: string;
  expectedToolLifeMin: number | null;
  applicableHardnessMinHb: number | null;
  applicableHardnessMaxHb: number | null;
  machineLimitations: string;
  sourceId: string;
  confidenceLevel: 'high' | 'medium' | 'low' | 'unverified';
  notes: string;
}

export const SEED_CUTTING_PARAMETERS: SeedCuttingParameterSpec[] = [
  {
    id: 'cp-1045-cnmg-rough',
    materialId: 'aisi-1045',
    toolId: 'tool-cnmg-120408-pm',
    operationId: 'op-od-turning',
    machiningCondition: 'roughing',
    cuttingSpeedMMin: 185,
    cuttingSpeedMinMMin: 150,
    cuttingSpeedMaxMMin: 220,
    feedPerRevMm: 0.30,
    feedPerToothMm: null,
    depthOfCutMm: 2.5,
    widthOfCutMm: null,
    recommendedCoolant: 'Flood emulsion (5-8%)',
    expectedToolLifeMin: 15,
    applicableHardnessMinHb: 150,
    applicableHardnessMaxHb: 220,
    machineLimitations: 'Check spindle power at low RPM when turning large shaft diameters',
    sourceId: 'src-iso-513-kienzle',
    confidenceLevel: 'high',
    notes: 'Reference starting point per ISO Group P unalloyed steel roughing',
  },
  {
    id: 'cp-1045-cnmg-finish',
    materialId: 'aisi-1045',
    toolId: 'tool-cnmg-120408-pm',
    operationId: 'op-od-turning',
    machiningCondition: 'finishing',
    cuttingSpeedMMin: 230,
    cuttingSpeedMinMMin: 190,
    cuttingSpeedMaxMMin: 260,
    feedPerRevMm: 0.15,
    feedPerToothMm: null,
    depthOfCutMm: 0.6,
    widthOfCutMm: null,
    recommendedCoolant: 'Flood emulsion (5-8%)',
    expectedToolLifeMin: 20,
    applicableHardnessMinHb: 150,
    applicableHardnessMaxHb: 220,
    machineLimitations: 'Verify theoretical roughness Ra from feed and 0.8 mm nose radius',
    sourceId: 'src-iso-513-kienzle',
    confidenceLevel: 'high',
    notes: 'Reference starting point for IT7/IT8 bearing journal finish passes',
  },
  {
    id: 'cp-4140-cnmg-rough',
    materialId: 'aisi-4140',
    toolId: 'tool-cnmg-120408-pm',
    operationId: 'op-od-turning',
    machiningCondition: 'roughing',
    cuttingSpeedMMin: 145,
    cuttingSpeedMinMMin: 115,
    cuttingSpeedMaxMMin: 180,
    feedPerRevMm: 0.25,
    feedPerToothMm: null,
    depthOfCutMm: 2.0,
    widthOfCutMm: null,
    recommendedCoolant: 'Flood emulsion (6-8%)',
    expectedToolLifeMin: 15,
    applicableHardnessMinHb: 250,
    applicableHardnessMaxHb: 340,
    machineLimitations: 'Requires rigid chuck/tailstock clamping for normalized & tempered 302 HB bar',
    sourceId: 'src-iso-513-kienzle',
    confidenceLevel: 'high',
    notes: 'ISO Group P alloy steel reference condition',
  },
  {
    id: 'cp-6061-dcgt-finish',
    materialId: 'al-6061-t6',
    toolId: 'tool-dcmt-11t304-alu',
    operationId: 'op-od-turning',
    machiningCondition: 'finishing',
    cuttingSpeedMMin: 420,
    cuttingSpeedMinMMin: 280,
    cuttingSpeedMaxMMin: 580,
    feedPerRevMm: 0.14,
    feedPerToothMm: null,
    depthOfCutMm: 0.5,
    widthOfCutMm: null,
    recommendedCoolant: 'Flood emulsion or MQL mist',
    expectedToolLifeMin: 45,
    applicableHardnessMinHb: 80,
    applicableHardnessMaxHb: 115,
    machineLimitations: 'High RPM required for small diameters; watch max chuck RPM limit',
    sourceId: 'src-iso-513-kienzle',
    confidenceLevel: 'high',
    notes: 'Polished positive aluminum insert prevents built-up edge',
  },
  {
    id: 'cp-4140-em12-periph',
    materialId: 'aisi-4140',
    toolId: 'tool-em-flat-12-4fl',
    operationId: 'op-peripheral-milling',
    machiningCondition: 'semi_finishing',
    cuttingSpeedMMin: 115,
    cuttingSpeedMinMMin: 90,
    cuttingSpeedMaxMMin: 145,
    feedPerRevMm: null,
    feedPerToothMm: 0.065,
    depthOfCutMm: 10.0,
    widthOfCutMm: 3.6,
    recommendedCoolant: 'Flood emulsion or air blast for TiAlN PVD',
    expectedToolLifeMin: 45,
    applicableHardnessMinHb: 250,
    applicableHardnessMaxHb: 340,
    machineLimitations: 'ae limited to 30% of diameter to limit radial deflection and chatter',
    sourceId: 'src-tooling-catalog-ref',
    confidenceLevel: 'high',
    notes: 'Reference starting milling parameter with fz in mm/tooth',
  },
  {
    id: 'cp-4140-fm63-face',
    materialId: 'aisi-4140',
    toolId: 'tool-facemill-63-5fl',
    operationId: 'op-face-milling',
    machiningCondition: 'roughing',
    cuttingSpeedMMin: 165,
    cuttingSpeedMinMMin: 130,
    cuttingSpeedMaxMMin: 205,
    feedPerRevMm: null,
    feedPerToothMm: 0.16,
    depthOfCutMm: 2.0,
    widthOfCutMm: 42.0,
    recommendedCoolant: 'Dry or Flood Emulsion (avoid thermal shock if intermittent dry/wet)',
    expectedToolLifeMin: 30,
    applicableHardnessMinHb: 250,
    applicableHardnessMaxHb: 340,
    machineLimitations: 'Requires >= 12 kW spindle power at ~830 RPM on 40-taper VMC',
    sourceId: 'src-tooling-catalog-ref',
    confidenceLevel: 'medium',
    notes: 'Verify Haas VF-2 spindle curve around 830 RPM (~10.5 kW available)',
  },
  {
    id: 'cp-a48-fm63-face',
    materialId: 'astm-a48-class30',
    toolId: 'tool-facemill-63-5fl',
    operationId: 'op-face-milling',
    machiningCondition: 'roughing',
    cuttingSpeedMMin: 210,
    cuttingSpeedMinMMin: 165,
    cuttingSpeedMaxMMin: 260,
    feedPerRevMm: null,
    feedPerToothMm: 0.20,
    depthOfCutMm: 2.5,
    widthOfCutMm: 42.0,
    recommendedCoolant: 'Dry air blast (with dust extraction)',
    expectedToolLifeMin: 35,
    applicableHardnessMinHb: 160,
    applicableHardnessMaxHb: 230,
    machineLimitations: 'Free machining flake graphite cast iron',
    sourceId: 'src-iso-513-kienzle',
    confidenceLevel: 'high',
    notes: 'ISO Group K face milling reference',
  },
  {
    id: 'cp-1045-cd85-drill',
    materialId: 'aisi-1045',
    toolId: 'tool-drill-carbide-85',
    operationId: 'op-drilling',
    machiningCondition: 'roughing',
    cuttingSpeedMMin: 105,
    cuttingSpeedMinMMin: 80,
    cuttingSpeedMaxMMin: 130,
    feedPerRevMm: 0.20,
    feedPerToothMm: null,
    depthOfCutMm: 8.5,
    widthOfCutMm: null,
    recommendedCoolant: 'Through-spindle coolant or high-volume flood',
    expectedToolLifeMin: 35,
    applicableHardnessMinHb: 150,
    applicableHardnessMaxHb: 220,
    machineLimitations: 'Check Z-axis thrust capability (~1.8-2.5 kN)',
    sourceId: 'src-tooling-catalog-ref',
    confidenceLevel: 'high',
    notes: 'M10x1.5 tap drill diameter 8.5 mm',
  },
];

export const SEED_PRICING_COUNTRIES = [
  { id: 'cprof-pk', countryCode: 'PK', countryName: 'Pakistan', currencyCode: 'PKR', currencySymbol: 'Rs', notes: 'Industrial hub baseline (Sialkot / Lahore / Karachi) - awaiting verified local tariffs and supplier quotations.' },
  { id: 'cprof-us', countryCode: 'US', countryName: 'United States', currencyCode: 'USD', currencySymbol: '$', notes: 'North American manufacturing baseline - awaiting facility rates.' },
  { id: 'cprof-de', countryCode: 'DE', countryName: 'Germany', currencyCode: 'EUR', currencySymbol: '€', notes: 'EU industrial manufacturing baseline - awaiting facility rates.' },
  { id: 'cprof-cn', countryCode: 'CN', countryName: 'China', currencyCode: 'CNY', currencySymbol: '¥', notes: 'PRC manufacturing baseline - awaiting supplier rates.' },
  { id: 'cprof-ae', countryCode: 'AE', countryName: 'United Arab Emirates', currencyCode: 'AED', currencySymbol: 'AED ', notes: 'UAE industrial free-zone / mainland baseline - awaiting facility rates.' },
] as const;

export const STANDARD_UNCONFIGURED_RATE_TEMPLATES: {
  rateCategory: string;
  itemKey: string;
  itemLabel: string;
  unit: string;
  notes: string;
}[] = [
  { rateCategory: 'material', itemKey: 'steel_bar_aisi_4140', itemLabel: 'AISI 4140 Alloy Steel Bar Stock', unit: 'per_kg', notes: 'Configure verified local mill/distributor price per kg.' },
  { rateCategory: 'material', itemKey: 'steel_bar_aisi_1045', itemLabel: 'AISI 1045 Carbon Steel Bar Stock', unit: 'per_kg', notes: 'Configure verified local steel stockist price per kg.' },
  { rateCategory: 'material', itemKey: 'aluminum_6061_t6', itemLabel: 'Aluminum 6061-T6 Extruded Bar', unit: 'per_kg', notes: 'Configure verified aluminum supplier rate per kg.' },
  { rateCategory: 'labor_operator', itemKey: 'cnc_operator', itemLabel: 'CNC Machine Operator Labor', unit: 'per_hour', notes: 'Configure fully burdened shop operator hourly wage.' },
  { rateCategory: 'labor_engineering', itemKey: 'manufacturing_engineer', itemLabel: 'CAM / Manufacturing Engineering Labor', unit: 'per_hour', notes: 'Configure engineering & CAM programming hourly rate.' },
  { rateCategory: 'labor_setup', itemKey: 'machine_setup', itemLabel: 'CNC Setup Technician Labor', unit: 'per_hour', notes: 'Configure machine change-over / fixture setup hourly rate.' },
  { rateCategory: 'machine_turning', itemKey: 'cnc_turning_rate', itemLabel: 'CNC Turning Machine Hourly Rate', unit: 'per_hour', notes: 'Configure burdened CNC lathe hourly rate (amortization + overhead).' },
  { rateCategory: 'machine_milling', itemKey: 'cnc_milling_rate', itemLabel: '3-Axis CNC Milling Hourly Rate', unit: 'per_hour', notes: 'Configure burdened VMC/HMC hourly rate (amortization + overhead).' },
  { rateCategory: 'electricity', itemKey: 'industrial_electricity', itemLabel: 'Industrial Grid Electricity Tariff', unit: 'per_kwh', notes: 'Configure local industrial kWh tariff from utility bill.' },
  { rateCategory: 'tooling', itemKey: 'carbide_tooling_allowance', itemLabel: 'Indexable / Carbide Tooling Allowance', unit: 'per_edge_or_tool', notes: 'Configure verified tool/insert procurement cost.' },
  { rateCategory: 'workholding_fixture', itemKey: 'fixture_setup_cost', itemLabel: 'Workholding & Soft-Jaw Fixture Allocation', unit: 'per_setup', notes: 'Configure dedicated fixture / soft-jaw cost.' },
  { rateCategory: 'heat_treatment', itemKey: 'heat_treatment_service', itemLabel: 'Heat Treatment (Quench & Temper / Nitriding)', unit: 'per_kg', notes: 'Configure commercial heat-treat vendor rate.' },
  { rateCategory: 'surface_finishing', itemKey: 'surface_finishing_service', itemLabel: 'Surface Finishing / Black Oxide / Zinc Plating', unit: 'per_kg', notes: 'Configure finishing vendor rate.' },
  { rateCategory: 'transport', itemKey: 'freight_logistics', itemLabel: 'Material & Finished Part Logistics', unit: 'per_shipment', notes: 'Configure local freight or carrier rate.' },
  { rateCategory: 'scrap_recovery', itemKey: 'steel_swarf_recovery', itemLabel: 'Machining Chip / Scrap Credit', unit: 'per_kg', notes: 'Configure local scrap recycler buy-back rate.' },
];
