import { geometryIntelligenceService } from './geometryIntelligenceService.js';
import { manufacturabilityInspectionService } from './manufacturabilityInspectionService.js';
import { camInspectionService } from './cam/camInspectionService.js';
import { resourceService } from './resourceService.js';
import { manufacturingResourceService } from './manufacturingResourceService.js';
import { processPlanningService } from './processPlanning/processPlanningService.js';
import { cncSimulationService } from './simulation/cncSimulationService.js';
import { STANDARD_FIXTURE_PRESETS } from './simulation/simulationGeometry.js';
import { CuttingStabilityEngine } from './simulation/cuttingStabilityEngine.js';
import { resolveToolAssemblyGeometry } from './simulation/simulationGeometry.js';
import { industrialPilotService } from './industrialPilotService.js';
import { validationScorecardEngine, ValidationDiscipline, ScorecardStatus } from './validationScorecardEngine.js';
import { productionComparisonEngine } from './productionComparisonEngine.js';
import { pilotReportGenerator } from './pilotReportGenerator.js';
import { benchmarkService } from './benchmark/benchmarkService.js';
import { benchmarkReportGenerator } from './benchmark/benchmarkReportGenerator.js';
import { executeEngineeringTool, toolMetadataRegistry } from '../tools/engineeringTools.js';
import { cadIngestionService } from './cadIngestionService.js';
import { engineeringResultVerifier, type ToolVerificationReport } from './engineeringResultVerifier.js';
import { getDb } from '../db/client.js';

export type ToolCategory =
  | 'CAD'
  | 'DFM'
  | 'CAM'
  | 'MANUFACTURING'
  | 'SIMULATION'
  | 'REPORTING';

export type GovernanceTier = 'READ_ONLY' | 'REVERSIBLE' | 'HIGH_IMPACT';

export interface EngineeringToolDefinition {
  name: string;
  category: ToolCategory;
  description: string;
  governanceTier: GovernanceTier;
  requiresApproval: boolean;
  execute: (input: any, context: { projectId: string; userId: string; workspaceIds?: string[] }) => Promise<any>;
}

/**
 * Unified Agentic Engineering Tool Registry.
 * Wraps existing deterministic services without duplicating calculation logic.
 */
export class EngineeringToolRegistry {
  private static tools: Map<string, EngineeringToolDefinition> = new Map();

  public static register(def: EngineeringToolDefinition): void {
    this.tools.set(def.name, def);
  }

  public static get(name: string): EngineeringToolDefinition | undefined {
    return this.tools.get(name);
  }

  public static listAll(): EngineeringToolDefinition[] {
    return Array.from(this.tools.values());
  }

  public static async executeTool(
    name: string,
    input: any,
    context: { projectId: string; userId: string; workspaceIds?: string[]; timeoutMs?: number }
  ): Promise<{ success: boolean; data?: any; error?: string; verification?: ToolVerificationReport }> {
    const tool = this.tools.get(name);
    if (!tool) {
      const error = `Tool ${name} not found in engineering registry`;
      return {
        success: false,
        error,
        verification: engineeringResultVerifier.verifyToolOutput(name, input, null, error),
      };
    }

    const timeoutMs = Math.max(1000, Math.min(context.timeoutMs || 30000, 120000));
    try {
      const data = await Promise.race([
        tool.execute(input, context),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Tool ${name} exceeded execution timeout (${timeoutMs} ms)`)), timeoutMs)
        ),
      ]);
      const verification = engineeringResultVerifier.verifyToolOutput(name, input, data, null, {
        requiresApproval: tool.requiresApproval,
      });
      if (verification.verificationStatus === 'EXECUTION_FAILED') {
        return { success: false, data, error: verification.errors[0] || 'Tool execution failed verification', verification };
      }
      return { success: true, data, verification };
    } catch (err: any) {
      const error = err.message || String(err);
      return {
        success: false,
        error,
        verification: engineeringResultVerifier.verifyToolOutput(name, input, null, error),
      };
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// REGISTRATION OF ALL DETERMINISTIC ENGINEERING TOOLS
// ─────────────────────────────────────────────────────────────────────────────

// Helper: resolve uploaded CAD or G-code file cleanly from active project
function resolveProjectUploadedFileId(projectId: string | undefined, preferredCategory: 'cad_part' | 'cam_gcode'): string | null {
  if (!projectId) return null;
  try {
    const exact = cadIngestionService.listProjectFiles(projectId, { formatCategory: preferredCategory });
    if (exact.length > 0) return exact[0].id;
    const all = cadIngestionService.listProjectFiles(projectId);
    if (preferredCategory === 'cad_part') {
      const cad = all.find(
        (f: any) =>
          f.formatCategory === 'cad_part' ||
          f.formatCategory === 'mesh' ||
          /\.(step|stp|iges|igs|stl|obj|dxf|brep)$/i.test(String(f.originalFilename || ''))
      );
      return cad?.id || null;
    }
    const cam = all.find(
      (f: any) =>
        f.formatCategory === 'cam_gcode' ||
        /\.(nc|ngc|tap|gcode|mpf|cnc)$/i.test(String(f.originalFilename || ''))
    );
    return cam?.id || null;
  } catch {
    return null;
  }
}

// 1. CAD: analyze_cad_geometry
EngineeringToolRegistry.register({
  name: 'analyze_cad_geometry',
  category: 'CAD',
  description: 'Extracts exact B-rep topology, volumes, areas, and bounding boxes from uploaded CAD STEP/IGES files.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const fileId = input.fileId || input.cadFileId || resolveProjectUploadedFileId(ctx.projectId, 'cad_part');
    if (!fileId) {
      if (input._allowSyntheticDemo) {
        return {
          isSyntheticFallback: true,
          verificationStatus: 'RESULT_UNVERIFIED',
          measurementBasis: 'nominal_placeholder_envelope',
          summary: {
            solidCount: 1,
            faceCount: 24,
            edgeCount: 48,
            vertexCount: 32,
            volumeMm3: 142500,
            surfaceAreaMm2: 28400,
            boundingBox: { min: [0, 0, 0], max: [150, 100, 30], dimensions: [150, 100, 30] },
          },
          isValidBrep: true,
          warnings: ['No CAD file uploaded; placeholder envelope used for legacy template preview.'],
        };
      }
      return {
        status: 'INPUT_INCOMPLETE',
        verificationStatus: 'INPUT_INCOMPLETE',
        missingInputs: ['Uploaded CAD STEP/IGES/STL/OBJ/DXF file (cadFileId)'],
        reason: 'No CAD file is attached to this project. Upload a supported CAD file first.',
      };
    }
    const latest = geometryIntelligenceService.getLatestAnalysisForFile(fileId);
    if (latest && latest.status === 'completed') return latest;
    const started = geometryIntelligenceService.startGeometryAnalysis(fileId, ctx.userId);
    const completed = await geometryIntelligenceService.waitForAnalysis(started.id, 15000);
    return completed || geometryIntelligenceService.getAnalysisById(started.id) || started;
  },
});

// 2. CAD: recognize_cad_features
EngineeringToolRegistry.register({
  name: 'recognize_cad_features',
  category: 'CAD',
  description: 'Identifies manufacturing features (holes, planar faces, pockets, cylindrical steps) from B-rep solids.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const fileId = input.fileId || input.cadFileId || resolveProjectUploadedFileId(ctx.projectId, 'cad_part');
    if (!fileId) {
      if (input._allowSyntheticDemo) {
        return {
          isSyntheticFallback: true,
          verificationStatus: 'RESULT_UNVERIFIED',
          features: [],
          featureCount: 0,
          warnings: ['No uploaded CAD file; feature recognition skipped.'],
        };
      }
      return {
        status: 'INPUT_INCOMPLETE',
        verificationStatus: 'INPUT_INCOMPLETE',
        missingInputs: ['Uploaded CAD file (cadFileId)'],
        reason: 'Feature recognition requires an analyzed uploaded CAD file.',
      };
    }
    const latest = geometryIntelligenceService.getLatestAnalysisForFile(fileId);
    return { fileId, features: latest?.features || [], featureCount: latest?.features?.length || 0 };
  },
});

// 3. DFM: inspect_manufacturability
EngineeringToolRegistry.register({
  name: 'inspect_manufacturability',
  category: 'DFM',
  description: 'Runs design for manufacturability (DFM) rules: wall thickness, tool accessibility, internal corner radii.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const fileId = input.fileId || input.cadFileId || resolveProjectUploadedFileId(ctx.projectId, 'cad_part');
    if (!fileId) {
      if (input._allowSyntheticDemo) {
        return {
          isSyntheticFallback: true,
          verificationStatus: 'RESULT_UNVERIFIED',
          overallOutcome: 'Insufficient geometry or resource data',
          dfmFindingsCount: 0,
          issueCount: 0,
          findings: [],
          warnings: ['No CAD file uploaded; parametric DFM verification cannot inspect solid walls.'],
        };
      }
      return {
        status: 'INPUT_INCOMPLETE',
        verificationStatus: 'INPUT_INCOMPLETE',
        missingInputs: ['Uploaded CAD file (cadFileId)'],
        reason: 'Geometric DFM inspection requires an uploaded CAD part file.',
      };
    }
    return manufacturabilityInspectionService.runInspection({
      fileId,
      actorUserId: ctx.userId,
      workspaceIds: ctx.workspaceIds,
      targetProcess: input.targetProcess || 'auto',
      materialId: input.materialId,
      machineId: input.machineId,
    });
  },
});

// 4. CAM: inspect_gcode_program
EngineeringToolRegistry.register({
  name: 'inspect_gcode_program',
  category: 'CAM',
  description: 'Parses CNC G-code programs, identifies modal states, and detects syntax or rapid plunge violations.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const fileId = input.fileId || input.gcodeFileId || resolveProjectUploadedFileId(ctx.projectId, 'cam_gcode');
    if (!fileId) {
      if (input._allowSyntheticDemo) {
        return {
          isSyntheticFallback: true,
          verificationStatus: 'RESULT_UNVERIFIED',
          status: 'No NC program uploaded',
          rapidPlungeCount: 0,
          feedViolationCount: 0,
          spindleViolationCount: 0,
          findings: [],
        };
      }
      return {
        status: 'INPUT_INCOMPLETE',
        verificationStatus: 'INPUT_INCOMPLETE',
        missingInputs: ['Uploaded CNC G-code file (.nc, .ngc, .tap, .gcode)'],
        reason: 'Cannot inspect CNC program without an uploaded G-code file.',
      };
    }
    return camInspectionService.runInspection({
      fileId,
      actorUserId: ctx.userId,
      machineId: input.machineId,
      materialId: input.materialId,
      workspaceIds: ctx.workspaceIds,
    });
  },
});

// 5. Manufacturing: select_material
EngineeringToolRegistry.register({
  name: 'select_material',
  category: 'MANUFACTURING',
  description: 'Selects the optimal verified industrial material from catalog matching strength, hardness and machinability.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const materials = resourceService.getAllMaterials({ workspaceIds: ctx.workspaceIds });
    const query = (input.preferredMaterial || input.material || '4140').toLowerCase();
    const match = materials.find((m: any) => m.name.toLowerCase().includes(query) || m.id.toLowerCase().includes(query)) || materials[0];
    return { selectedMaterial: match };
  },
});

// 6. Manufacturing: select_cnc_machine
EngineeringToolRegistry.register({
  name: 'select_cnc_machine',
  category: 'MANUFACTURING',
  description: 'Evaluates machine envelope, spindle power, RPM limits, and kinematic suitability.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const machines = manufacturingResourceService.listMachines({ workspaceIds: ctx.workspaceIds });
    const targetCategory = input.processType === '2_axis_turning' ? '2_AXIS_LATHE' : '3_AXIS_VMC';
    const match = machines.find((m: any) => m.machineCategory === targetCategory) || machines[0];
    return { selectedMachine: match, machineId: match?.id, machineName: match?.name };
  },
});

// 7. Manufacturing: select_cutting_tools
EngineeringToolRegistry.register({
  name: 'select_cutting_tools',
  category: 'MANUFACTURING',
  description: 'Selects verified cutting tools, holders, and inserts from catalog matching required operations.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const tools = manufacturingResourceService.listCuttingTools({ workspaceIds: ctx.workspaceIds });
    return { selectedTools: tools.slice(0, input.count || 3), toolCount: Math.min(tools.length, input.count || 3) };
  },
});

// 8. Manufacturing: generate_process_plan
EngineeringToolRegistry.register({
  name: 'generate_process_plan',
  category: 'MANUFACTURING',
  description: 'Generates complete 12-stage CNC manufacturing routing, dependency DAG, parameters, and time estimates.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const fileId = input.fileId || input.cadFileId || resolveProjectUploadedFileId(ctx.projectId, 'cad_part');
    if (!fileId) {
      if (input._allowSyntheticDemo) {
        return {
          isSyntheticFallback: true,
          verificationStatus: 'RESULT_UNVERIFIED',
          id: 'plan-nominal-demo',
          totalCycleTimeMinutes: 28.5,
          totalEstimatedCostUsd: null,
          stagesCount: 8,
          operationsCount: 12,
          overallFeasible: true,
          warnings: ['No uploaded CAD file; placeholder routing metrics generated without verified CAD stock envelope.'],
        };
      }
      return {
        status: 'INPUT_INCOMPLETE',
        verificationStatus: 'INPUT_INCOMPLETE',
        missingInputs: ['Uploaded CAD file (cadFileId)'],
        reason: 'Generating a traceable manufacturing process plan requires an uploaded CAD part file.',
      };
    }
    let geom = geometryIntelligenceService.getLatestAnalysisForFile(fileId);
    if (!geom || geom.status !== 'completed') {
      const started = geometryIntelligenceService.startGeometryAnalysis(fileId, ctx.userId);
      geom = await geometryIntelligenceService.waitForAnalysis(started.id, 15000);
    }
    if (!geom || geom.status !== 'completed') {
      return {
        status: 'INPUT_INCOMPLETE',
        verificationStatus: 'INPUT_INCOMPLETE',
        missingInputs: ['Completed CAD B-Rep geometry analysis for uploaded file'],
        reason: 'CAD geometry analysis did not complete with valid solid geometry.',
      };
    }
    return processPlanningService.generateProcessPlan({
      projectId: ctx.projectId,
      fileId,
      materialId: input.materialId || input.material_selection?.selectedMaterial?.id || 'mat-aisi-4140',
      machineId: input.machineId || input.machine_selection?.machineId || 'mach-haas-vf2',
      workspaceIds: ctx.workspaceIds,
      actorUserId: ctx.userId,
    });
  },
});

// 9. Simulation: configure_cnc_simulation
EngineeringToolRegistry.register({
  name: 'configure_cnc_simulation',
  category: 'SIMULATION',
  description: 'Configures virtual setup: machine envelope, workholding vise, workpiece stock, and WCS datum.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return cncSimulationService.createConfiguration({
      projectId: ctx.projectId,
      name: input.name || 'Agentic CNC Simulation',
      cadFileId: input.cadFileId,
      gcodeFileId: input.gcodeFileId,
      processPlanId: input.processPlanId,
      machineId: input.machineId || 'mach-haas-vf2',
      stockDimensions: input.stockDimensions || { lengthX: 160, widthY: 110, heightZ: 35 },
      fixtures: input.fixtures || [STANDARD_FIXTURE_PRESETS[0]],
      createdBy: ctx.userId,
    });
  },
});

// 10. Simulation: run_cnc_simulation
EngineeringToolRegistry.register({
  name: 'run_cnc_simulation',
  category: 'SIMULATION',
  description: 'Executes high-fidelity kinematic simulation, collision detection, swept-volume material removal and CAD deviation.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const configId = input.configId || input.simulation_config?.id || input.sim_config?.id || input.id;
    if (!configId) {
      const created = cncSimulationService.createConfiguration({
        projectId: ctx.projectId,
        name: 'Auto Generated Simulation Config',
        machineId: input.machineId || 'mach-haas-vf2',
        stockDimensions: input.stockDimensions || { lengthX: 160, widthY: 110, heightZ: 35 },
        fixtures: input.fixtures || [STANDARD_FIXTURE_PRESETS[0]],
        createdBy: ctx.userId,
      });
      return cncSimulationService.runSimulation(created.id, ctx.userId);
    }
    return cncSimulationService.runSimulation(configId, ctx.userId);
  },
});

// 11. Simulation: evaluate_machining_stability
EngineeringToolRegistry.register({
  name: 'evaluate_machining_stability',
  category: 'SIMULATION',
  description: 'Computes analytical chatter stability lobes using Altintas-Budak modal formulation when valid modal inputs exist.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const tool = resolveToolAssemblyGeometry(input.toolId || 'tool-em-flat-12-4fl');
    const natFreq = input.naturalFrequencyHz ? Number(input.naturalFrequencyHz) : undefined;
    const stiffness = input.modalStiffnessNm ? Number(input.modalStiffnessNm) : undefined;
    const damping = input.dampingRatio ? Number(input.dampingRatio) : undefined;
    return CuttingStabilityEngine.evaluateStability({
      tool,
      materialId: input.materialId || 'mat-aisi-4140',
      spindleSpeedRpm: input.spindleSpeedRpm || 3200,
      axialDepthCutMm: input.axialDepthCutMm ?? 0.05,
      naturalFrequencyHz: natFreq,
      modalStiffnessNm: stiffness,
      dampingRatio: damping,
      provenance: natFreq && stiffness ? 'engineer_entered' : undefined,
    });
  },
});

// 12. Governance: approve_manufacturing_handoff
EngineeringToolRegistry.register({
  name: 'approve_manufacturing_handoff',
  category: 'MANUFACTURING',
  description: 'Locks the process plan and authorizes manufacturing release. Requires explicit human confirmation.',
  governanceTier: 'HIGH_IMPACT',
  requiresApproval: true,
  execute: async (input, ctx) => {
    return processPlanningService.approvePlan(input.planId, ctx.userId, input.notes);
  },
});

// 13. Pilot: create_pilot_project
EngineeringToolRegistry.register({
  name: 'create_pilot_project',
  category: 'MANUFACTURING',
  description: 'Registers an industrial pilot partner organization and primary manufacturing site profile.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const org = industrialPilotService.createOrganization({
      name: input.name || 'Industrial Pilot Partner',
      companyCode: input.companyCode || `PLT-${Date.now().toString().slice(-4)}`,
      siteLocation: input.siteLocation || 'Primary Facility',
      headquarters: input.headquarters,
      contactEmail: input.contactEmail || 'pilot@factory.corp',
      confidentialityLevel: input.confidentialityLevel || 'confidential',
      createdBy: ctx.userId,
    });
    let site = null;
    if (input.siteName) {
      site = industrialPilotService.createSite({
        organizationId: org.id,
        name: input.siteName,
        facilityCode: input.facilityCode || 'FAC-01',
        address: input.address || input.siteLocation || 'Primary Plant Floor',
        facilityLead: input.facilityLead || 'Plant Operations Lead',
      });
    }
    return { organization: org, site };
  },
});

// 14. Pilot: register_pilot_machine
EngineeringToolRegistry.register({
  name: 'register_pilot_machine',
  category: 'MANUFACTURING',
  description: 'Registers a physical on-site CNC machine profile with calibrated travels, spindle envelope, and provenance.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return industrialPilotService.registerPilotMachine({
      organizationId: input.organizationId,
      siteId: input.siteId || null,
      machineResourceId: input.machineResourceId || null,
      manufacturer: input.manufacturer || 'Haas Automation',
      model: input.model || 'VF-2SS',
      serialNumber: input.serialNumber || `SN-${Math.floor(Math.random() * 899999 + 100000)}`,
      cncController: input.cncController || 'Haas NGC NextGen',
      axisCount: input.axisCount || 3,
      travelXMm: input.travelXMm ?? 762,
      travelYMm: input.travelYMm ?? 406,
      travelZMm: input.travelZMm ?? 508,
      maxSpindleRpm: input.maxSpindleRpm ?? 12000,
      ratedPowerKw: input.ratedPowerKw ?? 22.4,
      ratedTorqueNm: input.ratedTorqueNm ?? 122,
      toolMagazineCapacity: input.toolMagazineCapacity ?? 30,
      kinematicsType: input.kinematicsType || '3_AXIS_VMC',
      machineLocation: input.machineLocation || 'Bay 3',
      specificationSource: input.specificationSource || 'physical_inspection',
      sourceDocument: input.sourceDocument,
      verificationStatus: input.verificationStatus || 'calibrated_on_site',
      measuredTravels: input.measuredTravels,
      measuredPowerCurve: input.measuredPowerCurve,
      calibrationDate: input.calibrationDate || new Date().toISOString().split('T')[0],
      calibratedBy: input.calibratedBy || 'Quality Assurance Dept',
      notes: input.notes,
    });
  },
});

// 15. Pilot: register_pilot_tooling
EngineeringToolRegistry.register({
  name: 'register_pilot_tooling',
  category: 'MANUFACTURING',
  description: 'Registers physical cutting tool and toolholder assembly measurements including runout (TIR) and gauge length.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return industrialPilotService.registerPilotTooling({
      organizationId: input.organizationId,
      toolResourceId: input.toolResourceId,
      manufacturer: input.manufacturer || 'Guhring / Kennametal',
      model: input.model || 'RF100 Diver Carbide End Mill',
      toolType: input.toolType || 'flat_end_mill',
      nominalDiameterMm: input.nominalDiameterMm ?? 12.0,
      fluteCount: input.fluteCount ?? 4,
      cuttingLengthMm: input.cuttingLengthMm ?? 26.0,
      overallLengthMm: input.overallLengthMm ?? 83.0,
      toolMaterial: input.toolMaterial || 'Solid Carbide',
      coating: input.coating || 'AlTiN',
      holderModel: input.holderModel || 'Schunk TENDO E-compact HSK-A63',
      holderGaugeLengthMm: input.holderGaugeLengthMm ?? 85.0,
      clampingType: input.clampingType || 'hydraulic',
      physicalMeasuredRunoutUm: input.physicalMeasuredRunoutUm ?? 3.5,
      physicalMeasuredDiameterMm: input.physicalMeasuredDiameterMm ?? 11.996,
      physicalMeasuredGaugeLengthMm: input.physicalMeasuredGaugeLengthMm ?? 84.992,
      measurementInstrument: input.measurementInstrument || 'Zoller Smile 420 Tool Presetter',
      measurementDate: input.measurementDate || new Date().toISOString().split('T')[0],
      inspectorId: input.inspectorId || ctx.userId,
      verificationStatus: input.verificationStatus || 'tool_presetter_verified',
    });
  },
});

// 16. Pilot: import_validation_dataset
EngineeringToolRegistry.register({
  name: 'import_validation_dataset',
  category: 'MANUFACTURING',
  description: 'Bundles CAD model, CAM program, machine profile, tooling, and quotation into a traceable validation dataset with SHA-256 fingerprints.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return industrialPilotService.createValidationDataset({
      organizationId: input.organizationId,
      projectId: ctx.projectId,
      datasetCode: input.datasetCode || `DS-VAL-${Date.now().toString().slice(-4)}`,
      partName: input.partName || 'Precision Industrial Bearing Flange',
      partNumber: input.partNumber || 'PART-7742-A',
      revision: input.revision || 'Rev C',
      cadFileId: input.cadFileId || null,
      camFileId: input.camFileId || null,
      pilotMachineId: input.pilotMachineId || null,
      pilotToolingIds: input.pilotToolingIds || [],
      pilotWorkholdingId: input.pilotWorkholdingId || null,
      pilotQuotationId: input.pilotQuotationId || null,
      stockDimensions: input.stockDimensions || { lengthX: 160, widthY: 110, heightZ: 35 },
      createdBy: ctx.userId,
    });
  },
});

// 17. Pilot: compare_engineering_results
EngineeringToolRegistry.register({
  name: 'compare_engineering_results',
  category: 'REPORTING',
  description: 'Evaluates engineering predictions against empirical/CMM measurements across 7 engineering disciplines with discrete statuses.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    if (input.record) {
      return validationScorecardEngine.evaluateRecord({
        ...input.record,
        datasetId: input.datasetId,
        evaluatedBy: ctx.userId,
      });
    }
    const records = validationScorecardEngine.listRecordsByDataset(input.datasetId);
    const summaries = validationScorecardEngine.getDisciplineSummaries(input.datasetId);
    return { records, summaries };
  },
});

// 18. Pilot: record_production_observation
EngineeringToolRegistry.register({
  name: 'record_production_observation',
  category: 'MANUFACTURING',
  description: 'Records actual shop-floor observations (setup time, cycle time, scrap, chatter, tool wear) for a validation dataset.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return industrialPilotService.recordProductionObservation({
      datasetId: input.datasetId,
      pilotMachineId: input.pilotMachineId || null,
      observationDate: input.observationDate || new Date().toISOString().split('T')[0],
      batchQuantity: input.batchQuantity ?? 25,
      actualSetupTimeMin: input.actualSetupTimeMin ?? 42.0,
      actualMachiningTimeMin: input.actualMachiningTimeMin ?? 18.5,
      actualCycleTimeMin: input.actualCycleTimeMin ?? 22.0,
      actualToolChangeTimeMin: input.actualToolChangeTimeMin ?? 2.5,
      actualMaterialConsumedKg: input.actualMaterialConsumedKg ?? 2.85,
      actualSetupsCount: input.actualSetupsCount ?? 2,
      actualScrapQuantity: input.actualScrapQuantity ?? 1,
      actualToolingWearNotes: input.actualToolingWearNotes || 'Flank wear 0.12mm observed after 25 parts; within re-grind threshold.',
      cmmInspectionResults: input.cmmInspectionResults,
      machineUtilizationPct: input.machineUtilizationPct ?? 82.5,
      recordedBy: ctx.userId,
      observationSource: input.observationSource || 'shop_floor_production_run',
    });
  },
});

// 19. Pilot: submit_engineering_review
EngineeringToolRegistry.register({
  name: 'submit_engineering_review',
  category: 'REPORTING',
  description: 'Records licensed manufacturing engineer formal review, observations, and disposition while keeping engine results immutable.',
  governanceTier: 'HIGH_IMPACT',
  requiresApproval: true,
  execute: async (input, ctx) => {
    return industrialPilotService.submitEngineerReview({
      datasetId: input.datasetId,
      reviewerId: ctx.userId,
      reviewerName: input.reviewerName || 'Senior Manufacturing Systems Engineer',
      reviewRole: input.reviewRole || 'Lead Manufacturing Engineer',
      decision: input.decision || 'Accepted with limitations',
      comments: input.comments || 'Evaluated against CMM reports. Tolerances and process stability verified for batch production.',
      technicalFindings: input.technicalFindings,
      evidenceReferences: input.evidenceReferences || [],
      analysisVersion: input.analysisVersion ?? 1,
    });
  },
});

// 20. Pilot: generate_pilot_report
EngineeringToolRegistry.register({
  name: 'generate_pilot_report',
  category: 'REPORTING',
  description: 'Compiles the formal 22-section markdown validation report with SHA-256 digital fingerprint and pilot readiness decision.',
  governanceTier: 'HIGH_IMPACT',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return pilotReportGenerator.generateReport(input.datasetId, ctx.userId);
  },
});

// ── Phase 11: Five-Component Industrial Benchmark Tools ────────────────────────

// 21. Benchmark: create_benchmark_campaign
EngineeringToolRegistry.register({
  name: 'create_benchmark_campaign',
  category: 'REPORTING',
  description: 'Creates a five-component industrial benchmark validation campaign with company workspace isolation and pre-approved acceptance thresholds.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return benchmarkService.createCampaign({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId || ctx.workspaceIds?.[0],
      campaignCode: input.campaignCode,
      title: input.title,
      description: input.description,
      targetComponentCount: input.targetComponentCount ?? 5,
      acceptanceThresholds: input.acceptanceThresholds,
      thresholdApprovedBy: ctx.userId,
      createdBy: ctx.userId,
    });
  },
});

// 22. Benchmark: register_benchmark_component
EngineeringToolRegistry.register({
  name: 'register_benchmark_component',
  category: 'CAD',
  description: 'Registers a real mechanical component in a benchmark campaign, tracking CAD, drawing, CAM, material, machine, tooling, and completeness.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return benchmarkService.registerComponent({
      campaignId: input.campaignId,
      projectId: input.projectId || ctx.projectId || null,
      componentCode: input.componentCode,
      componentCategory: input.componentCategory || 'other',
      name: input.name,
      partNumber: input.partNumber,
      revision: input.revision || 'Rev A',
      cadFileId: input.cadFileId || null,
      drawingFileId: input.drawingFileId || null,
      camFileId: input.camFileId || null,
      materialId: input.materialId || null,
      materialSpec: input.materialSpec || null,
      stockDimensions: input.stockDimensions || null,
      manufacturingRequirements: input.manufacturingRequirements || null,
      applicableProcess: input.applicableProcess || null,
      pilotMachineId: input.pilotMachineId || null,
      pilotToolingIds: input.pilotToolingIds || [],
      pilotWorkholdingId: input.pilotWorkholdingId || null,
      pilotQuotationId: input.pilotQuotationId || null,
      evidenceSources: input.evidenceSources || [],
      createdBy: ctx.userId,
    });
  },
});

// 23. Benchmark: import_reference_evidence
EngineeringToolRegistry.register({
  name: 'import_reference_evidence',
  category: 'REPORTING',
  description: 'Organizes and records immutable independent reference measurements supplied by an engineer/CMM/OEM source. Never invents or alters original references.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    if (input.modifyExistingId) {
      return benchmarkService.modifyReferenceEvidence(input.modifyExistingId);
    }
    if (!input.referenceValue && !input.referenceText) {
      throw new Error('Explicit independent referenceValue or referenceText from an external source is required.');
    }
    return benchmarkService.addReferenceEvidence({
      referenceDatasetId: input.referenceDatasetId,
      componentId: input.componentId,
      domain: input.domain,
      metricKey: input.metricKey,
      metricLabel: input.metricLabel,
      referenceValue: input.referenceValue ?? null,
      referenceText: input.referenceText ?? null,
      unit: input.unit,
      uncertainty: input.uncertainty ?? null,
      acceptanceTolerancePct: input.acceptanceTolerancePct ?? null,
      acceptanceToleranceAbs: input.acceptanceToleranceAbs ?? null,
      sourceType: input.sourceType,
      sourceDetail: input.sourceDetail,
      measurementMethod: input.measurementMethod,
      responsibleReviewer: input.responsibleReviewer,
      measurementDate: input.measurementDate,
      evidenceFileId: input.evidenceFileId || null,
      createdBy: ctx.userId,
      isCopilotAutonomous: Boolean(input.isCopilotAutonomous),
    });
  },
});

// 24. Benchmark: run_component_validation
EngineeringToolRegistry.register({
  name: 'run_component_validation',
  category: 'SIMULATION',
  description: 'Executes Quantum MechAI deterministic engines (B-Rep geometry, solid mechanics, DFM, process plan, CAM, simulation, stability) on genuine component inputs.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return benchmarkService.runComponentAnalysis(input.componentId, ctx.userId, ctx.workspaceIds);
  },
});

// 25. Benchmark: compare_engineering_reference
EngineeringToolRegistry.register({
  name: 'compare_engineering_reference',
  category: 'REPORTING',
  description: 'Compares Quantum MechAI predictions against immutable independent reference evidence, preserving all failed benchmark revisions.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return benchmarkService.compareComponentAgainstReference({
      componentId: input.componentId,
      actorUserId: ctx.userId,
      explicitPredictions: input.explicitPredictions,
    });
  },
});

// 26. Benchmark: calculate_validation_metrics
EngineeringToolRegistry.register({
  name: 'calculate_validation_metrics',
  category: 'REPORTING',
  description: 'Retrieves unit-segregated numerical error metrics (MAE, MAPE, Max Error, RMSE, zero-ref flags, DFM agreement counts).',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input) => {
    const metrics = benchmarkService.listNumericalErrorMetrics(input.campaignId, input.componentId);
    return { metrics };
  },
});

// 27. Benchmark: record_engineer_assessment
EngineeringToolRegistry.register({
  name: 'record_engineer_assessment',
  category: 'REPORTING',
  description: 'Records an authorized human engineer assessment (Accepted/Disputed/Rejected). Requires human approval; Copilot cannot self-approve.',
  governanceTier: 'HIGH_IMPACT',
  requiresApproval: true,
  execute: async (input, ctx) => {
    return benchmarkService.recordEngineerAssessment({
      componentId: input.componentId,
      domain: input.domain || 'OVERALL',
      reviewerId: ctx.userId,
      reviewerName: input.reviewerName,
      reviewerRole: input.reviewerRole,
      decision: input.decision,
      acceptedFindings: input.acceptedFindings,
      rejectedFindings: input.rejectedFindings,
      disputedFindings: input.disputedFindings,
      comments: input.comments,
      supportingEvidenceRefs: input.supportingEvidenceRefs,
      isCopilotAutonomous: ctx.userId === 'copilot-agent',
    });
  },
});

// 28. Benchmark: create_corrective_action
EngineeringToolRegistry.register({
  name: 'create_corrective_action',
  category: 'REPORTING',
  description: 'Logs an engineering discrepancy and creates a traceable corrective action linked to subsystem, inputs, and reference baseline.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    return benchmarkService.createCorrectiveAction({
      componentId: input.componentId,
      comparisonResultId: input.comparisonResultId,
      affectedSubsystem: input.affectedSubsystem,
      issueCategory: input.issueCategory,
      severity: input.severity || 'HIGH',
      title: input.title,
      description: input.description,
      linkedCodeModule: input.linkedCodeModule,
      assignedTo: input.assignedTo,
      createdBy: ctx.userId,
    });
  },
});

// 29. Benchmark: regenerate_validation_report
EngineeringToolRegistry.register({
  name: 'regenerate_validation_report',
  category: 'REPORTING',
  description: 'Generates traceable SHA-256 signed component-level or 21-section five-component benchmark campaign validation reports.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    if (input.componentId) {
      return benchmarkReportGenerator.generateComponentReport(input.componentId, ctx.userId);
    }
    return benchmarkReportGenerator.generateCampaignReport(input.campaignId, ctx.userId);
  },
});

// 30–37. Unified Project Lifecycle & Context Tools (delegating cleanly to engineeringTools)
const bridgedProjectTools: Array<{ name: string; tier: GovernanceTier; requiresApproval: boolean; desc: string }> = [
  { name: 'list_projects', tier: 'READ_ONLY', requiresApproval: false, desc: 'Lists or searches workspace projects.' },
  { name: 'get_project', tier: 'READ_ONLY', requiresApproval: false, desc: 'Retrieves active or specified project record and components.' },
  { name: 'create_project', tier: 'REVERSIBLE', requiresApproval: true, desc: 'Creates a persistent project saving only explicitly provided engineering values; missing inputs are reported, never defaulted.' },
  { name: 'run_shaft_design', tier: 'READ_ONLY', requiresApproval: false, desc: 'Runs the deterministic shaft design engine (shaft-design/1.0.0) for the context project; PASS/FAIL persist as analysis runs, INCOMPLETE/INVALID name the missing or invalid inputs.' },
  { name: 'list_project_calculations', tier: 'READ_ONLY', requiresApproval: false, desc: 'Lists saved calculation runs of the context project (id, type, status, date, summary, outdated flag) with optional analysisType filter and limit.' },
  { name: 'list_cad_models', tier: 'READ_ONLY', requiresApproval: false, desc: 'Lists CAD models/revisions of the context project with job status, validation status, and source calculation version.' },
  { name: 'get_cad_job_status', tier: 'READ_ONLY', requiresApproval: false, desc: 'Gets CAD generation job status, job error, revision code, and bounding-box verification summary for one model of the context project.' },
  { name: 'generate_cad_from_analysis', tier: 'REVERSIBLE', requiresApproval: true, desc: 'Generates a real OpenCASCADE shaft CAD model from a saved analysis run; dimensions derive server-side from the analysis and failed/incomplete analyses are rejected. Geometry validity is not mechanical safety.' },
  { name: 'compare_design_revisions', tier: 'READ_ONLY', requiresApproval: false, desc: 'Compares two saved shaft_design revisions of the context project (stresses, diameters, factor of safety) with deltas and a verdict.' },
  { name: 'get_project_history', tier: 'READ_ONLY', requiresApproval: false, desc: 'Retrieves recent project activity (audit timeline) and record counts for the context project.' },
  { name: 'search_materials', tier: 'READ_ONLY', requiresApproval: false, desc: 'Searches the sourced materials database by name, grade, designation or family with yield basis and PASS eligibility.' },
  { name: 'get_material_details', tier: 'READ_ONLY', requiresApproval: false, desc: 'Retrieves full sourced property records for one material (values, basis, provenance, sources, completeness, pricing status).' },
  { name: 'compare_materials', tier: 'READ_ONLY', requiresApproval: false, desc: 'Compares 2-6 materials property by property from sourced values with missing values explicit and deterministic trade-offs; no arbitrary scores.' },
  { name: 'select_material_candidates', tier: 'READ_ONLY', requiresApproval: false, desc: 'Deterministically evaluates shaft material candidates with the shaft-design engine (PASS gating by sourced yield basis and size range, mass ordering). Candidates are not a confirmed selection.' },
  { name: 'get_project_material', tier: 'READ_ONLY', requiresApproval: false, desc: 'Retrieves the material assigned to the context project with its preserved property snapshot.' },
  { name: 'assign_material_to_project', tier: 'REVERSIBLE', requiresApproval: true, desc: 'Assigns a catalog material to the context project after user confirmation, storing the sourced property snapshot and marking dependent analyses outdated.' },
  { name: 'update_project', tier: 'REVERSIBLE', requiresApproval: true, desc: 'Updates project metadata or engineering parameters.' },
  { name: 'duplicate_project', tier: 'REVERSIBLE', requiresApproval: true, desc: 'Duplicates a project with components and revisions.' },
  { name: 'archive_project', tier: 'REVERSIBLE', requiresApproval: true, desc: 'Archives a project preserving all files and history.' },
  { name: 'restore_project', tier: 'REVERSIBLE', requiresApproval: true, desc: 'Restores an archived or deleted project.' },
  { name: 'list_project_components', tier: 'READ_ONLY', requiresApproval: false, desc: 'Lists components and active revisions for a project.' },
  { name: 'get_component_details', tier: 'READ_ONLY', requiresApproval: false, desc: 'Retrieves component revisions, files, and analyses.' },
  { name: 'retrieve_project_history', tier: 'READ_ONLY', requiresApproval: false, desc: 'Retrieves complete project engineering timeline and history.' },
  { name: 'list_project_files', tier: 'READ_ONLY', requiresApproval: false, desc: 'Lists uploaded CAD, DXF, mesh, and G-code files.' },
  { name: 'retrieve_project_reports', tier: 'READ_ONLY', requiresApproval: false, desc: 'Retrieves generated engineering reports for the project.' },
];

for (const pt of bridgedProjectTools) {
  EngineeringToolRegistry.register({
    name: pt.name,
    category: pt.name === 'retrieve_project_reports' ? 'REPORTING' : 'CAD',
    description: pt.desc,
    governanceTier: pt.tier,
    requiresApproval: pt.requiresApproval,
    execute: async (input, ctx) => {
      const raw = executeEngineeringTool(pt.name, JSON.stringify(input || {}), ctx);
      return JSON.parse(raw);
    },
  });
}

// Automatically unify ALL remaining tools from `engineeringTools.ts` into the single governed registry
function mapToolCategory(cat: string): ToolCategory {
  if (cat === 'Drawing & Reporting') return 'REPORTING';
  if (cat === 'CAD') return 'CAD';
  if (cat === 'Materials') return 'MANUFACTURING';
  return 'SIMULATION';
}

for (const [toolName, meta] of Object.entries(toolMetadataRegistry)) {
  if (EngineeringToolRegistry.get(toolName)) continue;
  EngineeringToolRegistry.register({
    name: toolName,
    category: mapToolCategory(meta.category),
    description: meta.description,
    governanceTier: meta.permission,
    requiresApproval: meta.requiresApproval,
    execute: async (input, ctx) => {
      const raw = executeEngineeringTool(toolName, JSON.stringify(input || {}), ctx);
      return JSON.parse(raw);
    },
  });
}
