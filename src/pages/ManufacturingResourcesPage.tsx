import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  CheckCircle2,
  Coins,
  Cpu,
  Database,
  DollarSign,
  Edit3,
  Factory,
  Filter,
  Globe,
  History,
  Info,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { IsoMaterialGroup, Material } from '../types';
import {
  archiveCuttingToolApi,
  archiveMachineApi,
  archiveMaterialApi,
  convertCurrencyApi,
  createCuttingParameterApi,
  createCuttingToolApi,
  createMachineApi,
  createMaterialApi,
  createResourceSourceApi,
  fetchCountryPricingProfilesApi,
  fetchCuttingParametersApi,
  fetchCuttingToolByIdApi,
  fetchCuttingToolsApi,
  fetchExchangeRatesApi,
  fetchMachineByIdApi,
  fetchMachinesApi,
  fetchMaterialsApi,
  fetchManufacturingOperationsApi,
  fetchPricingRateHistoryApi,
  fetchPricingRatesApi,
  fetchResourceRevisionsApi,
  fetchResourceSourcesApi,
  fetchToolHoldersApi,
  formatMissingMetric,
  importPricingRatesApi,
  parsePricingCsvImport,
  upsertExchangeRateApi,
  upsertPricingRateApi,
  type CncMachineDTO,
  type CountryCode,
  type CountryPricingProfileDTO,
  type CurrencyConversionResultDTO,
  type CuttingParameterDTO,
  type CuttingToolDTO,
  type ExchangeRateDTO,
  type MachineCategory,
  type ManufacturingOperationDTO,
  type PricingRateDTO,
  type PricingRateHistoryDTO,
  type RateCategory,
  type ResourceRevisionDTO,
  type ResourceSourceDTO,
  type SourceType,
  type ToolHolderDTO,
} from '../services/resourceApi';

type ResourceTab = 'materials' | 'machines' | 'tools' | 'pricing' | 'sources';

const ISO_GROUPS: Array<{ code: 'All' | IsoMaterialGroup; label: string }> = [
  { code: 'All', label: 'All ISO' },
  { code: 'P', label: 'P · Steel' },
  { code: 'M', label: 'M · Stainless' },
  { code: 'K', label: 'K · Cast Iron' },
  { code: 'N', label: 'N · Non-Ferrous / Polymer' },
  { code: 'S', label: 'S · Superalloy / Ti' },
  { code: 'H', label: 'H · Hardened' },
];

const MACHINE_CATEGORIES: Array<{ code: 'All' | MachineCategory; label: string }> = [
  { code: 'All', label: 'All Machines' },
  { code: '2_AXIS_LATHE', label: '2-Axis Lathe' },
  { code: 'TURNING_CENTER', label: 'Turning Center' },
  { code: '3_AXIS_VMC', label: '3-Axis VMC' },
  { code: '3_AXIS_HMC', label: '3-Axis HMC' },
  { code: '4_AXIS_MC', label: '4-Axis MC' },
  { code: '5_AXIS_MC', label: '5-Axis MC' },
];

const TRUST_BADGE_MAP: Record<string, string> = {
  verified: 'bg-[#39866B]/15 text-[#39866B] border-[#39866B]/30',
  manufacturer_spec: 'bg-[#2563EB]/10 text-[#2563EB] border-[#2563EB]/30',
  standard_derived: 'bg-[#39866B]/15 text-[#39866B] border-[#39866B]/30',
  supplier_quotation: 'bg-[#0F766E]/10 text-[#0F766E] border-[#0F766E]/30',
  engineer_entered: 'bg-[#475569]/10 text-[#475569] dark:text-[#CBD5E1] border-[#64748B]/30',
  demonstration: 'bg-[#D97706]/15 text-[#B45309] dark:text-[#FBBF24] border-[#D97706]/30',
  unconfigured: 'bg-[#DC2626]/10 text-[#DC2626] dark:text-[#F87171] border-[#DC2626]/30',
  unverified: 'bg-[#D97706]/15 text-[#B45309] border-[#D97706]/30',
  expired: 'bg-[#DC2626]/10 text-[#DC2626] border-[#DC2626]/30',
  stale: 'bg-[#DC2626]/10 text-[#DC2626] border-[#DC2626]/30',
};

function StatusBadge({ status, label }: { status: string; label?: string }) {
  const cls = TRUST_BADGE_MAP[status] || 'bg-[#64748B]/10 text-[#64748B] border-[#64748B]/30';
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded-[4px] text-[10px] font-mono font-semibold uppercase border ${cls}`}>
      {label || status.replace(/_/g, ' ')}
    </span>
  );
}

function SpindleCurveChart({ points }: { points: NonNullable<CncMachineDTO['spindleCurve']> }) {
  const continuous = points.filter((p) => p.dutyRating === 'continuous').sort((a, b) => a.rpm - b.rpm);
  const peak = points.filter((p) => p.dutyRating === 'peak').sort((a, b) => a.rpm - b.rpm);
  const series = continuous.length > 0 ? continuous : points.slice().sort((a, b) => a.rpm - b.rpm);
  if (series.length === 0) {
    return (
      <div className="p-4 rounded-[8px] border border-dashed border-[#CBD5E1] dark:border-[#24344F] text-xs font-mono text-[#64748B]">
        Spindle power/torque curve points are not configured for this machine.
      </div>
    );
  }

  const maxRpm = Math.max(...points.map((p) => p.rpm), 1);
  const maxPower = Math.max(...points.map((p) => p.powerKw), 1);
  const maxTorque = Math.max(...points.map((p) => p.torqueNm), 1);
  const w = 520;
  const h = 190;
  const pad = { l: 44, r: 44, t: 16, b: 28 };
  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;

  const toX = (rpm: number) => pad.l + (rpm / maxRpm) * iw;
  const toYp = (kw: number) => pad.t + ih - (kw / maxPower) * ih;
  const toYt = (nm: number) => pad.t + ih - (nm / maxTorque) * ih;

  const powerPath = series.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.rpm).toFixed(1)},${toYp(p.powerKw).toFixed(1)}`).join(' ');
  const torquePath = series.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.rpm).toFixed(1)},${toYt(p.torqueNm).toFixed(1)}`).join(' ');
  const peakPowerPath =
    peak.length > 1
      ? peak.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.rpm).toFixed(1)},${toYp(p.powerKw).toFixed(1)}`).join(' ')
      : '';

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5 text-[#2563EB] font-semibold">
            <span className="w-3 h-0.5 bg-[#2563EB] inline-block" /> Power (kW, cont.)
          </span>
          <span className="flex items-center gap-1.5 text-[#D97706] font-semibold">
            <span className="w-3 h-0.5 bg-[#D97706] inline-block" /> Torque (N·m, cont.)
          </span>
          {peakPowerPath && (
            <span className="flex items-center gap-1.5 text-[#14B8A6] font-semibold">
              <span className="w-3 h-0.5 bg-[#14B8A6] inline-block border-b border-dashed" /> Peak Power (kW)
            </span>
          )}
        </div>
        <span className="text-[#64748B]">0 – {maxRpm} RPM</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-48 bg-[#F8FAFC] dark:bg-[#0B1220] rounded-[6px] border border-[#E2E8F0] dark:border-[#1E2D45]">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const y = pad.t + ih * (1 - f);
          return (
            <g key={f}>
              <line x1={pad.l} y1={y} x2={w - pad.r} y2={y} stroke="#CBD5E1" strokeOpacity="0.35" strokeDasharray="3,3" />
              <text x={pad.l - 6} y={y + 3} textAnchor="end" fontSize="9" fill="#2563EB" fontFamily="monospace">
                {(maxPower * f).toFixed(1)}
              </text>
              <text x={w - pad.r + 6} y={y + 3} textAnchor="start" fontSize="9" fill="#D97706" fontFamily="monospace">
                {Math.round(maxTorque * f)}
              </text>
            </g>
          );
        })}
        <path d={powerPath} fill="none" stroke="#2563EB" strokeWidth="2.2" />
        <path d={torquePath} fill="none" stroke="#D97706" strokeWidth="2.2" />
        {peakPowerPath && <path d={peakPowerPath} fill="none" stroke="#14B8A6" strokeWidth="1.6" strokeDasharray="4,3" />}
        {series.map((p) => (
          <g key={`${p.rpm}-${p.dutyRating}`}>
            <circle cx={toX(p.rpm)} cy={toYp(p.powerKw)} r="2.8" fill="#2563EB" />
            <circle cx={toX(p.rpm)} cy={toYt(p.torqueNm)} r="2.8" fill="#D97706" />
          </g>
        ))}
        <text x={pad.l} y={h - 6} fontSize="9" fill="#64748B" fontFamily="monospace">
          0 RPM
        </text>
        <text x={pad.l + iw / 2} y={h - 6} textAnchor="middle" fontSize="9" fill="#64748B" fontFamily="monospace">
          Spindle Speed (RPM)
        </text>
        <text x={w - pad.r} y={h - 6} textAnchor="end" fontSize="9" fill="#64748B" fontFamily="monospace">
          {maxRpm} RPM
        </text>
      </svg>
    </div>
  );
}

export default function ManufacturingResourcesPage() {
  const { authUser, allMaterials, refreshMaterials, selectMaterial, setActivePage } = useApp();

  const canWriteTechnical = Boolean(authUser && ['owner', 'administrator', 'engineer'].includes(authUser.role));
  const canWritePricing = Boolean(authUser && ['owner', 'administrator'].includes(authUser.role));

  const [activeTab, setActiveTab] = useState<ResourceTab>('materials');
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [globalSuccess, setGlobalSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // Materials state
  const [matSearch, setMatSearch] = useState('');
  const [matIsoFilter, setMatIsoFilter] = useState<'All' | IsoMaterialGroup>('All');
  const [matCatFilter, setMatCatFilter] = useState('All');
  const [showArchivedMats, setShowArchivedMats] = useState(false);
  const [materialsList, setMaterialsList] = useState<Material[]>(allMaterials);
  const [selectedMatId, setSelectedMatId] = useState<string>('aisi-4140');
  const [isMatModalOpen, setIsMatModalOpen] = useState(false);
  const [matForm, setMatForm] = useState({
    name: '',
    category: 'Alloy Steel',
    grade: '',
    standardDesignation: '',
    isoMaterialGroup: 'P' as IsoMaterialGroup,
    yieldStrength: '450',
    tensileStrength: '680',
    elasticModulus: '205',
    density: '7850',
    poissonsRatio: '',
    hardnessHB: '',
    thermalConductivityWmK: '',
    machinabilityRating: '',
    machinabilityMethod: 'AISI B1112 = 100%',
    kc11: '',
    description: '',
  });

  // Machines state
  const [machines, setMachines] = useState<CncMachineDTO[]>([]);
  const [machSearch, setMachSearch] = useState('');
  const [machCatFilter, setMachCatFilter] = useState<'All' | MachineCategory>('All');
  const [machMinPower, setMachMinPower] = useState('');
  const [showArchivedMachs, setShowArchivedMachs] = useState(false);
  const [selectedMachineDetail, setSelectedMachineDetail] = useState<CncMachineDTO | null>(null);
  const [isMachineModalOpen, setIsMachineModalOpen] = useState(false);
  const [machineForm, setMachineForm] = useState({
    manufacturer: '',
    model: '',
    machineCategory: '3_AXIS_VMC' as MachineCategory,
    controlledAxes: '3',
    controlSystem: 'FANUC 0i-MF',
    xTravelMm: '762',
    yTravelMm: '406',
    zTravelMm: '508',
    maxTurningDiameterMm: '',
    maxTurningLengthMm: '',
    spindleSpeedMinRpm: '50',
    spindleSpeedMaxRpm: '10000',
    maxSpindlePowerKw: '18.5',
    continuousSpindlePowerKw: '11.0',
    maxSpindleTorqueNm: '122',
    toolChangerCapacity: '24',
    workholding: 'Machining vise, T-slot table, Hydraulic fixture',
    coolant: 'Flood coolant, Air blast',
    description: '',
  });

  // Tools & Cutting Parameters state
  const [tools, setTools] = useState<CuttingToolDTO[]>([]);
  const [holders, setHolders] = useState<ToolHolderDTO[]>([]);
  const [operations, setOperations] = useState<ManufacturingOperationDTO[]>([]);
  const [cuttingParams, setCuttingParams] = useState<CuttingParameterDTO[]>([]);
  const [toolSearch, setToolSearch] = useState('');
  const [toolFamilyFilter, setToolFamilyFilter] = useState('All');
  const [toolIsoFilter, setToolIsoFilter] = useState<'All' | IsoMaterialGroup>('All');
  const [showArchivedTools, setShowArchivedTools] = useState(false);
  const [selectedToolDetail, setSelectedToolDetail] = useState<CuttingToolDTO | null>(null);
  const [isToolModalOpen, setIsToolModalOpen] = useState(false);
  const [isCutParamModalOpen, setIsCutParamModalOpen] = useState(false);
  const [cutParamFilterMat, setCutParamFilterMat] = useState('All');
  const [toolForm, setToolForm] = useState({
    manufacturer: '',
    model: '',
    toolFamily: 'milling' as 'turning' | 'milling' | 'drilling_holemaking',
    toolType: 'flat_end_mill',
    cuttingMaterial: 'Solid Micro-Grain Carbide',
    coating: 'AlTiN',
    diameterMm: '12',
    fluteCount: '4',
    cuttingLengthMm: '30',
    overallLengthMm: '75',
    noseRadiusMm: '',
    insertIsoDesignation: '',
    compatibleIsoGroups: 'P, M, K',
    recCuttingSpeedMinMMin: '120',
    recCuttingSpeedMaxMMin: '220',
    recFeedMin: '0.04',
    recFeedMax: '0.09',
  });
  const [cutParamForm, setCutParamForm] = useState({
    materialId: 'aisi-4140',
    toolId: '',
    operationId: '',
    machiningCondition: 'roughing' as 'roughing' | 'semi_finishing' | 'finishing',
    cuttingSpeedMMin: '160',
    feedValue: '0.06',
    depthOfCutMm: '2.0',
    widthOfCutMm: '6.0',
    recommendedCoolant: 'Flood emulsion coolant (8%)',
    notes: '',
  });

  // Pricing & FX state
  const [pricingProfiles, setPricingProfiles] = useState<CountryPricingProfileDTO[]>([]);
  const [selectedCountry, setSelectedCountry] = useState<CountryCode>('PK');
  const [pricingRates, setPricingRates] = useState<PricingRateDTO[]>([]);
  const [rateCatFilter, setRateCatFilter] = useState('All');
  const [editingRate, setEditingRate] = useState<PricingRateDTO | null>(null);
  const [editRateForm, setEditRateForm] = useState({
    amount: '',
    supplier: '',
    effectiveDate: new Date().toISOString().slice(0, 10),
    expiryDate: '',
    isDemonstration: false,
    sourceType: 'supplier_quotation' as SourceType,
    changeReason: '',
    notes: '',
  });
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [csvImportText, setCsvImportText] = useState(
    '# rateCategory,itemKey,itemLabel,amount,unit,notes\nmaterial,mat-aisi-4140,AISI 4140 Alloy Steel Bar,650,kg,Local supplier quote\nlabor_operator,labor-cnc-operator,CNC Machinist Operator Rate,850,hr,Shift weighted rate\nelectricity,utility-industrial-kwh,Industrial Grid Electricity,48,kWh,Industrial tariff B2'
  );
  const [csvSupplier, setCsvSupplier] = useState('');
  const [csvIsDemo, setCsvIsDemo] = useState(false);
  const [rateHistoryModal, setRateHistoryModal] = useState<{ rate: PricingRateDTO; history: PricingRateHistoryDTO[] } | null>(null);
  const [exchangeRates, setExchangeRates] = useState<ExchangeRateDTO[]>([]);
  const [fxForm, setFxForm] = useState({
    fromCurrency: 'USD',
    toCurrency: 'PKR',
    rate: '',
    effectiveDate: new Date().toISOString().slice(0, 10),
    verificationStatus: 'verified' as 'verified' | 'unverified' | 'stale',
  });
  const [fxTestForm, setFxTestForm] = useState({ amount: '100', fromCurrency: 'USD', toCurrency: 'PKR' });
  const [fxTestResult, setFxTestResult] = useState<CurrencyConversionResultDTO | null>(null);

  // Sources & Revisions state
  const [sources, setSources] = useState<ResourceSourceDTO[]>([]);
  const [isSourceModalOpen, setIsSourceModalOpen] = useState(false);
  const [sourceForm, setSourceForm] = useState({
    sourceName: '',
    sourceType: 'manufacturer_spec' as SourceType,
    referenceUrl: '',
    documentId: '',
    publicationDate: '',
    conditions: '',
    notes: '',
  });
  const [revisionEntity, setRevisionEntity] = useState<{ entityType: string; entityId: string; label: string } | null>(null);
  const [revisions, setRevisions] = useState<ResourceRevisionDTO[]>([]);

  const selectedMachineIdRef = useRef<string | null>(null);
  const selectedToolIdRef = useRef<string | null>(null);

  const loadMaterialsData = useCallback(async () => {
    const mats = await fetchMaterialsApi({ includeArchived: showArchivedMats });
    setMaterialsList(mats);
  }, [showArchivedMats]);

  const loadMachinesData = useCallback(async () => {
    const list = await fetchMachinesApi({ includeArchived: showArchivedMachs });
    setMachines(list);
    const currentId = selectedMachineIdRef.current;
    const targetId = currentId && list.some((m) => m.id === currentId) ? currentId : list[0]?.id;
    if (targetId) {
      selectedMachineIdRef.current = targetId;
      const full = await fetchMachineByIdApi(targetId, showArchivedMachs);
      setSelectedMachineDetail(full);
    } else {
      setSelectedMachineDetail(null);
    }
  }, [showArchivedMachs]);

  const loadToolsAndParams = useCallback(async () => {
    const [toolList, holderList, opList, paramList] = await Promise.all([
      fetchCuttingToolsApi({ includeArchived: showArchivedTools }),
      fetchToolHoldersApi(),
      fetchManufacturingOperationsApi(),
      fetchCuttingParametersApi(),
    ]);
    setTools(toolList);
    setHolders(holderList);
    setOperations(opList);
    setCuttingParams(paramList);
    const currentToolId = selectedToolIdRef.current;
    const targetToolId = currentToolId && toolList.some((t) => t.id === currentToolId) ? currentToolId : toolList[0]?.id;
    if (targetToolId) {
      selectedToolIdRef.current = targetToolId;
      const fullTool = await fetchCuttingToolByIdApi(targetToolId);
      setSelectedToolDetail(fullTool);
    }
    if (toolList.length > 0) {
      setCutParamForm((p) => (p.toolId ? p : { ...p, toolId: toolList[0].id }));
    }
    if (opList.length > 0) {
      setCutParamForm((p) => (p.operationId ? p : { ...p, operationId: opList[0].id }));
    }
  }, [showArchivedTools]);

  const loadPricingData = useCallback(async () => {
    const [profiles, rates, fx] = await Promise.all([
      fetchCountryPricingProfilesApi(),
      fetchPricingRatesApi({ countryCode: selectedCountry }),
      fetchExchangeRatesApi(),
    ]);
    setPricingProfiles(profiles);
    setPricingRates(rates);
    setExchangeRates(fx);
  }, [selectedCountry]);

  const loadSourcesData = useCallback(async () => {
    const list = await fetchResourceSourcesApi();
    setSources(list);
  }, []);

  const refreshActiveTab = useCallback(async () => {
    setIsLoading(true);
    setGlobalError(null);
    try {
      if (activeTab === 'materials') await loadMaterialsData();
      if (activeTab === 'machines') await loadMachinesData();
      if (activeTab === 'tools') await loadToolsAndParams();
      if (activeTab === 'pricing') await loadPricingData();
      if (activeTab === 'sources') await loadSourcesData();
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to load resource data');
    } finally {
      setIsLoading(false);
    }
  }, [activeTab, loadMaterialsData, loadMachinesData, loadToolsAndParams, loadPricingData, loadSourcesData]);

  useEffect(() => {
    refreshActiveTab();
  }, [refreshActiveTab]);

  // Derived filtered lists
  const materialCategories = useMemo(() => {
    const cats = new Set<string>(['All']);
    materialsList.forEach((m) => cats.add(m.category));
    return Array.from(cats);
  }, [materialsList]);

  const filteredMaterials = useMemo(() => {
    const q = matSearch.trim().toLowerCase();
    return materialsList.filter((m) => {
      if (matIsoFilter !== 'All' && m.isoMaterialGroup !== matIsoFilter) return false;
      if (matCatFilter !== 'All' && m.category !== matCatFilter) return false;
      if (q) {
        const hay = `${m.name} ${m.grade || ''} ${m.designation || ''} ${m.standardDesignation || ''} ${m.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [materialsList, matIsoFilter, matCatFilter, matSearch]);

  const selectedMaterialDetail = useMemo(
    () => materialsList.find((m) => m.id === selectedMatId) || filteredMaterials[0] || materialsList[0] || null,
    [materialsList, filteredMaterials, selectedMatId]
  );

  const filteredMachines = useMemo(() => {
    const q = machSearch.trim().toLowerCase();
    const minP = machMinPower ? Number(machMinPower) : 0;
    return machines.filter((m) => {
      if (machCatFilter !== 'All' && m.machineCategory !== machCatFilter) return false;
      if (minP > 0 && m.maxSpindlePowerKw < minP) return false;
      if (q) {
        const hay = `${m.manufacturer} ${m.model} ${m.controlSystem || ''} ${m.description || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [machines, machCatFilter, machMinPower, machSearch]);

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return tools.filter((t) => {
      if (toolFamilyFilter !== 'All' && t.toolFamily !== toolFamilyFilter) return false;
      if (toolIsoFilter !== 'All' && !t.compatibleIsoGroups.includes(toolIsoFilter)) return false;
      if (q) {
        const hay = `${t.manufacturer} ${t.model} ${t.insertIsoDesignation || ''} ${t.cuttingMaterial} ${t.coating || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tools, toolFamilyFilter, toolIsoFilter, toolSearch]);

  const filteredCuttingParams = useMemo(() => {
    if (cutParamFilterMat === 'All') return cuttingParams;
    return cuttingParams.filter((p) => p.materialId === cutParamFilterMat);
  }, [cuttingParams, cutParamFilterMat]);

  const selectedProfile = useMemo(
    () => pricingProfiles.find((p) => p.countryCode === selectedCountry) || pricingProfiles[0] || null,
    [pricingProfiles, selectedCountry]
  );

  const filteredRates = useMemo(() => {
    if (rateCatFilter === 'All') return pricingRates;
    return pricingRates.filter((r) => r.rateCategory === rateCatFilter);
  }, [pricingRates, rateCatFilter]);

  const openRevisionsModal = async (entityType: string, entityId: string, label: string) => {
    setGlobalError(null);
    try {
      const revs = await fetchResourceRevisionsApi(entityType, entityId);
      setRevisions(revs);
      setRevisionEntity({ entityType, entityId, label });
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to load revision history');
    }
  };

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleCreateMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    try {
      const created = await createMaterialApi({
        name: matForm.name,
        category: matForm.category,
        grade: matForm.grade || null,
        standardDesignation: matForm.standardDesignation || null,
        specification: matForm.standardDesignation || 'Engineer Specification',
        isoMaterialGroup: matForm.isoMaterialGroup,
        yieldStrength: Number(matForm.yieldStrength),
        tensileStrength: Number(matForm.tensileStrength),
        elasticModulus: Number(matForm.elasticModulus),
        density: Number(matForm.density),
        poissonsRatio: matForm.poissonsRatio ? Number(matForm.poissonsRatio) : null,
        hardnessHB: matForm.hardnessHB ? Number(matForm.hardnessHB) : null,
        thermalConductivityWmK: matForm.thermalConductivityWmK ? Number(matForm.thermalConductivityWmK) : null,
        machinabilityRating: matForm.machinabilityRating ? Number(matForm.machinabilityRating) : null,
        machinabilityMethod: matForm.machinabilityMethod || null,
        description: matForm.description || 'Workspace engineering material',
        machiningProfile: matForm.kc11
          ? {
              isoGroup: matForm.isoMaterialGroup,
              conditionLabel: 'Default Condition',
              specificCuttingForceKc11Nmm2: Number(matForm.kc11),
              machinabilityIndex: matForm.machinabilityRating ? Number(matForm.machinabilityRating) : null,
              machinabilityReferenceMethod: matForm.machinabilityMethod || null,
            }
          : null,
      });
      await loadMaterialsData();
      await refreshMaterials();
      setSelectedMatId(created.id);
      setIsMatModalOpen(false);
      setGlobalSuccess(`Saved material "${created.name}" to database.`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to save material');
    }
  };

  const handleArchiveMaterial = async (mat: Material) => {
    setGlobalError(null);
    try {
      await archiveMaterialApi(mat.id, !mat.isArchived);
      await loadMaterialsData();
      await refreshMaterials();
      setGlobalSuccess(`${mat.isArchived ? 'Restored' : 'Archived'} material "${mat.name}".`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to update material archive status');
    }
  };

  const handleCreateMachine = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    try {
      const minRpm = Number(machineForm.spindleSpeedMinRpm);
      const maxRpm = Number(machineForm.spindleSpeedMaxRpm);
      const peakKw = Number(machineForm.maxSpindlePowerKw);
      const contKw = machineForm.continuousSpindlePowerKw ? Number(machineForm.continuousSpindlePowerKw) : peakKw;
      const peakNm = Number(machineForm.maxSpindleTorqueNm);
      const created = await createMachineApi({
        manufacturer: machineForm.manufacturer,
        model: machineForm.model,
        machineCategory: machineForm.machineCategory,
        controlledAxes: Number(machineForm.controlledAxes),
        controlSystem: machineForm.controlSystem || null,
        xTravelMm: machineForm.xTravelMm ? Number(machineForm.xTravelMm) : null,
        yTravelMm: machineForm.yTravelMm ? Number(machineForm.yTravelMm) : null,
        zTravelMm: machineForm.zTravelMm ? Number(machineForm.zTravelMm) : null,
        maxTurningDiameterMm: machineForm.maxTurningDiameterMm ? Number(machineForm.maxTurningDiameterMm) : null,
        maxTurningLengthMm: machineForm.maxTurningLengthMm ? Number(machineForm.maxTurningLengthMm) : null,
        spindleSpeedMinRpm: minRpm,
        spindleSpeedMaxRpm: maxRpm,
        maxSpindlePowerKw: peakKw,
        continuousSpindlePowerKw: contKw,
        maxSpindleTorqueNm: peakNm,
        toolChangerCapacity: Number(machineForm.toolChangerCapacity || 1),
        workholdingCompatibility: machineForm.workholding.split(',').map((s) => s.trim()).filter(Boolean),
        coolantSystems: machineForm.coolant.split(',').map((s) => s.trim()).filter(Boolean),
        description: machineForm.description || null,
        spindleCurve: [
          { rpm: minRpm, powerKw: 0.5, torqueNm: peakNm, dutyRating: 'continuous' },
          { rpm: Math.round((minRpm + maxRpm) * 0.2), powerKw: contKw, torqueNm: peakNm, dutyRating: 'continuous' },
          { rpm: maxRpm, powerKw: contKw, torqueNm: Math.round((contKw * 9550) / Math.max(maxRpm, 1)), dutyRating: 'continuous' },
        ],
      });
      await loadMachinesData();
      setSelectedMachineDetail(created);
      setIsMachineModalOpen(false);
      setGlobalSuccess(`Added CNC machine "${created.manufacturer} ${created.model}".`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to add CNC machine');
    }
  };

  const handleArchiveMachine = async (mach: CncMachineDTO) => {
    setGlobalError(null);
    try {
      await archiveMachineApi(mach.id, !mach.isArchived);
      await loadMachinesData();
      setGlobalSuccess(`${mach.isArchived ? 'Restored' : 'Archived'} CNC machine "${mach.manufacturer} ${mach.model}".`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to archive CNC machine');
    }
  };

  const handleCreateTool = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    try {
      const feedUnit = toolForm.toolFamily === 'milling' ? 'mm/tooth' : 'mm/rev';
      const created = await createCuttingToolApi({
        manufacturer: toolForm.manufacturer,
        model: toolForm.model,
        toolFamily: toolForm.toolFamily,
        toolType: toolForm.toolType,
        cuttingMaterial: toolForm.cuttingMaterial,
        coating: toolForm.coating || null,
        diameterMm: Number(toolForm.diameterMm),
        fluteCount: toolForm.fluteCount ? Number(toolForm.fluteCount) : null,
        cuttingLengthMm: toolForm.cuttingLengthMm ? Number(toolForm.cuttingLengthMm) : null,
        overallLengthMm: toolForm.overallLengthMm ? Number(toolForm.overallLengthMm) : null,
        noseRadiusMm: toolForm.noseRadiusMm ? Number(toolForm.noseRadiusMm) : null,
        insertIsoDesignation: toolForm.insertIsoDesignation || null,
        compatibleIsoGroups: toolForm.compatibleIsoGroups
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter((s) => ['P', 'M', 'K', 'N', 'S', 'H'].includes(s)),
        recCuttingSpeedMinMMin: toolForm.recCuttingSpeedMinMMin ? Number(toolForm.recCuttingSpeedMinMMin) : null,
        recCuttingSpeedMaxMMin: toolForm.recCuttingSpeedMaxMMin ? Number(toolForm.recCuttingSpeedMaxMMin) : null,
        recFeedMin: toolForm.recFeedMin ? Number(toolForm.recFeedMin) : null,
        recFeedMax: toolForm.recFeedMax ? Number(toolForm.recFeedMax) : null,
        feedUnit,
      });
      await loadToolsAndParams();
      setSelectedToolDetail(created);
      setIsToolModalOpen(false);
      setGlobalSuccess(`Added cutting tool "${created.manufacturer} ${created.model}".`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to add cutting tool');
    }
  };

  const handleCreateCuttingParam = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    try {
      const op = operations.find((o) => o.id === cutParamForm.operationId);
      const isMillingFeed = op?.feedUnit === 'mm/tooth';
      const feedNum = Number(cutParamForm.feedValue);
      await createCuttingParameterApi({
        materialId: cutParamForm.materialId,
        toolId: cutParamForm.toolId,
        operationId: cutParamForm.operationId,
        machiningCondition: cutParamForm.machiningCondition,
        cuttingSpeedMMin: Number(cutParamForm.cuttingSpeedMMin),
        feedPerRevMm: isMillingFeed ? null : feedNum,
        feedPerToothMm: isMillingFeed ? feedNum : null,
        depthOfCutMm: Number(cutParamForm.depthOfCutMm),
        widthOfCutMm: cutParamForm.widthOfCutMm ? Number(cutParamForm.widthOfCutMm) : null,
        recommendedCoolant: cutParamForm.recommendedCoolant || null,
        notes: cutParamForm.notes || null,
      });
      await loadToolsAndParams();
      setIsCutParamModalOpen(false);
      setGlobalSuccess('Saved cutting parameter recommendation with explicit feed unit.');
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to create cutting parameter');
    }
  };

  const handleSavePricingRate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRate) return;
    setGlobalError(null);
    try {
      const parsedAmount = editRateForm.amount.trim() === '' ? null : Number(editRateForm.amount);
      await upsertPricingRateApi({
        id: editingRate.id,
        profileId: editingRate.profileId,
        countryCode: editingRate.countryCode,
        rateCategory: editingRate.rateCategory,
        itemKey: editingRate.itemKey,
        itemLabel: editingRate.itemLabel,
        amount: parsedAmount,
        currency: editingRate.currency,
        unit: editingRate.unit,
        supplier: editRateForm.supplier || null,
        effectiveDate: editRateForm.effectiveDate || null,
        expiryDate: editRateForm.expiryDate || null,
        isDemonstration: editRateForm.isDemonstration,
        sourceType: editRateForm.isDemonstration ? 'demonstration' : editRateForm.sourceType,
        changeReason: editRateForm.changeReason || 'Updated regional shop/material rate',
        notes: editRateForm.notes || null,
      });
      await loadPricingData();
      setEditingRate(null);
      setGlobalSuccess(`Updated rate "${editingRate.itemLabel}" (${editingRate.countryCode}) and logged history.`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to update pricing rate');
    }
  };

  const handleImportCsvPricing = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    const parsed = parsePricingCsvImport(csvImportText);
    if (parsed.errors.length > 0) {
      setGlobalError(parsed.errors.join(' | '));
      return;
    }
    try {
      const res = await importPricingRatesApi({
        countryCode: selectedCountry,
        supplier: csvSupplier || undefined,
        effectiveDate: new Date().toISOString().slice(0, 10),
        isDemonstration: csvIsDemo,
        sourceType: csvIsDemo ? 'demonstration' : 'supplier_quotation',
        changeReason: csvIsDemo ? 'Bulk demonstration rate import' : 'Bulk supplier pricing import',
        items: parsed.items,
      });
      await loadPricingData();
      setIsImportModalOpen(false);
      setGlobalSuccess(`Imported ${res.importedCount} rates for ${res.countryCode}.`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to import pricing batch');
    }
  };

  const handleSaveFxRate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    try {
      await upsertExchangeRateApi({
        fromCurrency: fxForm.fromCurrency,
        toCurrency: fxForm.toCurrency,
        rate: fxForm.rate.trim() === '' ? null : Number(fxForm.rate),
        effectiveDate: fxForm.effectiveDate,
        verificationStatus: fxForm.verificationStatus,
      });
      await loadPricingData();
      setGlobalSuccess(`Saved FX pair ${fxForm.fromCurrency.toUpperCase()} -> ${fxForm.toCurrency.toUpperCase()}.`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to save exchange rate');
    }
  };

  const handleTestFxConvert = async () => {
    setGlobalError(null);
    try {
      const res = await convertCurrencyApi(
        Number(fxTestForm.amount || 0),
        fxTestForm.fromCurrency,
        fxTestForm.toCurrency
      );
      setFxTestResult(res);
    } catch (err: any) {
      setGlobalError(err?.message || 'Conversion lookup failed');
    }
  };

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    try {
      const created = await createResourceSourceApi({
        sourceName: sourceForm.sourceName,
        sourceType: sourceForm.sourceType,
        referenceUrl: sourceForm.referenceUrl || undefined,
        documentId: sourceForm.documentId || undefined,
        publicationDate: sourceForm.publicationDate || undefined,
        conditions: sourceForm.conditions || undefined,
        notes: sourceForm.notes || undefined,
      });
      await loadSourcesData();
      setIsSourceModalOpen(false);
      setGlobalSuccess(`Registered provenance source "${created.sourceName}".`);
    } catch (err: any) {
      setGlobalError(err?.message || 'Failed to create resource source');
    }
  };

  const tabs: Array<{ id: ResourceTab; label: string; icon: React.ComponentType<{ size?: number | string }> }> = [
    { id: 'materials', label: 'Materials & Machining', icon: Layers },
    { id: 'machines', label: 'CNC Machines', icon: Cpu },
    { id: 'tools', label: 'Cutting Tools & Parameters', icon: Wrench },
    { id: 'pricing', label: 'Regional Pricing & FX', icon: DollarSign },
    { id: 'sources', label: 'Provenance & Audit', icon: Database },
  ];

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5 animate-fade-in text-[#172033] dark:text-[#F0F4FA] max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#1E2D45]">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-mono uppercase tracking-wider text-[#2563EB] font-bold">
              Phase 2 · Centralized Industrial Resource Engine
            </span>
            <StatusBadge status="verified" label="SQLite v8" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight font-display">
            Manufacturing Intelligence Database
          </h1>
          <p className="text-xs text-[#64748B] mt-1">
            Provenance-backed materials, CNC machine kinematics & spindle curves, cutting tools, reference parameters, and regional cost rates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={refreshActiveTab}
            className="px-3 py-1.5 rounded-[8px] border border-[#D9DFED] dark:border-[#24344F] bg-white dark:bg-[#101A2B] text-xs font-mono flex items-center gap-1.5 hover:bg-[#F8FAFC]"
          >
            <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} /> Refresh
          </button>
          <div className="px-2.5 py-1.5 rounded-[8px] bg-[#EEF2FF] dark:bg-[#17233B] text-[11px] font-mono text-[#2563EB] border border-[#2563EB]/20">
            Role: <span className="font-bold uppercase">{authUser?.role || 'viewer'}</span>
          </div>
        </div>
      </div>

      {/* Notifications */}
      {globalError && (
        <div className="p-3 rounded-[8px] bg-[#FEF2F2] dark:bg-[#2B1418] border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs text-[#B91C1C] dark:text-[#FCA5A5] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-mono">
            <ShieldAlert size={15} /> {globalError}
          </div>
          <button onClick={() => setGlobalError(null)}><X size={14} /></button>
        </div>
      )}
      {globalSuccess && (
        <div className="p-3 rounded-[8px] bg-[#ECFDF5] dark:bg-[#0F2A22] border border-[#6EE7B7] dark:border-[#065F46] text-xs text-[#047857] dark:text-[#6EE7B7] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-mono">
            <CheckCircle2 size={15} /> {globalSuccess}
          </div>
          <button onClick={() => setGlobalSuccess(null)}><X size={14} /></button>
        </div>
      )}

      {/* Main Resource Domain Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 rounded-[8px] text-xs font-semibold flex items-center gap-2 shrink-0 transition-colors ${
                active
                  ? 'bg-[#2563EB] text-white shadow-sm'
                  : 'bg-white dark:bg-[#101A2B] text-[#64748B] hover:text-[#172033] dark:hover:text-white border border-[#E2E8F0] dark:border-[#1E2D45]'
              }`}
            >
              <Icon size={14} /> {tab.label}
            </button>
          );
        })}
      </div>

      {/* ═══════════════ TAB 1: MATERIALS ═══════════════ */}
      {activeTab === 'materials' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#101A2B] p-3 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45]">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative min-w-[220px] flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                <input
                  value={matSearch}
                  onChange={(e) => setMatSearch(e.target.value)}
                  placeholder="Search material, grade, UNS, standard..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
                />
              </div>
              <select
                value={matIsoFilter}
                onChange={(e) => setMatIsoFilter(e.target.value as any)}
                className="px-2.5 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
              >
                {ISO_GROUPS.map((g) => (
                  <option key={g.code} value={g.code}>{g.label}</option>
                ))}
              </select>
              <select
                value={matCatFilter}
                onChange={(e) => setMatCatFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
              >
                {materialCategories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <label className="flex items-center gap-1.5 text-xs font-mono text-[#64748B] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showArchivedMats}
                  onChange={(e) => setShowArchivedMats(e.target.checked)}
                />
                Archived
              </label>
            </div>
            {canWriteTechnical && (
              <button
                onClick={() => setIsMatModalOpen(true)}
                className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#1D4ED8]"
              >
                <Plus size={14} /> Add Custom Material
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] overflow-hidden">
              <div className="overflow-x-auto max-h-[520px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-[#F8FAFC] dark:bg-[#162236] border-b border-[#E2E8F0] dark:border-[#1E2D45] text-[10px] font-mono uppercase text-[#64748B]">
                    <tr>
                      <th className="py-2.5 px-3">Material / Spec</th>
                      <th className="py-2.5 px-3">ISO</th>
                      <th className="py-2.5 px-3">S_y / S_u</th>
                      <th className="py-2.5 px-3">Hardness</th>
                      <th className="py-2.5 px-3">k_th</th>
                      <th className="py-2.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
                    {filteredMaterials.map((m) => {
                      const active = selectedMaterialDetail?.id === m.id;
                      return (
                        <tr
                          key={m.id}
                          onClick={() => setSelectedMatId(m.id)}
                          className={`cursor-pointer transition-colors ${
                            active ? 'bg-[#2563EB]/10' : 'hover:bg-[#F8FAFC] dark:hover:bg-[#162236]'
                          }`}
                        >
                          <td className="py-2.5 px-3">
                            <div className="font-mono font-bold flex items-center gap-1.5">
                              {m.name}
                              {m.resourceOrigin === 'user' && (
                                <span className="text-[9px] px-1 py-0.2 rounded bg-[#7C3AED]/15 text-[#7C3AED] uppercase">Custom</span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-[#64748B]">
                              {m.category} · {m.standardDesignation || m.specification || m.designation || 'No spec'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono font-bold">
                            {m.isoMaterialGroup || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono">
                            {m.yieldStrength} / {m.tensileStrength} MPa
                          </td>
                          <td className="py-2.5 px-3 font-mono">
                            {m.hardnessHRC ? `${m.hardnessHRC} HRC` : m.hardnessHB ? `${m.hardnessHB} HB` : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono">
                            {m.thermalConductivityWmK != null ? `${m.thermalConductivityWmK} W/m·K` : '—'}
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusBadge status={m.isArchived ? 'archived' : m.verificationStatus || 'verified'} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {selectedMaterialDetail && (
              <div className="lg:col-span-5 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      {selectedMaterialDetail.isoMaterialGroup && (
                        <span className="px-1.5 py-0.5 rounded bg-[#2563EB] text-white text-[10px] font-mono font-bold">
                          ISO {selectedMaterialDetail.isoMaterialGroup}
                        </span>
                      )}
                      <StatusBadge status={selectedMaterialDetail.verificationStatus || 'verified'} />
                    </div>
                    <h3 className="text-base font-bold font-mono">{selectedMaterialDetail.name}</h3>
                    <p className="text-[11px] font-mono text-[#64748B]">
                      {selectedMaterialDetail.standardDesignation || selectedMaterialDetail.specification || 'Standard not specified'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => openRevisionsModal('material', selectedMaterialDetail.id, selectedMaterialDetail.name)}
                      className="p-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F] text-xs hover:bg-[#F8FAFC]"
                      title="Revision History"
                    >
                      <History size={14} />
                    </button>
                    {selectedMaterialDetail.resourceOrigin === 'user' && canWriteTechnical && (
                      <button
                        onClick={() => handleArchiveMaterial(selectedMaterialDetail)}
                        className="p-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F] text-xs hover:bg-[#FEF2F2] text-[#D97706]"
                        title={selectedMaterialDetail.isArchived ? 'Restore Material' : 'Archive Material'}
                      >
                        <Archive size={14} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Elastic Modulus / Poisson</span>
                    <span className="font-bold">
                      {selectedMaterialDetail.elasticModulus} GPa · ν={selectedMaterialDetail.poissonsRatio ?? 'Not specified'}
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Density / Max Temp</span>
                    <span className="font-bold">
                      {selectedMaterialDetail.density} kg/m³ · {formatMissingMetric(selectedMaterialDetail.maxOperatingTempC, '°C', 0)}
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Thermal Cond. / c_p</span>
                    <span className="font-bold">
                      {formatMissingMetric(selectedMaterialDetail.thermalConductivityWmK, 'W/m·K', 1)} · {formatMissingMetric(selectedMaterialDetail.specificHeatJKgK, 'J/kg·K', 0)}
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Machinability Index</span>
                    <span className="font-bold">
                      {selectedMaterialDetail.machinabilityRating ?? selectedMaterialDetail.machinabilityPercent ?? 'Not specified'}
                      {(selectedMaterialDetail.machinabilityRating ?? selectedMaterialDetail.machinabilityPercent) != null ? '%' : ''}
                    </span>
                    <span className="text-[10px] text-[#64748B] block truncate">
                      {selectedMaterialDetail.machinabilityMethod || 'No reference method'}
                    </span>
                  </div>
                </div>

                {selectedMaterialDetail.machiningProfiles && selectedMaterialDetail.machiningProfiles.length > 0 ? (
                  <div className="space-y-2 border-t border-[#E2E8F0] dark:border-[#1E2D45] pt-3">
                    <div className="text-[10px] font-mono uppercase font-bold text-[#2563EB]">
                      Machining & Kienzle Specific Cutting Force Profiles
                    </div>
                    {selectedMaterialDetail.machiningProfiles.map((prof) => (
                      <div key={prof.id} className="p-2.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-[11px] font-mono space-y-1">
                        <div className="flex justify-between font-bold">
                          <span>{prof.conditionLabel}</span>
                          <span>k_c1.1: {prof.specificCuttingForceKc11Nmm2 ?? 'N/A'} N/mm² (m_c={prof.kcMcExponent ?? 'N/A'})</span>
                        </div>
                        <div className="text-[#64748B]">
                          Vc: {prof.recCuttingSpeedMinMMin ?? '—'}–{prof.recCuttingSpeedMaxMMin ?? '—'} m/min · f: {prof.recFeedMinMmRev ?? '—'}–{prof.recFeedMaxMmRev ?? '—'} mm/rev · ap: {prof.recDocMinMm ?? '—'}–{prof.recDocMaxMm ?? '—'} mm
                        </div>
                        {prof.specificCuttingForceConditions && (
                          <div className="text-[10px] text-[#64748B]">Conditions: {prof.specificCuttingForceConditions}</div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] font-mono text-[#64748B] p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    No Kienzle specific cutting force profile entered — missing machining values remain explicitly unspecified.
                  </div>
                )}

                <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45] text-[11px] font-mono">
                  <span className="text-[#64748B] truncate max-w-[230px]">
                    Source: {selectedMaterialDetail.source?.sourceName || selectedMaterialDetail.sourceCitation || 'Engineer / Local Entry'}
                  </span>
                  <button
                    onClick={() => {
                      selectMaterial(selectedMaterialDetail.id);
                      setActivePage('workspace');
                    }}
                    className="text-[#2563EB] font-bold hover:underline shrink-0"
                  >
                    Use in CAD Workspace →
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════ TAB 2: CNC MACHINES ═══════════════ */}
      {activeTab === 'machines' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#101A2B] p-3 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45]">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative min-w-[200px] flex-1 max-w-xs">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                <input
                  value={machSearch}
                  onChange={(e) => setMachSearch(e.target.value)}
                  placeholder="Search machine manufacturer, model, controller..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
                />
              </div>
              <select
                value={machCatFilter}
                onChange={(e) => setMachCatFilter(e.target.value as any)}
                className="px-2.5 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
              >
                {MACHINE_CATEGORIES.map((c) => (
                  <option key={c.code} value={c.code}>{c.label}</option>
                ))}
              </select>
              <input
                type="number"
                min={0}
                placeholder="Min kW"
                value={machMinPower}
                onChange={(e) => setMachMinPower(e.target.value)}
                className="w-24 px-2.5 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
              />
              <label className="flex items-center gap-1.5 text-xs font-mono text-[#64748B] cursor-pointer">
                <input type="checkbox" checked={showArchivedMachs} onChange={(e) => setShowArchivedMachs(e.target.checked)} />
                Archived
              </label>
            </div>
            {canWriteTechnical && (
              <button
                onClick={() => setIsMachineModalOpen(true)}
                className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#1D4ED8]"
              >
                <Plus size={14} /> Add CNC Machine
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-2.5">
              {filteredMachines.map((mach) => {
                const selected = selectedMachineDetail?.id === mach.id;
                return (
                  <div
                    key={mach.id}
                    onClick={async () => {
                      selectedMachineIdRef.current = mach.id;
                      const full = await fetchMachineByIdApi(mach.id, showArchivedMachs);
                      setSelectedMachineDetail(full);
                    }}
                    className={`p-3.5 rounded-[10px] border cursor-pointer transition-all ${
                      selected
                        ? 'bg-[#2563EB]/10 border-[#2563EB] shadow-xs'
                        : 'bg-white dark:bg-[#101A2B] border-[#E2E8F0] dark:border-[#1E2D45] hover:border-[#94A3B8]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[10px] font-mono text-[#2563EB] font-bold uppercase">
                          {mach.machineCategory.replace(/_/g, ' ')} · {mach.controlledAxes}-Axis
                        </div>
                        <div className="text-sm font-bold font-mono">{mach.manufacturer} {mach.model}</div>
                        <div className="text-[11px] font-mono text-[#64748B]">
                          {mach.controlSystem || 'Standard CNC'} · ATC: {mach.toolChangerCapacity} pockets
                        </div>
                      </div>
                      <StatusBadge status={mach.isArchived ? 'archived' : mach.verificationStatus} />
                    </div>
                    <div className="grid grid-cols-3 gap-2 mt-2.5 pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45] text-[11px] font-mono">
                      <div>
                        <span className="text-[9px] text-[#64748B] block">Spindle Max</span>
                        <span className="font-bold">{mach.spindleSpeedMaxRpm} RPM</span>
                      </div>
                      <div>
                        <span className="text-[9px] text-[#64748B] block">Peak Power</span>
                        <span className="font-bold">{mach.maxSpindlePowerKw} kW</span>
                      </div>
                      <div>
                        <span className="text-[9px] text-[#64748B] block">Max Torque</span>
                        <span className="font-bold">{mach.maxSpindleTorqueNm} N·m</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedMachineDetail && (
              <div className="lg:col-span-7 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-3">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <StatusBadge status={selectedMachineDetail.sourceType} />
                      <StatusBadge status={selectedMachineDetail.verificationStatus} />
                    </div>
                    <h3 className="text-lg font-bold font-mono">
                      {selectedMachineDetail.manufacturer} {selectedMachineDetail.model}
                    </h3>
                    <p className="text-xs text-[#64748B]">{selectedMachineDetail.description}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => openRevisionsModal('cnc_machine', selectedMachineDetail.id, selectedMachineDetail.model)}
                      className="p-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F]"
                      title="Revision History"
                    >
                      <History size={14} />
                    </button>
                    {selectedMachineDetail.resourceOrigin === 'user' && canWriteTechnical && (
                      <button
                        onClick={() => handleArchiveMachine(selectedMachineDetail)}
                        className="p-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F] text-[#D97706]"
                        title="Archive / Restore Machine"
                      >
                        <Archive size={14} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Envelope Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">X / Y / Z Travel</span>
                    <span className="font-bold">
                      {selectedMachineDetail.xTravelMm ?? '—'} × {selectedMachineDetail.yTravelMm ?? '—'} × {selectedMachineDetail.zTravelMm ?? '—'} mm
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Turning Max Ø × L</span>
                    <span className="font-bold">
                      {selectedMachineDetail.maxTurningDiameterMm ? `Ø${selectedMachineDetail.maxTurningDiameterMm} × ${selectedMachineDetail.maxTurningLengthMm ?? '—'} mm` : 'N/A'}
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Max Workpiece Mass</span>
                    <span className="font-bold">{formatMissingMetric(selectedMachineDetail.maxWorkpieceWeightKg, 'kg', 0)}</span>
                  </div>
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Max Feed / Cont. Power</span>
                    <span className="font-bold">
                      {formatMissingMetric(selectedMachineDetail.maxFeedRateMmMin, 'mm/min', 0)} · {formatMissingMetric(selectedMachineDetail.continuousSpindlePowerKw, 'kW')}
                    </span>
                  </div>
                </div>

                {/* Spindle Curve Visualization */}
                <div className="space-y-2">
                  <h4 className="text-xs font-mono font-bold uppercase text-[#2563EB]">
                    Speed-Dependent Spindle Power & Torque Curve
                  </h4>
                  <SpindleCurveChart points={selectedMachineDetail.spindleCurve || []} />
                </div>

                {/* Axes Limits Table */}
                {selectedMachineDetail.axesLimits && selectedMachineDetail.axesLimits.length > 0 && (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-mono font-bold uppercase text-[#64748B]">Axis Limits & Positioning Accuracy</h4>
                    <table className="w-full text-left text-[11px] font-mono border border-[#E2E8F0] dark:border-[#1E2D45]">
                      <thead className="bg-[#F8FAFC] dark:bg-[#162236] text-[10px] text-[#64748B]">
                        <tr>
                          <th className="p-2">Axis</th>
                          <th className="p-2">Range</th>
                          <th className="p-2">Rapid Rate</th>
                          <th className="p-2">Accuracy / Repeatability</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
                        {selectedMachineDetail.axesLimits.map((ax) => (
                          <tr key={ax.axisName}>
                            <td className="p-2 font-bold">{ax.axisName} ({ax.axisType})</td>
                            <td className="p-2">{ax.minLimit} to {ax.maxLimit} {ax.unit}</td>
                            <td className="p-2">{ax.rapidRate ? `${ax.rapidRate} ${ax.unit}/min` : '—'}</td>
                            <td className="p-2">{ax.positioningAccuracy || '—'} / {ax.repeatability || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] font-mono pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                  <div>
                    <span className="text-[#64748B] block font-bold mb-1">Workholding Compatibility</span>
                    <div className="flex flex-wrap gap-1">
                      {selectedMachineDetail.workholdingCompatibility.map((w) => (
                        <span key={w} className="px-2 py-0.5 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">{w}</span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="text-[#64748B] block font-bold mb-1">Coolant & Provenance</span>
                    <div className="flex flex-wrap gap-1 mb-1">
                      {selectedMachineDetail.coolantSystems.map((c) => (
                        <span key={c} className="px-2 py-0.5 rounded bg-[#EEF2FF] dark:bg-[#17233B] text-[#2563EB]">{c}</span>
                      ))}
                    </div>
                    <div className="text-[10px] text-[#64748B]">Source: {selectedMachineDetail.source?.sourceName || 'User specification'}</div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════ TAB 3: CUTTING TOOLS & CUTTING PARAMETERS ═══════════════ */}
      {activeTab === 'tools' && (
        <div className="space-y-5">
          {/* Reference Data Disclaimer */}
          <div className="p-3 rounded-[8px] bg-[#FEF3C7] dark:bg-[#2E2212] border border-[#FCD34D] dark:border-[#92400E] text-xs font-mono text-[#92400E] dark:text-[#FDE68A] flex items-start gap-2.5">
            <Info size={15} className="shrink-0 mt-0.5" />
            <span>
              <strong>Engineering Reference Policy:</strong> All cutting speeds, feeds (<code className="font-bold">mm/rev</code> for turning/holemaking; <code className="font-bold">mm/tooth</code> for milling), and tool life estimates are baseline starting references only. Derate for thin walls, long L/D overhang, and non-rigid fixtures.
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#101A2B] p-3 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45]">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative min-w-[200px] flex-1 max-w-xs">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                <input
                  value={toolSearch}
                  onChange={(e) => setToolSearch(e.target.value)}
                  placeholder="Search tool, ISO code, coating..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
                />
              </div>
              <select
                value={toolFamilyFilter}
                onChange={(e) => setToolFamilyFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
              >
                <option value="All">All Tool Families</option>
                <option value="turning">Turning Tools</option>
                <option value="milling">Milling Cutters</option>
                <option value="drilling_holemaking">Drilling & Holemaking</option>
              </select>
              <select
                value={toolIsoFilter}
                onChange={(e) => setToolIsoFilter(e.target.value as any)}
                className="px-2.5 py-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
              >
                {ISO_GROUPS.map((g) => (
                  <option key={g.code} value={g.code}>{g.label}</option>
                ))}
              </select>
            </div>
            {canWriteTechnical && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsToolModalOpen(true)}
                  className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <Plus size={14} /> Add Tool
                </button>
                <button
                  onClick={() => setIsCutParamModalOpen(true)}
                  className="px-3 py-1.5 rounded-[6px] border border-[#2563EB] text-[#2563EB] text-xs font-semibold flex items-center gap-1.5"
                >
                  <Sliders size={14} /> Add Cutting Param
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] overflow-hidden">
              <div className="overflow-x-auto max-h-[380px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-[#F8FAFC] dark:bg-[#162236] border-b border-[#E2E8F0] dark:border-[#1E2D45] text-[10px] font-mono uppercase text-[#64748B]">
                    <tr>
                      <th className="p-2.5">Tool / ISO Code</th>
                      <th className="p-2.5">Family</th>
                      <th className="p-2.5">Substrate / Coating</th>
                      <th className="p-2.5">Ø / Flutes</th>
                      <th className="p-2.5">ISO Compat</th>
                      <th className="p-2.5">Feed Unit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
                    {filteredTools.map((t) => (
                      <tr
                        key={t.id}
                        onClick={async () => {
                          selectedToolIdRef.current = t.id;
                          setSelectedToolDetail(await fetchCuttingToolByIdApi(t.id));
                        }}
                        className={`cursor-pointer ${
                          selectedToolDetail?.id === t.id ? 'bg-[#2563EB]/10' : 'hover:bg-[#F8FAFC] dark:hover:bg-[#162236]'
                        }`}
                      >
                        <td className="p-2.5">
                          <div className="font-mono font-bold">{t.manufacturer} {t.model}</div>
                          <div className="text-[10px] font-mono text-[#64748B]">{t.insertIsoDesignation || t.toolType}</div>
                        </td>
                        <td className="p-2.5 font-mono uppercase text-[10px]">{t.toolFamily.replace('_', '/')}</td>
                        <td className="p-2.5 font-mono text-[11px]">{t.cuttingMaterial} · {t.coating || 'Uncoated'}</td>
                        <td className="p-2.5 font-mono">{t.diameterMm} mm {t.fluteCount ? `/ ${t.fluteCount}Z` : ''}</td>
                        <td className="p-2.5 font-mono font-bold">{t.compatibleIsoGroups.join(', ') || '—'}</td>
                        <td className="p-2.5 font-mono text-[#2563EB] font-semibold">{t.feedUnit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {selectedToolDetail && (
              <div className="lg:col-span-5 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-3 text-xs font-mono">
                <div className="flex items-start justify-between border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-2">
                  <div>
                    <div className="text-[10px] text-[#2563EB] uppercase font-bold">{selectedToolDetail.toolType.replace(/_/g, ' ')}</div>
                    <h4 className="text-sm font-bold">{selectedToolDetail.manufacturer} {selectedToolDetail.model}</h4>
                  </div>
                  {selectedToolDetail.resourceOrigin === 'user' && canWriteTechnical && (
                    <button
                      onClick={async () => {
                        await archiveCuttingToolApi(selectedToolDetail.id, !selectedToolDetail.isArchived);
                        await loadToolsAndParams();
                      }}
                      className="p-1 rounded border border-[#E2E8F0] text-[#D97706]"
                    >
                      <Archive size={13} />
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Holder Interface</span>
                    <span className="font-bold">{selectedToolDetail.holder ? `${selectedToolDetail.holder.model} (${selectedToolDetail.holder.spindleInterface})` : 'Integral Shank / Unspecified'}</span>
                  </div>
                  <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                    <span className="text-[10px] text-[#64748B] block">Vc Range / Feed Range</span>
                    <span className="font-bold">
                      {selectedToolDetail.recCuttingSpeedMinMMin ?? '—'}–{selectedToolDetail.recCuttingSpeedMaxMMin ?? '—'} m/min · {selectedToolDetail.recFeedMin ?? '—'}–{selectedToolDetail.recFeedMax ?? '—'} {selectedToolDetail.feedUnit}
                    </span>
                  </div>
                </div>
                {selectedToolDetail.toolLifeConditions && (
                  <div className="text-[11px] text-[#64748B]">
                    Tool Life Basis ({selectedToolDetail.expectedToolLifeMin ?? '—'} min): {selectedToolDetail.toolLifeConditions}
                  </div>
                )}
                {selectedToolDetail.materialCompatibility && selectedToolDetail.materialCompatibility.length > 0 && (
                  <div>
                    <span className="text-[10px] uppercase text-[#64748B] font-bold">Explicit Material Compatibility</span>
                    <div className="flex flex-wrap gap-1.5 mt-1">
                      {selectedToolDetail.materialCompatibility.map((mc) => (
                        <span key={mc.id} className="px-2 py-0.5 rounded bg-[#ECFDF5] dark:bg-[#0F2A22] text-[#047857] dark:text-[#6EE7B7] border border-[#6EE7B7]/40 text-[10px]">
                          {mc.materialName} ({mc.suitabilityRating})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {holders.length > 0 && (
            <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-3 text-xs font-mono">
              <div className="text-[10px] uppercase text-[#64748B] font-bold mb-2">
                Tool Holders & Spindle Interfaces ({holders.length})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {holders.map((h) => (
                  <div key={h.id} className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                    <div className="font-bold">{h.manufacturer} {h.model}</div>
                    <div className="text-[10px] text-[#64748B]">
                      {h.holderType} · Interface: {h.spindleInterface} · Max RPM: {h.maxRpm ?? '—'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Cutting Parameters Reference Table */}
          <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] overflow-hidden">
            <div className="p-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex flex-wrap items-center justify-between gap-2 bg-[#F8FAFC] dark:bg-[#162236]">
              <div className="text-xs font-mono font-bold uppercase text-[#172033] dark:text-white">
                Cutting Parameter Recommendations Matrix ({filteredCuttingParams.length})
              </div>
              <select
                value={cutParamFilterMat}
                onChange={(e) => setCutParamFilterMat(e.target.value)}
                className="px-2.5 py-1 rounded-[6px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
              >
                <option value="All">All Materials</option>
                {allMaterials.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[#F8FAFC] dark:bg-[#162236] border-b border-[#E2E8F0] dark:border-[#1E2D45] text-[10px] uppercase text-[#64748B]">
                  <tr>
                    <th className="p-2.5">Material (ISO)</th>
                    <th className="p-2.5">Operation / Condition</th>
                    <th className="p-2.5">Cutting Tool</th>
                    <th className="p-2.5">Vc (m/min)</th>
                    <th className="p-2.5">Feed (Explicit Unit)</th>
                    <th className="p-2.5">ap / ae (mm)</th>
                    <th className="p-2.5">Coolant & Provenance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
                  {filteredCuttingParams.map((p) => (
                    <tr key={p.id}>
                      <td className="p-2.5 font-bold">{p.materialName} ({p.isoGroup || '—'})</td>
                      <td className="p-2.5">
                        <div>{p.operationName}</div>
                        <div className="text-[10px] text-[#2563EB] uppercase">{p.machiningCondition.replace('_', '-')}</div>
                      </td>
                      <td className="p-2.5">{p.toolLabel}</td>
                      <td className="p-2.5 font-bold">{p.cuttingSpeedMMin}</td>
                      <td className="p-2.5 font-bold text-[#0F766E] dark:text-[#2DD4BF]">
                        {p.feedUnit === 'mm/rev' ? `${p.feedPerRevMm} mm/rev` : `${p.feedPerToothMm} mm/tooth`}
                      </td>
                      <td className="p-2.5">
                        ap={p.depthOfCutMm} {p.widthOfCutMm != null ? `· ae=${p.widthOfCutMm}` : ''}
                      </td>
                      <td className="p-2.5 text-[10px] text-[#64748B]">
                        <div>{p.recommendedCoolant || '—'}</div>
                        <div>Ref Only · Confidence: {p.confidenceLevel}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════ TAB 4: REGIONAL PRICING & CURRENCY FX ═══════════════ */}
      {activeTab === 'pricing' && (
        <div className="space-y-4">
          {!canWritePricing && (
            <div className="p-3 rounded-[8px] bg-[#EEF2FF] dark:bg-[#17233B] border border-[#2563EB]/30 text-xs font-mono text-[#1E40AF] dark:text-[#93C5FD]">
              Read-only view: Only Workspace Owners and Administrators can modify regional industrial cost rates, perform bulk pricing imports, or configure verified FX exchange rates.
            </div>
          )}

          {/* Country Profile Selector Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {pricingProfiles.map((prof) => {
              const active = prof.countryCode === selectedCountry;
              return (
                <button
                  key={prof.id}
                  onClick={() => setSelectedCountry(prof.countryCode)}
                  className={`p-3 rounded-[10px] border text-left transition-all ${
                    active
                      ? 'bg-[#2563EB]/10 border-[#2563EB] shadow-sm'
                      : 'bg-white dark:bg-[#101A2B] border-[#E2E8F0] dark:border-[#1E2D45]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono font-bold flex items-center gap-1.5">
                      <Globe size={13} className="text-[#2563EB]" /> {prof.countryCode} · {prof.currencyCode}
                    </span>
                    <span className="text-[11px] font-mono text-[#64748B]">{prof.currencySymbol}</span>
                  </div>
                  <div className="text-xs font-semibold mt-1">{prof.countryName}</div>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-mono">
                    <span className="px-1.5 py-0.5 rounded bg-[#39866B]/15 text-[#39866B]">
                      {prof.summary.configuredCount} configured
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#DC2626]/10 text-[#DC2626]">
                      {prof.summary.unconfiguredCount} unconfigured
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedProfile && selectedProfile.summary.hasUnconfiguredDefaults && (
            <div className="p-3 rounded-[8px] bg-[#FEF2F2] dark:bg-[#2B1418] border border-[#FCA5A5] dark:border-[#7F1D1D] text-xs font-mono text-[#B91C1C] dark:text-[#FCA5A5] flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>
                <strong>Unconfigured Rates Detected ({selectedProfile.countryName} / {selectedProfile.currencyCode}):</strong> {selectedProfile.summary.unconfiguredCount} standard cost slots are intentionally set to <code>NULL / unconfigured</code> rather than guessed market defaults. Enter verified supplier/plant rates before issuing commercial quotations.
              </span>
            </div>
          )}

          {/* Toolbar & Rates Table */}
          <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] overflow-hidden">
            <div className="p-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex flex-wrap items-center justify-between gap-3 bg-[#F8FAFC] dark:bg-[#162236]">
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono font-bold uppercase">
                  {selectedProfile?.countryName || selectedCountry} Cost Rates ({selectedProfile?.currencyCode})
                </span>
                <select
                  value={rateCatFilter}
                  onChange={(e) => setRateCatFilter(e.target.value)}
                  className="px-2 py-1 rounded bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#24344F] text-xs font-mono"
                >
                  <option value="All">All Categories</option>
                  <option value="material">Materials</option>
                  <option value="labor_operator">Operator Labor</option>
                  <option value="labor_engineering">Engineering Labor</option>
                  <option value="labor_setup">Setup Labor</option>
                  <option value="machine_turning">Turning Machine Rate</option>
                  <option value="machine_milling">Milling Machine Rate</option>
                  <option value="electricity">Electricity</option>
                  <option value="tooling">Tooling Consumption</option>
                  <option value="workholding_fixture">Workholding / Fixture</option>
                  <option value="heat_treatment">Heat Treatment</option>
                  <option value="surface_finishing">Surface Finishing</option>
                  <option value="transport">Transport & Freight</option>
                  <option value="scrap_recovery">Scrap / Chip Recovery</option>
                </select>
              </div>
              {canWritePricing && (
                <button
                  onClick={() => setIsImportModalOpen(true)}
                  className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <Upload size={13} /> Bulk CSV Import
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[#F8FAFC] dark:bg-[#162236] border-b border-[#E2E8F0] dark:border-[#1E2D45] text-[10px] uppercase text-[#64748B]">
                  <tr>
                    <th className="p-2.5">Category / Item</th>
                    <th className="p-2.5">Rate</th>
                    <th className="p-2.5">Supplier / Effective</th>
                    <th className="p-2.5">Verification Status</th>
                    <th className="p-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
                  {filteredRates.map((r) => (
                    <tr key={r.id}>
                      <td className="p-2.5">
                        <div className="font-bold">{r.itemLabel}</div>
                        <div className="text-[10px] text-[#64748B]">{r.rateCategory.replace(/_/g, ' ')} · key: {r.itemKey}</div>
                      </td>
                      <td className="p-2.5 font-bold">
                        {r.amount !== null ? (
                          <span>{r.amount.toLocaleString()} {r.currency} / {r.unit}</span>
                        ) : (
                          <span className="text-[#DC2626]">Unconfigured ({r.currency}/{r.unit})</span>
                        )}
                      </td>
                      <td className="p-2.5 text-[11px] text-[#64748B]">
                        <div>{r.supplier || 'No supplier specified'}</div>
                        <div>{r.effectiveDate ? `Eff: ${r.effectiveDate}` : 'No effective date'}{r.expiryDate ? ` · Exp: ${r.expiryDate}` : ''}</div>
                      </td>
                      <td className="p-2.5">
                        <StatusBadge status={r.verificationStatus} />
                        {r.isDemonstration && (
                          <span className="ml-1 text-[10px] text-[#B45309]">(Demo Only)</span>
                        )}
                      </td>
                      <td className="p-2.5 text-right space-x-2">
                        <button
                          onClick={async () => {
                            const h = await fetchPricingRateHistoryApi(r.id);
                            setRateHistoryModal({ rate: r, history: h });
                          }}
                          className="text-[#64748B] hover:text-[#2563EB]"
                          title="Rate Change History"
                        >
                          <History size={14} className="inline" />
                        </button>
                        {canWritePricing && (
                          <button
                            onClick={() => {
                              setEditingRate(r);
                              setEditRateForm({
                                amount: r.amount !== null ? String(r.amount) : '',
                                supplier: r.supplier || '',
                                effectiveDate: r.effectiveDate || new Date().toISOString().slice(0, 10),
                                expiryDate: r.expiryDate || '',
                                isDemonstration: r.isDemonstration,
                                sourceType: (r.sourceType as SourceType) || 'supplier_quotation',
                                changeReason: '',
                                notes: r.notes || '',
                              });
                            }}
                            className="text-[#2563EB] hover:underline font-semibold"
                          >
                            <Edit3 size={13} className="inline mr-1" />Configure
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Exchange Rates & Strict Verified Converter */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-mono font-bold uppercase text-[#2563EB] flex items-center gap-1.5">
                  <Coins size={14} /> Configured Exchange Rates
                </h4>
                <span className="text-[10px] font-mono text-[#64748B]">Never uses unverified/stale rates</span>
              </div>
              {exchangeRates.length === 0 ? (
                <p className="text-xs font-mono text-[#64748B] p-3 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                  No currency exchange rates configured yet. Cross-currency conversion will explicitly return UNCONFIGURED until verified FX rates are added.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {exchangeRates.map((fx) => (
                    <div key={fx.id} className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236] flex items-center justify-between text-xs font-mono">
                      <span>1 {fx.fromCurrency} = {fx.rate ?? 'NULL'} {fx.toCurrency} <span className="text-[10px] text-[#64748B]">({fx.effectiveDate})</span></span>
                      <StatusBadge status={fx.verificationStatus} />
                    </div>
                  ))}
                </div>
              )}

              {canWritePricing && (
                <form onSubmit={handleSaveFxRate} className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45] text-xs font-mono">
                  <input value={fxForm.fromCurrency} onChange={(e) => setFxForm((f) => ({ ...f, fromCurrency: e.target.value.toUpperCase() }))} maxLength={3} placeholder="USD" className="px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]" />
                  <input value={fxForm.toCurrency} onChange={(e) => setFxForm((f) => ({ ...f, toCurrency: e.target.value.toUpperCase() }))} maxLength={3} placeholder="PKR" className="px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]" />
                  <input type="number" step="any" min="0.0001" value={fxForm.rate} onChange={(e) => setFxForm((f) => ({ ...f, rate: e.target.value }))} placeholder="Rate" className="px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]" />
                  <select value={fxForm.verificationStatus} onChange={(e) => setFxForm((f) => ({ ...f, verificationStatus: e.target.value as any }))} className="px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]">
                    <option value="verified">Verified</option>
                    <option value="unverified">Unverified</option>
                    <option value="stale">Stale</option>
                  </select>
                  <button type="submit" className="px-2 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Save FX</button>
                </form>
              )}
            </div>

            <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-3">
              <h4 className="text-xs font-mono font-bold uppercase text-[#2563EB]">Verified Currency Conversion Check</h4>
              <div className="flex flex-wrap gap-2 text-xs font-mono">
                <input type="number" value={fxTestForm.amount} onChange={(e) => setFxTestForm((p) => ({ ...p, amount: e.target.value }))} className="w-24 px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]" />
                <input maxLength={3} value={fxTestForm.fromCurrency} onChange={(e) => setFxTestForm((p) => ({ ...p, fromCurrency: e.target.value.toUpperCase() }))} className="w-16 px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]" />
                <span className="self-center">→</span>
                <input maxLength={3} value={fxTestForm.toCurrency} onChange={(e) => setFxTestForm((p) => ({ ...p, toCurrency: e.target.value.toUpperCase() }))} className="w-16 px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]" />
                <button type="button" onClick={handleTestFxConvert} className="px-3 py-1.5 rounded bg-[#0F766E] text-white font-semibold">Convert</button>
              </div>
              {fxTestResult && (
                <div className={`p-3 rounded-[6px] text-xs font-mono border ${fxTestResult.converted ? 'bg-[#ECFDF5] dark:bg-[#0F2A22] border-[#6EE7B7] text-[#047857]' : 'bg-[#FEF2F2] dark:bg-[#2B1418] border-[#FCA5A5] text-[#B91C1C]'}`}>
                  {fxTestResult.converted ? (
                    <div>
                      <strong>{fxTestResult.amount} {fxTestResult.fromCurrency} = {fxTestResult.convertedAmount} {fxTestResult.toCurrency}</strong> (Rate: {fxTestResult.rate}, Effective: {fxTestResult.effectiveDate})
                    </div>
                  ) : (
                    <div>
                      <strong>Conversion Blocked ({fxTestResult.verificationStatus}):</strong> {fxTestResult.reason}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════ TAB 5: PROVENANCE & SOURCES ═══════════════ */}
      {activeTab === 'sources' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between bg-white dark:bg-[#101A2B] p-3 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45]">
            <div className="text-xs font-mono text-[#64748B]">
              Every technical specification, spindle curve, cutting recommendation, and industrial cost rate links to an explicit provenance record.
            </div>
            {canWriteTechnical && (
              <button
                onClick={() => setIsSourceModalOpen(true)}
                className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white text-xs font-semibold flex items-center gap-1.5"
              >
                <Plus size={14} /> Add Data Source
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {sources.map((s) => (
              <div key={s.id} className="p-3.5 rounded-[10px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] space-y-1.5 text-xs font-mono">
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge status={s.sourceType} />
                  <StatusBadge status={s.verificationStatus} />
                </div>
                <div className="font-bold text-sm">{s.sourceName}</div>
                <div className="text-[11px] text-[#64748B]">
                  Doc: {s.documentId || '—'} · Published: {s.publicationDate || '—'}
                </div>
                {s.conditions && <div className="text-[11px] text-[#64748B]">Conditions: {s.conditions}</div>}
                {s.notes && <div className="text-[11px] text-[#475569] dark:text-[#CBD5E1]">{s.notes}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ═══════════════ MODALS ═══════════════ */}

      {/* Add Material Modal */}
      {isMatModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateMaterial} className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#24344F] max-w-2xl w-full p-5 space-y-3 max-h-[90vh] overflow-y-auto text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Add Custom Engineering Material</h3>
              <button type="button" onClick={() => setIsMatModalOpen(false)}><X size={16} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label>Name*<input required value={matForm.name} onChange={(e) => setMatForm((p) => ({ ...p, name: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Category*<input required value={matForm.category} onChange={(e) => setMatForm((p) => ({ ...p, category: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Standard / Spec<input value={matForm.standardDesignation} onChange={(e) => setMatForm((p) => ({ ...p, standardDesignation: e.target.value }))} placeholder="e.g. EN 1.7225 / ASTM A29" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>ISO Material Group
                <select value={matForm.isoMaterialGroup} onChange={(e) => setMatForm((p) => ({ ...p, isoMaterialGroup: e.target.value as IsoMaterialGroup }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                  <option value="P">P - Steels</option>
                  <option value="M">M - Stainless Steels</option>
                  <option value="K">K - Cast Irons</option>
                  <option value="N">N - Non-Ferrous / Plastics</option>
                  <option value="S">S - Superalloys / Ti</option>
                  <option value="H">H - Hardened Materials</option>
                </select>
              </label>
              <label>Yield Strength (MPa)*<input required type="number" step="any" min="1" value={matForm.yieldStrength} onChange={(e) => setMatForm((p) => ({ ...p, yieldStrength: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Tensile Strength (MPa)*<input required type="number" step="any" min="1" value={matForm.tensileStrength} onChange={(e) => setMatForm((p) => ({ ...p, tensileStrength: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Elastic Modulus (GPa)*<input required type="number" step="any" min="0.1" value={matForm.elasticModulus} onChange={(e) => setMatForm((p) => ({ ...p, elasticModulus: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Density (kg/m³)*<input required type="number" step="any" min="100" value={matForm.density} onChange={(e) => setMatForm((p) => ({ ...p, density: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Poisson's Ratio (optional)<input type="number" step="0.01" min="0.05" max="0.49" value={matForm.poissonsRatio} onChange={(e) => setMatForm((p) => ({ ...p, poissonsRatio: e.target.value }))} placeholder="Leave blank if unknown" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Hardness HB (optional)<input type="number" step="any" min="1" value={matForm.hardnessHB} onChange={(e) => setMatForm((p) => ({ ...p, hardnessHB: e.target.value }))} placeholder="Leave blank if unknown" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Thermal Conductivity W/(m·K)<input type="number" step="any" min="0.01" value={matForm.thermalConductivityWmK} onChange={(e) => setMatForm((p) => ({ ...p, thermalConductivityWmK: e.target.value }))} placeholder="Nullable" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Specific Cutting Force kc1.1 (N/mm²)<input type="number" step="any" min="1" value={matForm.kc11} onChange={(e) => setMatForm((p) => ({ ...p, kc11: e.target.value }))} placeholder="Optional Kienzle kc1.1" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setIsMatModalOpen(false)} className="px-3 py-1.5 rounded border">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Save Material</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Machine Modal */}
      {isMachineModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateMachine} className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#24344F] max-w-2xl w-full p-5 space-y-3 max-h-[90vh] overflow-y-auto text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Register Custom CNC Machine</h3>
              <button type="button" onClick={() => setIsMachineModalOpen(false)}><X size={16} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label>Manufacturer*<input required value={machineForm.manufacturer} onChange={(e) => setMachineForm((p) => ({ ...p, manufacturer: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Model*<input required value={machineForm.model} onChange={(e) => setMachineForm((p) => ({ ...p, model: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Category
                <select value={machineForm.machineCategory} onChange={(e) => setMachineForm((p) => ({ ...p, machineCategory: e.target.value as MachineCategory }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                  {MACHINE_CATEGORIES.filter((c) => c.code !== 'All').map((c) => (
                    <option key={c.code} value={c.code}>{c.label}</option>
                  ))}
                </select>
              </label>
              <label>Controlled Axes*<input required type="number" min="2" max="9" value={machineForm.controlledAxes} onChange={(e) => setMachineForm((p) => ({ ...p, controlledAxes: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Min Spindle RPM*<input required type="number" min="0" value={machineForm.spindleSpeedMinRpm} onChange={(e) => setMachineForm((p) => ({ ...p, spindleSpeedMinRpm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Max Spindle RPM*<input required type="number" min="1" value={machineForm.spindleSpeedMaxRpm} onChange={(e) => setMachineForm((p) => ({ ...p, spindleSpeedMaxRpm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Max Spindle Power (kW)*<input required type="number" step="0.1" min="0.1" value={machineForm.maxSpindlePowerKw} onChange={(e) => setMachineForm((p) => ({ ...p, maxSpindlePowerKw: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Max Spindle Torque (N·m)*<input required type="number" step="0.1" min="1" value={machineForm.maxSpindleTorqueNm} onChange={(e) => setMachineForm((p) => ({ ...p, maxSpindleTorqueNm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>X Travel (mm)<input type="number" value={machineForm.xTravelMm} onChange={(e) => setMachineForm((p) => ({ ...p, xTravelMm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Z Travel (mm)<input type="number" value={machineForm.zTravelMm} onChange={(e) => setMachineForm((p) => ({ ...p, zTravelMm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setIsMachineModalOpen(false)} className="px-3 py-1.5 rounded border">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Save Machine</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Cutting Tool Modal */}
      {isToolModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateTool} className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#24344F] max-w-xl w-full p-5 space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Add Cutting Tool</h3>
              <button type="button" onClick={() => setIsToolModalOpen(false)}><X size={16} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label>Manufacturer*<input required value={toolForm.manufacturer} onChange={(e) => setToolForm((p) => ({ ...p, manufacturer: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Model / Code*<input required value={toolForm.model} onChange={(e) => setToolForm((p) => ({ ...p, model: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Tool Family
                <select value={toolForm.toolFamily} onChange={(e) => setToolForm((p) => ({ ...p, toolFamily: e.target.value as any, toolType: e.target.value === 'milling' ? 'flat_end_mill' : e.target.value === 'turning' ? 'external_turning_insert' : 'carbide_drill' }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                  <option value="milling">Milling (mm/tooth)</option>
                  <option value="turning">Turning (mm/rev)</option>
                  <option value="drilling_holemaking">Drilling / Holemaking (mm/rev)</option>
                </select>
              </label>
              <label>Diameter (mm)*<input required type="number" step="0.1" min="0.1" value={toolForm.diameterMm} onChange={(e) => setToolForm((p) => ({ ...p, diameterMm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Cutting Material*<input required value={toolForm.cuttingMaterial} onChange={(e) => setToolForm((p) => ({ ...p, cuttingMaterial: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Coating<input value={toolForm.coating} onChange={(e) => setToolForm((p) => ({ ...p, coating: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>ISO Groups (comma)<input value={toolForm.compatibleIsoGroups} onChange={(e) => setToolForm((p) => ({ ...p, compatibleIsoGroups: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Flute Count<input type="number" min="0" value={toolForm.fluteCount} onChange={(e) => setToolForm((p) => ({ ...p, fluteCount: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setIsToolModalOpen(false)} className="px-3 py-1.5 rounded border">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Save Tool</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Cutting Parameter Modal */}
      {isCutParamModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateCuttingParam} className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#24344F] max-w-xl w-full p-5 space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Add Cutting Parameter Recommendation</h3>
              <button type="button" onClick={() => setIsCutParamModalOpen(false)}><X size={16} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label>Material
                <select value={cutParamForm.materialId} onChange={(e) => setCutParamForm((p) => ({ ...p, materialId: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                  {allMaterials.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </label>
              <label>Operation
                <select value={cutParamForm.operationId} onChange={(e) => setCutParamForm((p) => ({ ...p, operationId: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                  {operations.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.feedUnit})</option>)}
                </select>
              </label>
              <label>Cutting Tool
                <select value={cutParamForm.toolId} onChange={(e) => setCutParamForm((p) => ({ ...p, toolId: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                  {tools.map((t) => <option key={t.id} value={t.id}>{t.manufacturer} {t.model} ({t.feedUnit})</option>)}
                </select>
              </label>
              <label>Condition
                <select value={cutParamForm.machiningCondition} onChange={(e) => setCutParamForm((p) => ({ ...p, machiningCondition: e.target.value as any }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                  <option value="roughing">Roughing</option>
                  <option value="semi_finishing">Semi-Finishing</option>
                  <option value="finishing">Finishing</option>
                </select>
              </label>
              <label>Cutting Speed Vc (m/min)*<input required type="number" step="0.1" min="1" value={cutParamForm.cuttingSpeedMMin} onChange={(e) => setCutParamForm((p) => ({ ...p, cuttingSpeedMMin: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Feed ({operations.find((o) => o.id === cutParamForm.operationId)?.feedUnit || 'mm/rev'})*<input required type="number" step="0.005" min="0.001" value={cutParamForm.feedValue} onChange={(e) => setCutParamForm((p) => ({ ...p, feedValue: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Depth of Cut ap (mm)*<input required type="number" step="0.05" min="0.05" value={cutParamForm.depthOfCutMm} onChange={(e) => setCutParamForm((p) => ({ ...p, depthOfCutMm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label>Width of Cut ae (mm)<input type="number" step="0.1" min="0.1" value={cutParamForm.widthOfCutMm} onChange={(e) => setCutParamForm((p) => ({ ...p, widthOfCutMm: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setIsCutParamModalOpen(false)} className="px-3 py-1.5 rounded border">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Save Parameter</button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Pricing Rate Modal */}
      {editingRate && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleSavePricingRate} className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#24344F] max-w-lg w-full p-5 space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Configure {editingRate.countryCode} Rate: {editingRate.itemLabel}</h3>
              <button type="button" onClick={() => setEditingRate(null)}><X size={16} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label>Amount ({editingRate.currency} / {editingRate.unit})
                <input type="number" step="any" min="0" value={editRateForm.amount} onChange={(e) => setEditRateForm((p) => ({ ...p, amount: e.target.value }))} placeholder="Leave blank for unconfigured" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" />
              </label>
              <label>Supplier / Plant Source
                <input value={editRateForm.supplier} onChange={(e) => setEditRateForm((p) => ({ ...p, supplier: e.target.value }))} placeholder="Supplier quotation name" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" />
              </label>
              <label>Effective Date
                <input type="date" value={editRateForm.effectiveDate} onChange={(e) => setEditRateForm((p) => ({ ...p, effectiveDate: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" />
              </label>
              <label>Expiry Date (optional)
                <input type="date" value={editRateForm.expiryDate} onChange={(e) => setEditRateForm((p) => ({ ...p, expiryDate: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" />
              </label>
              <label className="col-span-2 flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={editRateForm.isDemonstration} onChange={(e) => setEditRateForm((p) => ({ ...p, isDemonstration: e.target.checked }))} />
                Mark explicitly as Demonstration / Placeholder Rate (blocked from production quotes)
              </label>
              <label className="col-span-2">Audit Change Reason
                <input value={editRateForm.changeReason} onChange={(e) => setEditRateForm((p) => ({ ...p, changeReason: e.target.value }))} placeholder="e.g. Updated Q4 steel billet quotation" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingRate(null)} className="px-3 py-1.5 rounded border">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Save Rate</button>
            </div>
          </form>
        </div>
      )}

      {/* Bulk CSV Import Modal */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleImportCsvPricing} className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#24344F] max-w-2xl w-full p-5 space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Bulk CSV Pricing Import ({selectedCountry})</h3>
              <button type="button" onClick={() => setIsImportModalOpen(false)}><X size={16} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label>Supplier Reference<input value={csvSupplier} onChange={(e) => setCsvSupplier(e.target.value)} placeholder="e.g. Daudsons Plant Q1 Sheet" className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
              <label className="flex items-center gap-2 self-end pb-1.5 cursor-pointer">
                <input type="checkbox" checked={csvIsDemo} onChange={(e) => setCsvIsDemo(e.target.checked)} />
                Label Imported Rates as Demonstration
              </label>
            </div>
            <textarea rows={7} value={csvImportText} onChange={(e) => setCsvImportText(e.target.value)} className="w-full p-2.5 rounded border dark:bg-[#162236] font-mono text-[11px]" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setIsImportModalOpen(false)} className="px-3 py-1.5 rounded border">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Validate & Import</button>
            </div>
          </form>
        </div>
      )}

      {/* Rate History Modal */}
      {rateHistoryModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border max-w-xl w-full p-5 space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Rate History · {rateHistoryModal.rate.itemLabel}</h3>
              <button onClick={() => setRateHistoryModal(null)}><X size={16} /></button>
            </div>
            {rateHistoryModal.history.length === 0 ? (
              <div className="text-[#64748B]">No changes recorded for this pricing item yet.</div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {rateHistoryModal.history.map((h) => (
                  <div key={h.id} className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                    <div className="font-bold">
                      {h.previousAmount ?? 'UNCONFIGURED'} → {h.newAmount ?? 'UNCONFIGURED'} {h.newCurrency} ({h.newStatus})
                    </div>
                    <div className="text-[10px] text-[#64748B]">{h.changeReason || 'Rate updated'} · {h.changedAt}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Source Modal */}
      {isSourceModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateSource} className="bg-white dark:bg-[#101A2B] rounded-[10px] border max-w-lg w-full p-5 space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Register Provenance Data Source</h3>
              <button type="button" onClick={() => setIsSourceModalOpen(false)}><X size={16} /></button>
            </div>
            <label className="block">Source Name*<input required value={sourceForm.sourceName} onChange={(e) => setSourceForm((p) => ({ ...p, sourceName: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
            <label className="block">Source Type
              <select value={sourceForm.sourceType} onChange={(e) => setSourceForm((p) => ({ ...p, sourceType: e.target.value as SourceType }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]">
                <option value="manufacturer_spec">Manufacturer Spec</option>
                <option value="standard_derived">Standard Derived</option>
                <option value="supplier_quotation">Supplier Quotation</option>
                <option value="engineer_entered">Engineer Entered</option>
                <option value="demonstration">Demonstration</option>
                <option value="unverified_estimate">Unverified Estimate</option>
              </select>
            </label>
            <label className="block">Document / Standard ID<input value={sourceForm.documentId} onChange={(e) => setSourceForm((p) => ({ ...p, documentId: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
            <label className="block">Conditions<input value={sourceForm.conditions} onChange={(e) => setSourceForm((p) => ({ ...p, conditions: e.target.value }))} className="mt-1 w-full px-2 py-1.5 rounded border dark:bg-[#162236]" /></label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setIsSourceModalOpen(false)} className="px-3 py-1.5 rounded border">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded bg-[#2563EB] text-white font-semibold">Save Source</button>
            </div>
          </form>
        </div>
      )}

      {/* Revision History Modal */}
      {revisionEntity && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border max-w-xl w-full p-5 space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="text-sm font-bold">Revision History · {revisionEntity.label}</h3>
              <button onClick={() => setRevisionEntity(null)}><X size={16} /></button>
            </div>
            {revisions.length === 0 ? (
              <div className="text-[#64748B]">System baseline record — no user modifications yet.</div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {revisions.map((rev) => (
                  <div key={rev.id} className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                    <div className="font-bold">v{rev.versionNumber} · {rev.changeType.toUpperCase()}</div>
                    <div className="text-[10px] text-[#64748B]">By: {rev.changedBy} · {rev.changedAt}</div>
                    {rev.notes && <div className="text-[11px] mt-1">{rev.notes}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
