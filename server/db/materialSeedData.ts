/**
 * Phase 6 — sourced material seed data (shared by SQLite migration 034 and
 * the Postgres v8 schema seed).
 *
 * Every property below was read from the cited source document on
 * 2026-12-14. Values are stored with their basis (specified minimum,
 * typical, range, maximum) and provenance tier so the system never
 * presents a typical or range-reference value as a guaranteed minimum.
 * Properties that could not be sourced are deliberately absent — the API
 * reports them as missing rather than inventing defaults.
 */

export type MaterialPropertyBasis =
  | 'minimum_specified'
  | 'typical'
  | 'range'
  | 'maximum_specified'
  | 'user_provided'
  | 'estimated'
  | 'not_applicable';

export type MaterialProvenanceTier = 'verified' | 'manufacturer' | 'user' | 'estimated';

export interface MaterialSourceSeed {
  id: string;
  sourceName: string;
  sourceType: 'manufacturer_spec' | 'standard_derived' | 'supplier_quotation' | 'engineer_entered' | 'demonstration' | 'unverified_estimate';
  organization: string;
  title: string;
  referenceUrl: string;
  documentId: string;
  standardDesignation: string;
  tableSection: string;
  grade: string;
  conditionLabel: string;
  productForm: string;
  publicationDate: string | null;
  accessDate: string;
  verificationStatus: 'verified' | 'unverified';
  notes: string;
}

export interface MaterialPropertySeed {
  propertyKey: string;
  value?: number | null;
  valueMin?: number | null;
  valueMax?: number | null;
  unit: string;
  basis: MaterialPropertyBasis;
  provenanceTier: MaterialProvenanceTier;
  sourceId: string;
  conditionLabel?: string;
  productForm?: string;
  sizeRange?: string;
  temperatureC?: number | null;
  isDesignBasis?: boolean;
  notes?: string;
}

export interface MaterialSeed {
  id: string;
  name: string;
  category: string;
  family: string;
  grade: string;
  designation: string;
  standardDesignation: string;
  specification: string;
  condition: string;
  heatTreatment: string;
  productForm: string;
  temper?: string | null;
  description: string;
  verificationStatus: 'verified' | 'unverified';
  primarySourceId: string;
  isoGroup?: 'P' | 'M' | 'K' | 'N' | 'S' | 'H';
  /** Denormalized catalog design values (kept in sync with design-basis properties). */
  design: {
    yieldStrength: number | null;
    tensileStrength: number | null;
    elasticModulusGPa: number | null;
    density: number | null;
    poissonsRatio: number | null;
    shearModulusGPa: number | null;
    hardnessHB: number | null;
    thermalExpansion: number | null;
  };
  properties: MaterialPropertySeed[];
  /** True when this seed revises an existing catalog record (revision history is written). */
  reviseExisting?: boolean;
}

export const MATERIAL_SOURCES_SEED: MaterialSourceSeed[] = [
  {
    id: 'src-voestalpine-4140',
    sourceName: 'voestalpine AISI 4140 datasheet',
    sourceType: 'manufacturer_spec',
    organization: 'voestalpine High Performance Metals Australia',
    title: 'AISI 4140 / 1.7225 / G41400',
    referenceUrl: 'https://www.voestalpine.com/highperformancemetals/australia/app/uploads/sites/265/2024/08/Datasheet-4140-2026-v1.pdf',
    documentId: 'Datasheet-4140-2026-v1',
    standardDesignation: 'AISI 4140 / DIN 1.7225 (41CrMo4) / UNS G41400',
    tableSection: 'Mechanical Properties (Heat Treated)',
    grade: 'AISI 4140',
    conditionLabel: 'Quenched & tempered (condition U or T/U)',
    productForm: 'Bar, 10–250 mm sections',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Manufacturer minimum/range values for the quenched & tempered supply condition, by section size.',
  },
  {
    id: 'src-voestalpine-1045',
    sourceName: 'voestalpine AISI 1045 datasheet',
    sourceType: 'manufacturer_spec',
    organization: 'voestalpine High Performance Metals Australia',
    title: 'AISI 1045 / 1.1191 / G10430',
    referenceUrl: 'https://www.voestalpine.com/highperformancemetals/australia/app/uploads/sites/265/2024/08/Datasheet-1045-2026-v1.pdf',
    documentId: 'Datasheet-1045-2026-v1',
    standardDesignation: 'AISI 1045 / DIN 1.1191 (CK45) / UNS G10450',
    tableSection: 'Mechanical Properties (Reference)',
    grade: 'AISI 1045',
    conditionLabel: 'Cold drawn / rolled / forged-normalised, by size range',
    productForm: 'Bar',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Manufacturer reference minimums by condition and size range; confirm against the mill test certificate for procurement.',
  },
  {
    id: 'src-voestalpine-1020',
    sourceName: 'voestalpine AISI 1020 datasheet',
    sourceType: 'manufacturer_spec',
    organization: 'voestalpine High Performance Metals Australia',
    title: 'AISI 1020 / 1.0402 / G10200',
    referenceUrl: 'https://www.voestalpine.com/highperformancemetals/australia/app/uploads/sites/265/2024/08/Datasheet-1020-2026-v2.pdf',
    documentId: 'Datasheet-1020-2026-v2',
    standardDesignation: 'AISI 1020 / DIN 1.0402 (C22) / UNS G10200',
    tableSection: 'Mechanical Properties (Reference)',
    grade: 'AISI 1020',
    conditionLabel: 'Cold drawn; turned & polished',
    productForm: 'Bar',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Manufacturer reference ranges (not acceptance minima).',
  },
  {
    id: 'src-kaiser-6061-rodbar',
    sourceName: 'Kaiser Aluminum 6061 Rod & Bar technical data',
    sourceType: 'manufacturer_spec',
    organization: 'Kaiser Aluminum',
    title: 'Rod & Bar Alloy 6061 — Technical Data',
    referenceUrl: 'https://online.kaiseraluminum.com/depot/PublicProductInformation/Document/1025/Kaiser_Aluminum_6061_Rod_and_Bar.pdf',
    documentId: 'KA-RBH-6061-8.10',
    standardDesignation: 'UNS A96061 / ASTM B211 / ASTM B221',
    tableSection: 'Typical Mechanical Properties; Typical Physical Properties',
    grade: 'Aluminum 6061',
    conditionLabel: 'T6/T651 temper',
    productForm: 'Rod & bar',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Manufacturer TYPICAL values — not acceptance minima or design allowables.',
  },
  {
    id: 'src-aalco-14301-bar',
    sourceName: 'Aalco 1.4301 (304) Bar and Section datasheet (EN 10088-3:2005)',
    sourceType: 'standard_derived',
    organization: 'Aalco Metals (values to EN 10088-3:2005)',
    title: '1.4301 (304) Bar and Section',
    referenceUrl: 'https://www.aalco.co.uk/datasheets/Stainless-Steel-14301-Bar-andSection_34.ashx',
    documentId: 'Stainless-Steel-14301-Bar-andSection_34',
    standardDesignation: 'EN 10088-3:2005 / EN 1.4301 (X5CrNi18-10) / UNS S30400',
    tableSection: 'Mechanical Properties — Bar & Section up to 160 mm dia/thickness; Physical Properties',
    grade: '304 / 1.4301',
    conditionLabel: 'Solution annealed (+AT)',
    productForm: 'Bar & section, ≤160 mm',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'EN 10088-3 specified minimum/range values for bar & section as published in the Aalco datasheet; physical properties are typical values from the same datasheet.',
  },
  {
    id: 'src-outokumpu-prodec',
    sourceName: 'Outokumpu Prodec range datasheet (June 2016)',
    sourceType: 'manufacturer_spec',
    organization: 'Outokumpu Oyj',
    title: 'Outokumpu Prodec range datasheet',
    referenceUrl: 'https://www.outokumpu.com/-/media/files/products/prodec/outokumpu_prodec_range_datasheet.pdf?modified=20251117111605&',
    documentId: 'Prodec range datasheet, June 2016',
    standardDesignation: 'EN 10088-3 / EN 1.4404 (X2CrNiMo17-12-2) / UNS S31603',
    tableSection: 'Mechanical properties (Metric); Physical properties (Metric)',
    grade: '316L / 1.4404',
    conditionLabel: 'Solution annealed (+AT); hot rolled bar and cold drawn bar rows',
    productForm: 'Round bar',
    publicationDate: '2016-06',
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'EN 10088-3 minimum values for bars as published by the manufacturer; physical properties per EN 10088-1. Prodec is Outokumpu\'s machinability-optimized variant of 316L/1.4404.',
  },
  {
    id: 'src-astm-a48',
    sourceName: 'ASTM A48/A48M Gray Iron Castings (Class 35)',
    sourceType: 'standard_derived',
    organization: 'ASTM International',
    title: 'ASTM A48/A48M Standard Specification for Gray Iron Castings',
    referenceUrl: 'https://kirshfoundry.com/wp-content/uploads/2022/03/A48M.pdf',
    documentId: 'ASTM A48/A48M',
    standardDesignation: 'ASTM A48/A48M Class 35 / UNS F12401',
    tableSection: 'Tensile requirements — separately cast test bars',
    grade: 'Class 35 gray iron',
    conditionLabel: 'As-cast, separately cast test bar B (30.5 mm)',
    productForm: 'Gray iron castings',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Class 35 denotes a minimum tensile strength of 35 ksi (241 MPa) on separately cast test bars. The standard specifies no yield strength for gray iron.',
  },
  {
    id: 'src-amercast-a48-30',
    sourceName: 'American Cast Iron Products ASTM A48 Class 30 engineering data',
    sourceType: 'manufacturer_spec',
    organization: 'American Cast Iron Products, Inc.',
    title: 'Gray Iron Specifications — ASTM A-48 Class 30',
    referenceUrl: 'https://amercast.com/engineering/',
    documentId: 'Amercast Engineering — Gray Iron Specifications',
    standardDesignation: 'ASTM A48 Class 30 / UNS F12101',
    tableSection: 'Physical and Mechanical Properties',
    grade: 'ASTM A48 Class 30',
    conditionLabel: 'As-cast',
    productForm: 'Gray iron castings',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Foundry-published Class 30 data: UTS 30,000 psi (207 MPa) class minimum, hardness 174–210 BHN, density 7.15 g/cm³, compressive strength 752 MPa typical.',
  },
  {
    id: 'src-matweb-a48-35',
    sourceName: 'MatWeb ASTM class 35 gray iron datasheet',
    sourceType: 'standard_derived',
    organization: 'MatWeb, LLC (ASM data)',
    title: 'ASTM class 35 Standard gray iron test bars, as cast',
    referenceUrl: 'https://www.matweb.com/search/datasheet_print.aspx?matguid=fcc3101c8cda4cf1b2ce0b1dcde93dd4',
    documentId: 'MatWeb matguid fcc3101c8cda4cf1b2ce0b1dcde93dd4',
    standardDesignation: 'ASTM A48 Class 35',
    tableSection: 'Physical Properties; Mechanical Properties',
    grade: 'Class 35 gray iron',
    conditionLabel: 'As-cast test bars',
    productForm: 'Cast test bars',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Reputable-database typical/range values for as-cast Class 35 test bars; not specification minima.',
  },
  {
    id: 'src-matweb-4340',
    sourceName: 'ASM/MatWeb AISI 4340 datasheet (M434AG)',
    sourceType: 'standard_derived',
    organization: 'ASM International / MatWeb, LLC',
    title: 'AISI 4340 Steel, oil quenched 800°C, 540°C temper, 25 mm round',
    referenceUrl: 'https://asm.matweb.com/search/SpecificMaterial.asp?bassnum=M434AG',
    documentId: 'ASM M434AG',
    standardDesignation: 'UNS G43400 / ASTM A322 / AMS 6415',
    tableSection: 'Physical Properties; Mechanical Properties; Thermal Properties',
    grade: 'AISI 4340',
    conditionLabel: 'Oil quenched 800°C, tempered 540°C, 25 mm round',
    productForm: 'Round bar, 25 mm',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'ASM datasheet values for the stated condition and section; typical values, not specification minima. Elastic constants are marked "Typical for steel" in the datasheet.',
  },
  {
    id: 'src-matweb-1045-cd',
    sourceName: 'MatWeb AISI 1045 cold drawn datasheet (MW Components fact sheet)',
    sourceType: 'standard_derived',
    organization: 'MatWeb, LLC / MW Components',
    title: 'AISI 1045 Steel, cold drawn, 19-32 mm (0.75-1.25 in) round',
    referenceUrl: 'https://staging.rap-mwi.com/uploads/Resource-Center/Elgin-Material-Sheets/Carbon-Steel-Grade-1045-Fact-Sheet_Elgin-Website.pdf',
    documentId: 'Carbon Steel Grade 1045 Fact Sheet',
    standardDesignation: 'UNS G10450 / ASTM A108 / ASTM A29',
    tableSection: 'Mechanical Properties',
    grade: 'AISI 1045',
    conditionLabel: 'Cold drawn',
    productForm: 'Round bar, 19–32 mm',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'Reputable-database typical values for cold drawn 19–32 mm round; hardness used for ISO 6336-5 mapping input.',
  },
  {
    id: 'src-asm-steel-typical',
    sourceName: 'ASM/MatWeb typical elastic constants for steels',
    sourceType: 'standard_derived',
    organization: 'ASM International / MatWeb, LLC',
    title: 'Typical elastic properties for steels (from ASM AISI 4340 datasheet M434AG)',
    referenceUrl: 'https://asm.matweb.com/search/SpecificMaterial.asp?bassnum=M434AG',
    documentId: 'ASM M434AG',
    standardDesignation: 'Carbon and low-alloy steels (room temperature)',
    tableSection: 'Mechanical Properties — Modulus of Elasticity, Shear Modulus, Poisson\'s Ratio',
    grade: 'Carbon / low-alloy steels',
    conditionLabel: 'Room temperature, wrought steels',
    productForm: 'Wrought bar',
    publicationDate: null,
    accessDate: '2026-12-14',
    verificationStatus: 'verified',
    notes: 'E = 205 GPa and G = 80 GPa are marked "Typical for steel"; density 7.85 g/cc and Poisson\'s ratio 0.29 are the datasheet values. Used only for elastic/physical constants, never for strength.',
  },
];

const STEEL_ELASTIC: MaterialPropertySeed[] = [
  { propertyKey: 'elastic_modulus', value: 205, unit: 'GPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-asm-steel-typical', conditionLabel: 'Room temperature', isDesignBasis: true, notes: 'Typical for steel (ASM datasheet).' },
  { propertyKey: 'density', value: 7850, unit: 'kg/m3', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-asm-steel-typical', conditionLabel: 'Room temperature', isDesignBasis: true, notes: '7.85 g/cc typical steel density.' },
  { propertyKey: 'poissons_ratio', value: 0.29, unit: 'ratio', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-asm-steel-typical', conditionLabel: 'Room temperature', isDesignBasis: true, notes: 'Datasheet value (calculated).' },
  { propertyKey: 'shear_modulus', value: 79.5, unit: 'GPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-asm-steel-typical', conditionLabel: 'Room temperature', isDesignBasis: true, notes: 'Calculated from E and ν via G = E / (2(1+ν)); consistent with the ~80 GPa typical steel shear modulus.' },
];

export const MATERIALS_SEED: MaterialSeed[] = [
  {
    id: 'aisi-4140-qt',
    isoGroup: 'P',
    name: 'AISI 4140 Steel (Quenched & Tempered)',
    category: 'Alloy Steel',
    family: 'Alloy Steel',
    grade: 'AISI 4140',
    designation: 'UNS G41400',
    standardDesignation: 'AISI 4140 / DIN 1.7225 (41CrMo4)',
    specification: 'Manufacturer supply condition U or T/U (quenched & tempered)',
    condition: 'Quenched & tempered, 10–100 mm sections',
    heatTreatment: 'Oil quench 830–860°C, temper 540–680°C',
    productForm: 'Round bar',
    description: 'Chromium-molybdenum alloy steel supplied quenched & tempered for high tensile strength and toughness in medium and large cross sections. Common shaft, gear and axle material.',
    verificationStatus: 'verified',
    primarySourceId: 'src-voestalpine-4140',
    design: { yieldStrength: 740, tensileStrength: 930, elasticModulusGPa: 205, density: 7850, poissonsRatio: 0.29, shearModulusGPa: 79.5, hardnessHB: 269, thermalExpansion: null },
    properties: [
      { propertyKey: 'yield_strength', value: 740, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', productForm: 'Bar', sizeRange: '10–100 mm', isDesignBasis: true, notes: 'Rp0.2 minimum for 10–100 mm sections.' },
      { propertyKey: 'tensile_strength', valueMin: 930, valueMax: 1080, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', productForm: 'Bar', sizeRange: '10–100 mm', isDesignBasis: true, notes: 'Rm range; design value uses the range minimum.' },
      { propertyKey: 'elongation', value: 12, unit: '%', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', sizeRange: '10–100 mm', isDesignBasis: true, notes: 'A5 minimum.' },
      { propertyKey: 'hardness_hb', valueMin: 269, valueMax: 331, unit: 'HB', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', sizeRange: '10–100 mm', isDesignBasis: true },
      { propertyKey: 'impact_strength', value: 42, unit: 'J', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', sizeRange: '10–100 mm', isDesignBasis: true, notes: 'Charpy impact minimum.' },
      { propertyKey: 'yield_strength', value: 665, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', productForm: 'Bar', sizeRange: '101–250 mm', notes: 'Rp0.2 minimum for 101–250 mm sections.' },
      { propertyKey: 'tensile_strength', valueMin: 850, valueMax: 1000, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', sizeRange: '101–250 mm' },
      { propertyKey: 'elongation', value: 13, unit: '%', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', sizeRange: '101–250 mm' },
      { propertyKey: 'hardness_hb', valueMin: 248, valueMax: 302, unit: 'HB', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', sizeRange: '101–250 mm' },
      { propertyKey: 'impact_strength', value: 50, unit: 'J', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-4140', conditionLabel: 'Quenched & tempered', sizeRange: '101–250 mm' },
      ...STEEL_ELASTIC,
    ],
  },
  {
    id: 'aisi-1045',
    isoGroup: 'P',
    name: 'AISI 1045 Steel',
    category: 'Carbon Steel',
    family: 'Carbon Steel',
    grade: 'AISI 1045',
    designation: 'UNS G10450',
    standardDesignation: 'AISI 1045 / DIN 1.1191 (CK45)',
    specification: 'ASTM A108 / ASTM A29 (manufacturer reference values by size)',
    condition: 'Cold drawn bar, 16–38 mm',
    heatTreatment: 'Cold drawn (cold finished); normalised variant listed separately',
    productForm: 'Cold drawn round bar',
    description: 'Medium carbon steel for medium-stressed machinery parts, axles, clutch members and shafts. Strength depends strongly on condition and section size.',
    verificationStatus: 'verified',
    primarySourceId: 'src-voestalpine-1045',
    reviseExisting: true,
    design: { yieldStrength: 510, tensileStrength: 650, elasticModulusGPa: 205, density: 7850, poissonsRatio: 0.29, shearModulusGPa: 79.5, hardnessHB: 179, thermalExpansion: null },
    properties: [
      { propertyKey: 'yield_strength', value: 510, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', productForm: 'Bar', sizeRange: '16–38 mm', isDesignBasis: true, notes: 'Manufacturer reference minimum; confirm against mill certificate for procurement.' },
      { propertyKey: 'tensile_strength', value: 650, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '16–38 mm', isDesignBasis: true },
      { propertyKey: 'elongation', value: 8, unit: '%', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '16–38 mm', isDesignBasis: true, notes: 'A5 minimum.' },
      { propertyKey: 'hardness_hb', value: 179, unit: 'HB', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-1045-cd', conditionLabel: 'Cold drawn', productForm: 'Round bar', sizeRange: '19–32 mm', isDesignBasis: true, notes: 'MatWeb typical Brinell hardness for cold drawn 19–32 mm round (the voestalpine reference table states no cold-drawn hardness).' },
      { propertyKey: 'yield_strength', value: 540, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '<16 mm' },
      { propertyKey: 'tensile_strength', value: 690, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '<16 mm' },
      { propertyKey: 'elongation', value: 8, unit: '%', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '<16 mm' },
      { propertyKey: 'yield_strength', value: 500, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '38–63 mm' },
      { propertyKey: 'tensile_strength', value: 640, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '38–63 mm' },
      { propertyKey: 'elongation', value: 9, unit: '%', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Cold drawn', sizeRange: '38–63 mm' },
      { propertyKey: 'yield_strength', value: 300, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Rolled', sizeRange: '<250 mm' },
      { propertyKey: 'tensile_strength', valueMin: 570, valueMax: 700, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Rolled', sizeRange: '<250 mm' },
      { propertyKey: 'elongation', value: 14, unit: '%', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Rolled', sizeRange: '<250 mm' },
      { propertyKey: 'hardness_hb', valueMin: 170, valueMax: 210, unit: 'HB', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Rolled', sizeRange: '<250 mm' },
      { propertyKey: 'yield_strength', value: 350, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Forged / normalised', sizeRange: '>250 mm' },
      { propertyKey: 'tensile_strength', valueMin: 620, valueMax: 720, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Forged / normalised', sizeRange: '>250 mm' },
      { propertyKey: 'elongation', value: 15, unit: '%', basis: 'minimum_specified', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Forged / normalised', sizeRange: '>250 mm' },
      { propertyKey: 'hardness_hb', valueMin: 170, valueMax: 210, unit: 'HB', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045', conditionLabel: 'Forged / normalised', sizeRange: '>250 mm' },
      ...STEEL_ELASTIC,
    ],
  },
  {
    id: 'aisi-1020',
    isoGroup: 'P',
    name: 'AISI 1020 Steel',
    category: 'Carbon Steel',
    family: 'Carbon Steel',
    grade: 'AISI 1020',
    designation: 'UNS G10200',
    standardDesignation: 'AISI 1020 / DIN 1.0402 (C22)',
    specification: 'Manufacturer reference ranges (cold drawn; turned & polished)',
    condition: 'Cold drawn bar (reference ranges)',
    heatTreatment: 'Cold drawn; carburizing grade',
    productForm: 'Round bar, cold drawn',
    description: 'Plain low-carbon steel with a good combination of strength and ductility; commonly carburized. Published strengths are wide reference ranges, so design use requires mill-certificate confirmation.',
    verificationStatus: 'unverified',
    primarySourceId: 'src-voestalpine-1020',
    design: { yieldStrength: 340, tensileStrength: 430, elasticModulusGPa: 205, density: 7850, poissonsRatio: 0.29, shearModulusGPa: 79.5, hardnessHB: null, thermalExpansion: null },
    properties: [
      { propertyKey: 'yield_strength', valueMin: 340, valueMax: 610, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1020', conditionLabel: 'Cold drawn', productForm: 'Bar', isDesignBasis: true, notes: 'Reference range, not an acceptance minimum; design value uses the range minimum for screening only.' },
      { propertyKey: 'tensile_strength', valueMin: 430, valueMax: 790, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1020', conditionLabel: 'Cold drawn', isDesignBasis: true },
      { propertyKey: 'elongation', valueMin: 10, valueMax: 13, unit: '%', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1020', conditionLabel: 'Cold drawn', isDesignBasis: true },
      { propertyKey: 'yield_strength', valueMin: 230, valueMax: 330, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1020', conditionLabel: 'Turned & polished' },
      { propertyKey: 'tensile_strength', valueMin: 410, valueMax: 560, unit: 'MPa', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1020', conditionLabel: 'Turned & polished' },
      { propertyKey: 'elongation', value: 22, unit: '%', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1020', conditionLabel: 'Turned & polished' },
      ...STEEL_ELASTIC,
    ],
  },
  {
    id: 'ss-304',
    isoGroup: 'M',
    name: 'Stainless Steel 304',
    category: 'Stainless Steel',
    family: 'Stainless Steel',
    grade: '304 / EN 1.4301',
    designation: 'UNS S30400',
    standardDesignation: 'EN 10088-3:2005 / ASTM A276',
    specification: 'EN 10088-3 bar & section, solution annealed (+AT)',
    condition: 'Solution annealed (+AT), bar & section ≤160 mm',
    heatTreatment: 'Solution annealed 1010–1120°C, rapid cool',
    productForm: 'Bar & section',
    description: 'Austenitic chromium-nickel stainless steel with excellent general corrosion resistance; low proof strength in the annealed condition requires larger shaft sections than alloy steels.',
    verificationStatus: 'verified',
    primarySourceId: 'src-aalco-14301-bar',
    reviseExisting: true,
    design: { yieldStrength: 190, tensileStrength: 500, elasticModulusGPa: 193, density: 8000, poissonsRatio: null, shearModulusGPa: null, hardnessHB: 215, thermalExpansion: 17.2 },
    properties: [
      { propertyKey: 'yield_strength', value: 190, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', conditionLabel: 'Solution annealed (+AT)', productForm: 'Bar & section', sizeRange: '≤160 mm', isDesignBasis: true, notes: 'Rp0.2 minimum to EN 10088-3:2005 for bar & section.' },
      { propertyKey: 'tensile_strength', valueMin: 500, valueMax: 700, unit: 'MPa', basis: 'range', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', conditionLabel: 'Solution annealed (+AT)', sizeRange: '≤160 mm', isDesignBasis: true, notes: 'Rm range; design value uses the range minimum.' },
      { propertyKey: 'elongation', value: 45, unit: '%', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', conditionLabel: 'Solution annealed (+AT)', sizeRange: '≤160 mm', isDesignBasis: true, notes: 'A50 mm minimum.' },
      { propertyKey: 'hardness_hb', value: 215, unit: 'HB', basis: 'maximum_specified', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', conditionLabel: 'Solution annealed (+AT)', sizeRange: '≤160 mm', isDesignBasis: true, notes: 'Maximum hardness, not a typical value.' },
      { propertyKey: 'elastic_modulus', value: 193, unit: 'GPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', conditionLabel: 'Room temperature', isDesignBasis: true },
      { propertyKey: 'density', value: 8000, unit: 'kg/m3', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', conditionLabel: 'Room temperature', isDesignBasis: true, notes: '8.00 g/cm³.' },
      { propertyKey: 'thermal_expansion', value: 17.2, unit: 'um/mC', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', isDesignBasis: true },
      { propertyKey: 'thermal_conductivity', value: 16.2, unit: 'W/mK', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-aalco-14301-bar', isDesignBasis: true },
    ],
  },
  {
    id: 'ss-316l',
    isoGroup: 'M',
    name: 'Stainless Steel 316L',
    category: 'Stainless Steel',
    family: 'Stainless Steel',
    grade: '316L / EN 1.4404',
    designation: 'UNS S31603',
    standardDesignation: 'EN 10088-3 / ASTM A276 (316L)',
    specification: 'EN 10088-3 hot rolled bar, solution annealed (+AT)',
    condition: 'Solution annealed (+AT), hot rolled bar, d ≤ 160 mm',
    heatTreatment: 'Solution annealed',
    productForm: 'Hot rolled round bar',
    description: 'Molybdenum-bearing austenitic stainless steel with improved pitting and crevice-corrosion resistance in chloride environments; low-carbon variant of 316 for welded service.',
    verificationStatus: 'verified',
    primarySourceId: 'src-outokumpu-prodec',
    design: { yieldStrength: 200, tensileStrength: 500, elasticModulusGPa: 200, density: 8000, poissonsRatio: null, shearModulusGPa: null, hardnessHB: 215, thermalExpansion: 16.0 },
    properties: [
      { propertyKey: 'yield_strength', value: 200, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Solution annealed (+AT)', productForm: 'Hot rolled bar', sizeRange: 'd ≤ 160 mm', isDesignBasis: true, notes: 'Rp0.2 minimum to EN 10088-3 (manufacturer datasheet).' },
      { propertyKey: 'tensile_strength', valueMin: 500, valueMax: 700, unit: 'MPa', basis: 'range', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Solution annealed (+AT)', productForm: 'Hot rolled bar', isDesignBasis: true },
      { propertyKey: 'elongation', value: 40, unit: '%', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Solution annealed (+AT)', productForm: 'Hot rolled bar', sizeRange: 'd ≤ 160 mm (longitudinal)', isDesignBasis: true, notes: '30% for 160 < d ≤ 250 mm (transverse).' },
      { propertyKey: 'hardness_hb', value: 215, unit: 'HB', basis: 'maximum_specified', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Solution annealed (+AT)', productForm: 'Hot rolled bar', isDesignBasis: true, notes: 'HBW maximum.' },
      { propertyKey: 'yield_strength', value: 400, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Cold drawn bar', productForm: 'Cold drawn bar', sizeRange: 'd ≤ 10 mm', notes: 'Cold-drawn proof strength is diameter-dependent; do not apply to larger sections.' },
      { propertyKey: 'yield_strength', value: 380, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Cold drawn bar', productForm: 'Cold drawn bar', sizeRange: '10 < d ≤ 16 mm' },
      { propertyKey: 'yield_strength', value: 200, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Cold drawn bar', productForm: 'Cold drawn bar', sizeRange: '16 < d ≤ 40 mm' },
      { propertyKey: 'tensile_strength', valueMin: 600, valueMax: 930, unit: 'MPa', basis: 'range', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Cold drawn bar', sizeRange: 'd ≤ 10 mm' },
      { propertyKey: 'tensile_strength', valueMin: 580, valueMax: 930, unit: 'MPa', basis: 'range', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Cold drawn bar', sizeRange: '10 < d ≤ 16 mm' },
      { propertyKey: 'tensile_strength', valueMin: 500, valueMax: 830, unit: 'MPa', basis: 'range', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: 'Cold drawn bar', sizeRange: '16 < d ≤ 40 mm' },
      { propertyKey: 'elastic_modulus', value: 200, unit: 'GPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: '20°C', isDesignBasis: true, notes: 'Per EN 10088-1.' },
      { propertyKey: 'density', value: 8000, unit: 'kg/m3', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: '20°C', isDesignBasis: true, notes: '8.0 kg/dm³ per EN 10088-1.' },
      { propertyKey: 'thermal_expansion', value: 16.0, unit: 'um/mC', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: '20–100°C', isDesignBasis: true },
      { propertyKey: 'thermal_conductivity', value: 15, unit: 'W/mK', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: '20°C', isDesignBasis: true },
      { propertyKey: 'specific_heat', value: 500, unit: 'J/kgK', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-outokumpu-prodec', conditionLabel: '20°C', isDesignBasis: true },
    ],
  },
  {
    id: 'al-6061-t6',
    isoGroup: 'N',
    name: 'Aluminum 6061-T6',
    category: 'Aluminum Alloy',
    family: 'Aluminum Alloy',
    grade: '6061',
    designation: 'UNS A96061',
    standardDesignation: 'ASTM B211 / ASTM B221',
    specification: 'Manufacturer typical properties, rod & bar',
    condition: 'T6/T651 temper, rod & bar',
    heatTreatment: 'Solution heat treated and artificially aged (T6)',
    productForm: 'Rod & bar',
    temper: 'T6/T651',
    description: 'Precipitation-hardened aluminum alloy with good corrosion resistance and strength-to-weight ratio. Published strengths are manufacturer typical values, not guaranteed minima.',
    verificationStatus: 'unverified',
    primarySourceId: 'src-kaiser-6061-rodbar',
    reviseExisting: true,
    design: { yieldStrength: 276, tensileStrength: 310, elasticModulusGPa: 68.3, density: 2700, poissonsRatio: null, shearModulusGPa: null, hardnessHB: 95, thermalExpansion: null },
    properties: [
      { propertyKey: 'yield_strength', value: 276, unit: 'MPa', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: 'T6/T651', productForm: 'Rod & bar', isDesignBasis: true, notes: 'Manufacturer typical value — not an acceptance minimum; a verified PASS requires certified minimums or user-confirmed yield.' },
      { propertyKey: 'tensile_strength', value: 310, unit: 'MPa', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: 'T6/T651', isDesignBasis: true },
      { propertyKey: 'elongation', value: 17, unit: '%', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: 'T6/T651', isDesignBasis: true, notes: 'Elongation in 4D, 0.500 in dia. specimen.' },
      { propertyKey: 'hardness_hb', value: 95, unit: 'HB', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: 'T6/T651', isDesignBasis: true, notes: 'Brinell 500 kg, 10 mm.' },
      { propertyKey: 'shear_strength', value: 207, unit: 'MPa', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: 'T6/T651', isDesignBasis: true, notes: 'Ultimate shearing strength.' },
      { propertyKey: 'fatigue_strength', value: 97, unit: 'MPa', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: 'T6/T651', isDesignBasis: true, notes: 'R.R. Moore endurance limit, 5×10^8 reversed cycles.' },
      { propertyKey: 'elastic_modulus', value: 68.3, unit: 'GPa', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: 'T6/T651', isDesignBasis: true, notes: 'Average tension/compression modulus.' },
      { propertyKey: 'density', value: 2700, unit: 'kg/m3', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: '20°C', isDesignBasis: true, notes: 'Nominal density 2.70 Mg/m³.' },
      { propertyKey: 'specific_heat', value: 896, unit: 'J/kgK', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-kaiser-6061-rodbar', conditionLabel: '100°C', isDesignBasis: true },
    ],
  },
  {
    id: 'aisi-4340',
    isoGroup: 'P',
    name: 'AISI 4340 Steel',
    category: 'Alloy Steel',
    family: 'Alloy Steel',
    grade: 'AISI 4340',
    designation: 'UNS G43400',
    standardDesignation: 'ASTM A322 / AMS 6415',
    specification: 'ASM datasheet condition: oil quenched 800°C, tempered 540°C, 25 mm round',
    condition: 'Oil quenched 800°C, tempered 540°C, 25 mm round',
    heatTreatment: 'Oil quench 800°C, temper 540°C',
    productForm: 'Round bar, 25 mm',
    description: 'Nickel-chromium-molybdenum alloy steel with very high strength and toughness for heavy-duty shafts and gears. Datasheet values are typical for the stated section, not specification minima.',
    verificationStatus: 'unverified',
    primarySourceId: 'src-matweb-4340',
    reviseExisting: true,
    design: { yieldStrength: 1145, tensileStrength: 1207, elasticModulusGPa: 205, density: 7850, poissonsRatio: 0.29, shearModulusGPa: 80, hardnessHB: 352, thermalExpansion: 12.3 },
    properties: [
      { propertyKey: 'yield_strength', value: 1145, unit: 'MPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: 'Oil quenched 800°C, tempered 540°C', productForm: 'Round bar', sizeRange: '25 mm', isDesignBasis: true, notes: 'ASM datasheet typical value for 25 mm round — not a specification minimum; strength falls with section size and tempering temperature.' },
      { propertyKey: 'tensile_strength', value: 1207, unit: 'MPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: 'Oil quenched 800°C, tempered 540°C', sizeRange: '25 mm', isDesignBasis: true },
      { propertyKey: 'elongation', value: 14.2, unit: '%', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: 'Oil quenched 800°C, tempered 540°C', sizeRange: '25 mm', isDesignBasis: true },
      { propertyKey: 'hardness_hb', value: 352, unit: 'HB', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: 'Oil quenched 800°C, tempered 540°C', sizeRange: '25 mm', isDesignBasis: true },
      { propertyKey: 'hardness_hrc', value: 39, unit: 'HRC', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: 'Oil quenched 800°C, tempered 540°C', sizeRange: '25 mm', isDesignBasis: true, notes: 'Converted from Brinell hardness.' },
      { propertyKey: 'elastic_modulus', value: 205, unit: 'GPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: 'Room temperature', isDesignBasis: true, notes: 'Typical for steel.' },
      { propertyKey: 'density', value: 7850, unit: 'kg/m3', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: 'Room temperature', isDesignBasis: true, notes: '7.85 g/cc.' },
      { propertyKey: 'poissons_ratio', value: 0.29, unit: 'ratio', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', isDesignBasis: true, notes: 'Calculated value in datasheet.' },
      { propertyKey: 'shear_modulus', value: 80, unit: 'GPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', isDesignBasis: true, notes: 'Typical for steel.' },
      { propertyKey: 'thermal_expansion', value: 12.3, unit: 'um/mC', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', conditionLabel: '20–100°C', isDesignBasis: true, notes: 'Specimen oil hardened, 600°C temper.' },
      { propertyKey: 'specific_heat', value: 475, unit: 'J/kgK', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', isDesignBasis: true, notes: 'Typical 4000-series steel.' },
      { propertyKey: 'thermal_conductivity', value: 44.5, unit: 'W/mK', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-4340', isDesignBasis: true, notes: 'Typical steel.' },
    ],
  },
  {
    id: 'ci-a48-35',
    isoGroup: 'K',
    name: 'Gray Cast Iron ASTM A48 Class 35',
    category: 'Cast Iron',
    family: 'Cast Iron',
    grade: 'ASTM A48 Class 35',
    designation: 'UNS F12401',
    standardDesignation: 'ASTM A48/A48M Class 35',
    specification: 'ASTM A48/A48M gray iron castings, Class 35 (35 ksi min tensile)',
    condition: 'As-cast, separately cast test bar B (30.5 mm)',
    heatTreatment: 'As-cast',
    productForm: 'Gray iron castings',
    description: 'Flake-graphite gray cast iron classified by minimum tensile strength. Gray iron has no distinct yield point and ASTM A48 specifies no yield strength, so yield-based shaft safety factors cannot be computed for this material.',
    verificationStatus: 'verified',
    primarySourceId: 'src-astm-a48',
    design: { yieldStrength: null, tensileStrength: 241, elasticModulusGPa: 100, density: 7150, poissonsRatio: 0.29, shearModulusGPa: 40, hardnessHB: 212, thermalExpansion: null },
    properties: [
      { propertyKey: 'yield_strength', value: null, unit: 'MPa', basis: 'not_applicable', provenanceTier: 'verified', sourceId: 'src-astm-a48', conditionLabel: 'As-cast', isDesignBasis: true, notes: 'ASTM A48 classifies gray iron by minimum tensile strength and specifies no yield strength; gray iron exhibits no distinct yield point. A yield-based factor of safety must not be computed from an invented yield value.' },
      { propertyKey: 'tensile_strength', value: 241, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-astm-a48', conditionLabel: 'As-cast, separately cast test bar B', sizeRange: 'Test bar B (30.5 mm)', isDesignBasis: true, notes: '35 ksi (241 MPa) minimum tensile strength; class letter denotes test-bar size / wall-thickness applicability.' },
      { propertyKey: 'elastic_modulus', valueMin: 100, valueMax: 119, unit: 'GPa', basis: 'range', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', conditionLabel: 'As-cast test bars', isDesignBasis: true, notes: 'Database range for Class 35 test bars; design value uses the range minimum (conservative for stiffness). Gray iron modulus is stress-dependent.' },
      { propertyKey: 'density', value: 7150, unit: 'kg/m3', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', conditionLabel: 'As-cast', isDesignBasis: true, notes: 'Typical for gray cast iron (7.15 g/cc).' },
      { propertyKey: 'hardness_hb', value: 212, unit: 'HB', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', conditionLabel: 'As-cast test bars', isDesignBasis: true },
      { propertyKey: 'poissons_ratio', value: 0.29, unit: 'ratio', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', isDesignBasis: true, notes: 'Calculated value in datasheet.' },
      { propertyKey: 'shear_modulus', valueMin: 40, valueMax: 48, unit: 'GPa', basis: 'range', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', conditionLabel: 'As-cast test bars', isDesignBasis: true },
      { propertyKey: 'shear_strength', value: 334, unit: 'MPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', conditionLabel: 'As-cast test bars', isDesignBasis: true, notes: 'Torsional shear strength.' },
      { propertyKey: 'fatigue_strength', value: 110, unit: 'MPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', conditionLabel: 'As-cast test bars', isDesignBasis: true, notes: 'Reversed bending fatigue limit.' },
      { propertyKey: 'compressive_strength', value: 855, unit: 'MPa', basis: 'typical', provenanceTier: 'verified', sourceId: 'src-matweb-a48-35', conditionLabel: 'As-cast test bars', isDesignBasis: true, notes: 'Ultimate compressive strength.' },
    ],
  },
  {
    // Revises the legacy additional-seed record, which carried an invented
    // 170 MPa "yield strength" for gray iron. ASTM A48 specifies none.
    id: 'astm-a48-class30',
    isoGroup: 'K',
    name: 'Gray Cast Iron ASTM A48 Class 30',
    category: 'Cast Iron',
    family: 'Cast Iron',
    grade: 'ASTM A48 Class 30',
    designation: 'UNS F12101',
    standardDesignation: 'ASTM A48/A48M Class 30',
    specification: 'ASTM A48/A48M gray iron castings, Class 30 (30 ksi min tensile)',
    condition: 'As-cast, separately cast test bars',
    heatTreatment: 'As-cast',
    productForm: 'Gray iron castings',
    description: 'General-purpose flake-graphite gray cast iron classified by minimum tensile strength; high vibration damping for machine beds, housings and bearing brackets.',
    verificationStatus: 'verified',
    primarySourceId: 'src-astm-a48',
    reviseExisting: true,
    design: { yieldStrength: null, tensileStrength: 207, elasticModulusGPa: null, density: 7150, poissonsRatio: null, shearModulusGPa: null, hardnessHB: 174, thermalExpansion: 10.5 },
    properties: [
      { propertyKey: 'yield_strength', value: null, unit: 'MPa', basis: 'not_applicable', provenanceTier: 'verified', sourceId: 'src-astm-a48', conditionLabel: 'As-cast', isDesignBasis: true, notes: 'ASTM A48 classifies gray iron by minimum tensile strength and specifies no yield strength; the legacy 170 MPa catalog value was removed as unsourced.' },
      { propertyKey: 'tensile_strength', value: 207, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified', sourceId: 'src-astm-a48', conditionLabel: 'As-cast, separately cast test bars', isDesignBasis: true, notes: '30 ksi (207 MPa) minimum tensile strength.' },
      { propertyKey: 'hardness_hb', valueMin: 174, valueMax: 210, unit: 'HB', basis: 'range', provenanceTier: 'manufacturer', sourceId: 'src-amercast-a48-30', conditionLabel: 'As-cast', isDesignBasis: true },
      { propertyKey: 'density', value: 7150, unit: 'kg/m3', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-amercast-a48-30', conditionLabel: 'As-cast', isDesignBasis: true, notes: '7.15 g/cm³.' },
      { propertyKey: 'compressive_strength', value: 752, unit: 'MPa', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-amercast-a48-30', conditionLabel: 'As-cast', isDesignBasis: true, notes: '109 ksi typical compressive strength.' },
      { propertyKey: 'thermal_conductivity', value: 53, unit: 'W/mK', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-amercast-a48-30', conditionLabel: '100°C', temperatureC: 100, isDesignBasis: true, notes: '30 Btu/hr·ft·°F at 212°F (100°C); decreases with temperature.' },
      { propertyKey: 'specific_heat', value: 586, unit: 'J/kgK', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-amercast-a48-30', conditionLabel: '70°F', isDesignBasis: true },
      { propertyKey: 'thermal_expansion', value: 10.5, unit: 'um/mC', basis: 'typical', provenanceTier: 'manufacturer', sourceId: 'src-amercast-a48-30', conditionLabel: '68–212°F average', isDesignBasis: true },
    ],
  },
];

/** Canonical property keys with display metadata and SI units. */
export const MATERIAL_PROPERTY_DEFS: Array<{
  key: string;
  label: string;
  unit: string;
  group: 'mechanical' | 'physical';
  /** Lower-is-better properties for comparison trade-off text (no ranking scores). */
  lowerIsBetter?: boolean;
}> = [
  { key: 'yield_strength', label: 'Yield strength (Rp0.2)', unit: 'MPa', group: 'mechanical' },
  { key: 'tensile_strength', label: 'Ultimate tensile strength', unit: 'MPa', group: 'mechanical' },
  { key: 'elastic_modulus', label: 'Young\'s modulus', unit: 'GPa', group: 'mechanical' },
  { key: 'shear_modulus', label: 'Shear modulus', unit: 'GPa', group: 'mechanical' },
  { key: 'poissons_ratio', label: 'Poisson\'s ratio', unit: 'ratio', group: 'mechanical' },
  { key: 'hardness_hb', label: 'Hardness (Brinell)', unit: 'HB', group: 'mechanical' },
  { key: 'hardness_hrc', label: 'Hardness (Rockwell C)', unit: 'HRC', group: 'mechanical' },
  { key: 'hardness_hv', label: 'Hardness (Vickers)', unit: 'HV', group: 'mechanical' },
  { key: 'elongation', label: 'Elongation at break', unit: '%', group: 'mechanical' },
  { key: 'shear_strength', label: 'Shear strength', unit: 'MPa', group: 'mechanical' },
  { key: 'fatigue_strength', label: 'Fatigue strength', unit: 'MPa', group: 'mechanical' },
  { key: 'impact_strength', label: 'Impact strength (Charpy)', unit: 'J', group: 'mechanical' },
  { key: 'compressive_strength', label: 'Compressive strength', unit: 'MPa', group: 'mechanical' },
  { key: 'density', label: 'Density', unit: 'kg/m3', group: 'physical', lowerIsBetter: true },
  { key: 'thermal_conductivity', label: 'Thermal conductivity', unit: 'W/mK', group: 'physical' },
  { key: 'specific_heat', label: 'Specific heat capacity', unit: 'J/kgK', group: 'physical' },
  { key: 'thermal_expansion', label: 'Coefficient of thermal expansion', unit: 'um/mC', group: 'physical', lowerIsBetter: true },
  { key: 'max_operating_temp', label: 'Max operating temperature', unit: 'C', group: 'physical' },
];

/** Properties required for a yield-based shaft calculation. */
export const SHAFT_REQUIRED_PROPERTIES = ['yield_strength', 'elastic_modulus', 'density'] as const;

export function propertyDesignValue(p: { value?: number | null; valueMin?: number | null; valueMax?: number | null }): number | null {
  if (p.value !== undefined && p.value !== null && Number.isFinite(p.value)) return p.value;
  if (p.valueMin !== undefined && p.valueMin !== null && Number.isFinite(p.valueMin)) return p.valueMin;
  if (p.valueMax !== undefined && p.valueMax !== null && Number.isFinite(p.valueMax)) return p.valueMax;
  return null;
}

/** A yield property may support a verified PASS only as a sourced specified minimum. */
export function isPassEligibleYield(p: {
  basis: string;
  provenanceTier: string;
  sourceId?: string | null;
  value?: number | null;
  valueMin?: number | null;
}): boolean {
  const v = propertyDesignValue(p);
  return (
    v !== null &&
    v > 0 &&
    p.basis === 'minimum_specified' &&
    (p.provenanceTier === 'verified' || p.provenanceTier === 'manufacturer') &&
    Boolean(p.sourceId)
  );
}
