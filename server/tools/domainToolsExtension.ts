import { z } from 'zod';
import { getProjectById } from '../services/projectService.js';
import { analysisService } from '../services/analysisService.js';
import { componentService } from '../services/componentService.js';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { geometryIntelligenceService } from '../services/geometryIntelligenceService.js';
import { manufacturabilityInspectionService } from '../services/manufacturabilityInspectionService.js';
import { manufacturingResourceService } from '../services/manufacturingResourceService.js';
import { resolveEngineeringMaterial } from '../services/resourceService.js';
import { processPlanningService } from '../services/processPlanning/processPlanningService.js';
import { reportService, toVerificationAnalysisResult } from '../services/reportService.ts';
import { projectMemoryService } from '../services/projectMemoryService.js';
import { getDb } from '../db/client.js';
import { resourceService } from '../services/resourceService.js';
import { resourceGovernanceService } from '../services/resourceGovernanceService.js';
import { manufacturingDecisionService } from '../services/manufacturingDecisionService.js';
import { costIntelligenceService } from '../services/costIntelligenceService.js';
import { engineeringDependencyService } from '../services/engineeringDependencyService.js';
import { updateProject } from '../services/projectService.js';
import { manufacturingJobService } from '../services/production/manufacturingJobService.js';
import { qualityAndNcrService } from '../services/production/qualityAndNcrService.js';
import { actualPerformanceCostService } from '../services/production/actualPerformanceCostService.js';
import { productionDocumentService } from '../services/production/productionDocumentService.js';
import { commercialOrderService } from '../services/supplyChain/commercialOrderService.js';
import { inventoryLedgerService } from '../services/supplyChain/inventoryLedgerService.js';
import { procurementAndMrpService } from '../services/supplyChain/procurementAndMrpService.js';
import { fulfillmentAndPerformanceService } from '../services/supplyChain/fulfillmentAndPerformanceService.js';
import { pilotDeploymentService } from '../services/pilotDeploymentService.js';
import { engineeringResultVerifier } from '../services/engineeringResultVerifier.js';
import { CuttingStabilityEngine } from '../services/simulation/cuttingStabilityEngine.js';
import { resolveToolAssemblyGeometry } from '../services/simulation/simulationGeometry.js';
import { getAllBearings, runCompleteBearingAnalysis } from '../../src/engineering/bearings/index.ts';
import { getRecommendedKeyDimensions, calculateParallelKey } from '../../src/engineering/connections/keyEngine.ts';
import { calculateGearGeometry } from '../../src/engineering/gears/geometry.ts';
import { rateCylindricalGearPair, type GearRatingInput } from '../../src/engineering/gears/index.ts';
import { calculateFit } from '../../src/engineering/tolerances/iso286Engine.ts';
import { extractCadFeaturesFromDesign, getDefaultDatums, getDefaultFeatureControlFrames } from '../../src/engineering/gdt/cadAdapter.ts';
import { validateAllFeatureControlFrames } from '../../src/engineering/gdt/validator.ts';
import { getMaterialFatigueData } from '../../src/engineering/fatigue/fatigueData.ts';
import { calculateMarinFactors } from '../../src/engineering/fatigue/marinFactors.ts';
import { evaluateFatigueLife } from '../../src/engineering/fatigue/fatigueEvaluation.ts';
import { runModalAnalysis } from '../../src/engineering/vibration/modalAnalysis.ts';
import { evaluateCriticalSpeeds } from '../../src/engineering/vibration/criticalSpeed.ts';
import { calculateFullShaftAnalysis } from '../../src/engineering/calculations/shaft.ts';
import { runDesignVerification } from '../../src/engineering/drawing/drawingVerification.ts';

export type DomainToolMetadataEntry = {
  name: string;
  category:
    | 'Project'
    | 'Shaft Design'
    | 'Engineering Inputs'
    | 'Engineering Calculations'
    | 'Materials'
    | 'CAD'
    | 'Drawing & Reporting';
  description: string;
  permission: 'READ_ONLY' | 'REVERSIBLE' | 'HIGH_IMPACT';
  requiresApproval: boolean;
};

export const domainExtensionMetadata: Record<string, DomainToolMetadataEntry> = {
  create_project_component: {
    name: 'create_project_component',
    category: 'Project',
    description: 'Creates a new tracked mechanical component (with Rev A) under an existing project.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  create_component_revision: {
    name: 'create_component_revision',
    category: 'Project',
    description: 'Creates an immutable component revision (DRAFT, RELEASED, or OBSOLETE).',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  compare_component_revisions: {
    name: 'compare_component_revisions',
    category: 'Project',
    description: 'Compares parameters and statuses across component revisions.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  record_project_requirement: {
    name: 'record_project_requirement',
    category: 'Engineering Inputs',
    description: 'Records an engineering requirement, constraint, or correction with explicit source provenance.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  record_design_decision: {
    name: 'record_design_decision',
    category: 'Engineering Inputs',
    description: 'Records a design decision linked to project and active component revision.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  mark_dependent_artifacts_stale: {
    name: 'mark_dependent_artifacts_stale',
    category: 'Project',
    description: 'Marks dependent analyses, DFM, process plans, CAM, and reports stale after a parameter/material change.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  inspect_file_metadata: {
    name: 'inspect_file_metadata',
    category: 'CAD',
    description: 'Inspects uploaded file metadata, SHA-256 checksum, format capability, and duplicate detection.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  analyze_cad_geometry: {
    name: 'analyze_cad_geometry',
    category: 'CAD',
    description: 'Runs deterministic OpenCASCADE B-rep or supported mesh/DXF analysis on an uploaded project CAD file.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  recognize_cad_features: {
    name: 'recognize_cad_features',
    category: 'CAD',
    description: 'Retrieves recognized geometric manufacturing features (holes, faces, cylindrical steps) from analyzed CAD.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_geometry_revisions: {
    name: 'compare_geometry_revisions',
    category: 'CAD',
    description: 'Compares two persisted CAD geometry analysis runs and computes volumetric/bounding deltas.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  inspect_manufacturability: {
    name: 'inspect_manufacturability',
    category: 'CAD',
    description: 'Runs deterministic DFM inspection on an uploaded CAD file against target machining process and machine limits.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  list_cnc_machines: {
    name: 'list_cnc_machines',
    category: 'Materials',
    description: 'Searches CNC machine records in the manufacturing resource database.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  check_machine_compatibility: {
    name: 'check_machine_compatibility',
    category: 'Materials',
    description: 'Evaluates workpiece dimensions and power/RPM requirements against CNC machine work envelopes.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  list_cutting_tools: {
    name: 'list_cutting_tools',
    category: 'Materials',
    description: 'Lists compatible cutting tools and toolholders from the resource database.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  check_pricing_completeness: {
    name: 'check_pricing_completeness',
    category: 'Drawing & Reporting',
    description: 'Checks configured regional material and machine pricing records and explicitly lists missing pricing rates.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  estimate_manufacturing_cost: {
    name: 'estimate_manufacturing_cost',
    category: 'Drawing & Reporting',
    description: 'Calculates conditional machining and material cost strictly from configured pricing profiles without fabricating missing prices.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_manufacturing_strategies: {
    name: 'compare_manufacturing_strategies',
    category: 'CAD',
    description: 'Compares 3-axis milling, 2-axis turning, and multi-axis strategies for setup count, cycle time, and tooling overhead.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_bearing_life_and_loads: {
    name: 'calculate_bearing_life_and_loads',
    category: 'Engineering Calculations',
    description: 'Computes deterministic shaft support reactions, equivalent dynamic load, ISO 281 L10 life, and ISO 76 static safety.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_shaft_hub_connection: {
    name: 'calculate_shaft_hub_connection',
    category: 'Engineering Calculations',
    description: 'Evaluates DIN 6885-1 parallel key shear and bearing pressure for a shaft-hub torque connection.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_gear_geometry: {
    name: 'calculate_gear_geometry',
    category: 'Engineering Calculations',
    description: 'Computes ISO 21771-1 cylindrical involute gear geometry from module, teeth, pressure angle, and helix angle.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  rate_cylindrical_gear_pair: {
    name: 'rate_cylindrical_gear_pair',
    category: 'Engineering Calculations',
    description: 'Evaluates ISO 6336-1/2/3/5 tooth-root bending and surface pitting strength for an external cylindrical spur or helical gear pair and persists the analysis run when projectId is supplied.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  calculate_tolerances_and_fits: {
    name: 'calculate_tolerances_and_fits',
    category: 'Engineering Calculations',
    description: 'Computes ISO 286 hole/shaft fit limits and clearance/interference band.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  check_gdt_and_drawing: {
    name: 'check_gdt_and_drawing',
    category: 'Drawing & Reporting',
    description: 'Evaluates GD&T datums, feature control frames, and drawing readiness on current shaft parameters.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_fatigue_and_stress_concentration: {
    name: 'calculate_fatigue_and_stress_concentration',
    category: 'Engineering Calculations',
    description: 'Computes Marin endurance modification factors and Basquin S-N fatigue life with notch sensitivity.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_vibration_critical_speed: {
    name: 'calculate_vibration_critical_speed',
    category: 'Engineering Calculations',
    description: 'Computes Euler-Bernoulli finite-element rotor natural frequencies and critical speed margins.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  run_machining_stability: {
    name: 'run_machining_stability',
    category: 'Engineering Calculations',
    description: 'Runs Altintas-Budak chatter stability calculation strictly when measured modal parameters exist; returns INSUFFICIENT_DATA otherwise.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  generate_complete_engineering_and_manufacturing_report: {
    name: 'generate_complete_engineering_and_manufacturing_report',
    category: 'Drawing & Reporting',
    description: 'Generates and persists a unified engineering & manufacturing report stating verified results, stale dependencies, cost status, and explicit missing evidence.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  compare_engineering_resources: {
    name: 'compare_engineering_resources',
    category: 'Materials',
    description: 'Compares materials, CNC machines, or cutting tools side-by-side with property completeness checks.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  check_tool_holder_compatibility: {
    name: 'check_tool_holder_compatibility',
    category: 'CAD',
    description: 'Checks cutting tool, toolholder, and machine spindle interface compatibility, overhang L/D ratio, and TIR runout.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  audit_resource_completeness: {
    name: 'audit_resource_completeness',
    category: 'Materials',
    description: 'Audits workspace materials, CNC machines, cutting tools, and pricing rates for missing, unverified, or expired specifications.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  evaluate_machine_suitability: {
    name: 'evaluate_machine_suitability',
    category: 'CAD',
    description: 'Evaluates workspace CNC machines against part dimensions, spindle power/torque/RPM, axes, and tool interface with explicit rejection reasons.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_cutting_parameters: {
    name: 'calculate_cutting_parameters',
    category: 'Engineering Calculations',
    description: 'Selects compatible tooling and computes deterministic Kienzle cutting parameters separately from manufacturer-recommended cutting data.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_manufacturing_routes: {
    name: 'compare_manufacturing_routes',
    category: 'CAD',
    description: 'Compares 2-axis turning, 3-axis milling, and multi-axis turn-mill routes for setup count, tool changes, and estimated cycle time.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  estimate_batch_manufacturing_cost: {
    name: 'estimate_batch_manufacturing_cost',
    category: 'Drawing & Reporting',
    description: 'Computes fixed setup and variable batch/unit costs strictly from configured regional pricing rates; reports INPUT_INCOMPLETE if rates are missing.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_cost_alternatives: {
    name: 'compare_cost_alternatives',
    category: 'Drawing & Reporting',
    description: 'Compares manufacturing cost across batch quantities, materials, and countries/regions.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_engineering_dependency_chain: {
    name: 'get_engineering_dependency_chain',
    category: 'Engineering Calculations',
    description: 'Retrieves connected lifecycle chain status (CAD -> Mechanics -> Material -> DFM -> Machine -> Tool -> Plan -> CAM -> Sim -> Cost -> Report) including stale nodes.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  propagate_engineering_change_impact: {
    name: 'propagate_engineering_change_impact',
    category: 'Engineering Calculations',
    description: 'Propagates material, geometry, machine, tool, pricing, or load changes across dependent calculations and marks stale artifacts.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  preview_resource_import: {
    name: 'preview_resource_import',
    category: 'Materials',
    description: 'Previews and validates CSV/JSON resource imports, detecting duplicates, conflicts, and missing fields in pending-review staging.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  approve_resource_import: {
    name: 'approve_resource_import',
    category: 'Materials',
    description: 'Approves and transactionally applies a staged resource import batch. Requires human engineer/admin confirmation.',
    permission: 'HIGH_IMPACT',
    requiresApproval: true,
  },
  create_manufacturing_job: {
    name: 'create_manufacturing_job',
    category: 'CAD',
    description: 'Creates a traceable manufacturing job in DRAFT status linked to project, component revision, CAD/CAM files, process plan, and cost estimate.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  prepare_draft_production_routing: {
    name: 'prepare_draft_production_routing',
    category: 'CAD',
    description: 'Generates a DRAFT production routing and operation cards from process plan or engineering specs. Never auto-approves factory release.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  check_job_release_readiness: {
    name: 'check_job_release_readiness',
    category: 'Engineering Calculations',
    description: 'Checks stale engineering dependencies, routing approval, material, machine, and allocation blockers before manufacturing job release.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  record_production_execution: {
    name: 'record_production_execution',
    category: 'CAD',
    description: 'Records operator-reported production execution quantities, setup/cycle times, downtime, and material batch usage.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  get_job_progress_and_traceability: {
    name: 'get_job_progress_and_traceability',
    category: 'Drawing & Reporting',
    description: 'Retrieves full job lifecycle progress, operations, execution history, material batch heat numbers, inspections, and NCRs.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  evaluate_actual_vs_estimated_performance: {
    name: 'evaluate_actual_vs_estimated_performance',
    category: 'Drawing & Reporting',
    description: 'Compares estimated vs actual unit/batch cost, cycle time, material utilization, scrap rate, and rework strictly from recorded logs.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  review_job_quality_and_ncrs: {
    name: 'review_job_quality_and_ncrs',
    category: 'Drawing & Reporting',
    description: 'Reviews FAI, in-process, and final inspection results, missing evidence counts, and open nonconformance reports for a job.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  generate_production_document: {
    name: 'generate_production_document',
    category: 'Drawing & Reporting',
    description: 'Generates versioned production documents (Job Traveler, Operation Sheet, Material Traceability, FAI/Final Inspection, Cost, Completion).',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  register_customer_or_rfq: {
    name: 'register_customer_or_rfq',
    category: 'Drawing & Reporting',
    description: 'Registers a customer record or creates a draft customer RFQ linked to project and component.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  prepare_customer_quotation: {
    name: 'prepare_customer_quotation',
    category: 'Drawing & Reporting',
    description: 'Prepares a draft customer quotation from cost intelligence and RFQ specifications without self-confirming.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  create_purchase_requisition: {
    name: 'create_purchase_requisition',
    category: 'Materials',
    description: 'Creates a purchase requisition for missing materials or tooling linked to a production job or sales order.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  check_inventory_and_mrp: {
    name: 'check_inventory_and_mrp',
    category: 'Materials',
    description: 'Checks workspace inventory ledger balances, reserved/quarantined stock, open POs, and material shortages via MRP.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  reserve_inventory_stock: {
    name: 'reserve_inventory_stock',
    category: 'Materials',
    description: 'Reserves unallocated available stock for a sales order or manufacturing job.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  review_order_fulfillment_and_supplier_kpis: {
    name: 'review_order_fulfillment_and_supplier_kpis',
    category: 'Drawing & Reporting',
    description: 'Evaluates sales order fulfillment progress, actual procurement/production cost variance, and measured supplier KPIs.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  register_pilot_component_evaluation: {
    name: 'register_pilot_component_evaluation',
    category: 'Drawing & Reporting',
    description: 'Registers a new industrial pilot component for 16-stage guided evaluation with explicit provenance tracking.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  list_pilot_intake_and_missing_evidence: {
    name: 'list_pilot_intake_and_missing_evidence',
    category: 'Drawing & Reporting',
    description: 'Lists submitted partner intake files, review statuses, and missing required partner evidence documents.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  check_pilot_evaluation_stage_status: {
    name: 'check_pilot_evaluation_stage_status',
    category: 'Drawing & Reporting',
    description: 'Checks the 16-stage guided evaluation progress including OpenCASCADE geometry, DFM, simulation, and engineer sign-off.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  generate_pilot_evaluation_report: {
    name: 'generate_pilot_evaluation_report',
    category: 'Drawing & Reporting',
    description: 'Generates the structured and markdown industrial pilot component evaluation report separating software calcs, partner measurements, and engineer conclusions.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  get_pilot_evidence_readiness: {
    name: 'get_pilot_evidence_readiness',
    category: 'Drawing & Reporting',
    description: 'Summarizes industrial pilot evidence quality readiness, strictly isolating synthetic test fixtures from genuine partner data.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
};

export const domainExtensionDeclarations: Array<{
  type: 'function';
  function: { name: string; description: string; parameters: any };
}> = Object.values(domainExtensionMetadata).map((meta) => ({
  type: 'function' as const,
  function: {
    name: meta.name,
    description: meta.description,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Target project ID (defaults to active project)' },
        componentId: { type: 'string', description: 'Optional component ID' },
        componentName: { type: 'string', description: 'Optional component name' },
        fileId: { type: 'string', description: 'Optional uploaded CAD/CAM file ID' },
        machineId: { type: 'string', description: 'Optional CNC machine ID' },
        materialId: { type: 'string', description: 'Optional material ID' },
        countryCode: { type: 'string', description: 'Country code for regional pricing lookup (US, DE, PK, CN, AE)' },
        fitDesignation: { type: 'string', description: 'ISO 286 fit string e.g. H7/g6 or H7/k6' },
        nominalDiameterMm: { type: 'number', description: 'Nominal shaft diameter in mm' },
        teeth: { type: 'number', description: 'Number of gear teeth' },
        moduleMm: { type: 'number', description: 'Gear normal module in mm' },
        naturalFrequencyHz: { type: 'number', description: 'Measured modal natural frequency in Hz' },
        modalStiffnessNm: { type: 'number', description: 'Measured modal stiffness in N/m' },
        dampingRatio: { type: 'number', description: 'Measured modal damping ratio' },
      },
    },
  },
}));

const DOMAIN_TOOL_SET = new Set(Object.keys(domainExtensionMetadata));

export function hasDomainExtensionTool(name: string): boolean {
  return DOMAIN_TOOL_SET.has(name);
}

function resolveProjectIdSafe(args: any, context?: any): string | null {
  if (args?.projectId) return String(args.projectId);
  if (context?.projectId) return String(context.projectId);
  return null;
}

function domainInputIncomplete(missingInputs: string[], reason: string): any {
  return { success: false, status: 'INPUT_INCOMPLETE', code: 'INPUT_INCOMPLETE', missingInputs, error: reason };
}

export function executeDomainExtensionTool(name: string, args: any, context?: any): any {
  const input = args || {};
  const projectId = resolveProjectIdSafe(input, context);
  const userId = context?.userId || 'system';
  const project = projectId ? getProjectById(projectId) : null;
  const workspaceIds = context?.workspaceIds;

  if (name === 'create_project_component') {
    if (!project) return { error: 'Valid active project is required to create a component.', status: 'INPUT_INCOMPLETE' };
    const compName = String(input.componentName || input.name || '').trim();
    if (!compName) return { error: 'componentName is required.', status: 'INPUT_INCOMPLETE', missingInputs: ['componentName'] };
    if (!input.materialId && !project.parameters?.materialId) {
      return domainInputIncomplete(['materialId'], 'Component creation requires a material from the tool call or the active project. No default material was assigned.');
    }
    const created = componentService.createComponent(
      project.id,
      {
        componentType: input.componentType || input.type || 'shaft',
        componentName: compName,
        description: input.description || '',
        materialId: input.materialId || project.parameters?.materialId,
        dimensions: input.dimensions || {},
      },
      userId
    );
    return {
      success: true,
      tool: name,
      projectId: project.id,
      component: created,
      verification: engineeringResultVerifier.verifyToolOutput(name, input, { id: created.id }),
    };
  }

  if (name === 'create_component_revision') {
    if (!project) return { error: 'Valid active project is required.', status: 'INPUT_INCOMPLETE' };
    const comps = componentService.getComponentsByProject(project.id);
    const target =
      (input.componentId ? comps.find((c) => c.id === input.componentId) : null) ||
      (input.componentName ? comps.find((c) => c.componentName.toLowerCase().includes(String(input.componentName).toLowerCase())) : null) ||
      comps[0];
    if (!target) return { error: 'No component found to version.', status: 'INPUT_INCOMPLETE' };
    const rev = componentService.createComponentRevision(project.id, target.id, {
      revisionStatus: input.revisionStatus || 'DRAFT',
      materialId: input.materialId || target.materialId || undefined,
      parameters: input.parameters || target.dimensions || project.parameters,
      notes: input.notes || 'Revision created by Quantum MechAI Copilot',
      createdBy: userId,
    });
    return { success: true, tool: name, projectId: project.id, componentId: target.id, revision: rev };
  }

  if (name === 'compare_component_revisions') {
    if (!project) return { error: 'Valid active project is required.', status: 'INPUT_INCOMPLETE' };
    const comps = componentService.getComponentsByProject(project.id);
    const target = (input.componentId ? comps.find((c) => c.id === input.componentId) : null) || comps[0];
    if (!target) return { error: 'Component not found.', status: 'INPUT_INCOMPLETE' };
    const revisions = componentService.listComponentRevisions(project.id, target.id);
    if (revisions.length < 2) {
      return {
        success: true,
        status: 'INPUT_INCOMPLETE',
        missingInputs: ['At least 2 component revisions required for comparison'],
        componentId: target.id,
        revisions,
      };
    }
    const latest = revisions[0];
    const previous = revisions[1];
    const changedKeys: string[] = [];
    const keys = new Set([...Object.keys(latest.parameters || {}), ...Object.keys(previous.parameters || {})]);
    for (const k of keys) {
      if (JSON.stringify(latest.parameters?.[k]) !== JSON.stringify(previous.parameters?.[k])) {
        changedKeys.push(k);
      }
    }
    return {
      success: true,
      componentId: target.id,
      componentName: target.componentName,
      latestRevision: latest.revisionCode,
      previousRevision: previous.revisionCode,
      materialChanged: latest.materialId !== previous.materialId,
      changedKeys,
      latest,
      previous,
    };
  }

  if (name === 'record_project_requirement') {
    if (!project) return { error: 'Valid project required to record requirements.', status: 'INPUT_INCOMPLETE' };
    const text = String(input.text || input.requirement || '').trim();
    if (!text) return { error: 'Requirement text is required.', status: 'INPUT_INCOMPLETE', missingInputs: ['text'] };
    const isConstraint = input.kind === 'constraint';
    const mem = isConstraint
      ? projectMemoryService.recordConstraint(project.id, {
          text,
          key: input.key,
          value: input.value,
          unit: input.unit,
          source: input.source || 'USER_PROVIDED',
          componentId: input.componentId || null,
          recordedBy: userId,
        })
      : projectMemoryService.recordRequirement(project.id, {
          text,
          key: input.key,
          value: input.value,
          unit: input.unit,
          source: input.source || 'USER_PROVIDED',
          componentId: input.componentId || null,
          recordedBy: userId,
        });
    return { success: true, id: mem.id, projectId: project.id, requirementsCount: mem.requirements.length, constraintsCount: mem.constraints.length };
  }

  if (name === 'record_design_decision') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const text = String(input.decision || input.text || '').trim();
    if (!text) return { error: 'Decision description required.', status: 'INPUT_INCOMPLETE', missingInputs: ['decision'] };
    const mem = projectMemoryService.recordDesignDecision(project.id, {
      text,
      source: input.approved ? 'ENGINEER_APPROVED' : 'USER_PROVIDED',
      componentId: input.componentId || null,
      recordedBy: userId,
    });
    return { success: true, id: mem.id, projectId: project.id, designDecisionsCount: mem.designDecisions.length };
  }

  if (name === 'mark_dependent_artifacts_stale') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const mem = projectMemoryService.markDependentArtifactsStale(project.id, {
      reason: input.reason || 'Upstream engineering specification or material changed',
      triggeredByChange: input.change || 'parameter_or_material_update',
      artifactTypes: input.artifactTypes || ['analysis', 'dfm', 'process_plan', 'simulation', 'report'],
      componentId: input.componentId || null,
      updatedBy: userId,
    });
    return { success: true, id: mem.id, staleArtifacts: mem.staleArtifacts };
  }

  if (name === 'inspect_file_metadata') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const files = cadIngestionService.listProjectFiles(project.id);
    const pref = input.preferredCategory;
    const isCamFile = (f: any) =>
      f.formatCategory === 'cam_gcode' || /\.(nc|ngc|tap|gcode|mpf|cnc)$/i.test(String(f.originalFilename || ''));
    const isCadFile = (f: any) =>
      f.formatCategory === 'cad_part' ||
      f.formatCategory === 'mesh' ||
      /\.(step|stp|iges|igs|stl|obj|dxf|brep)$/i.test(String(f.originalFilename || ''));
    const target = input.fileId
      ? files.find((f: any) => f.id === input.fileId)
      : pref === 'cam_gcode'
      ? files.find((f: any) => isCamFile(f))
      : pref === 'cad_part'
      ? files.find((f: any) => isCadFile(f))
      : files[0];
    if (!target) {
      return {
        status: 'INPUT_INCOMPLETE',
        missingInputs: [pref === 'cam_gcode' ? 'Uploaded CNC G-code file' : 'Uploaded CAD/DXF/mesh file'],
        reason: `No matching ${pref || 'engineering'} file uploaded in this project yet.`,
      };
    }
    const duplicates = files.filter((f: any) => f.id !== target.id && f.checksum && f.checksum === target.checksum);
    return {
      success: true,
      id: target.id,
      file: target,
      duplicateCheck: {
        hasDuplicates: duplicates.length > 0,
        duplicateIds: duplicates.map((d: any) => d.id),
      },
    };
  }

  if (name === 'analyze_cad_geometry' || name === 'recognize_cad_features') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const files = cadIngestionService.listProjectFiles(project.id, { formatCategory: 'cad_part' });
    const allFiles = files.length > 0 ? files : cadIngestionService.listProjectFiles(project.id);
    const target = input.fileId ? allFiles.find((f: any) => f.id === input.fileId) : allFiles[0];
    if (!target) {
      return {
        status: 'INPUT_INCOMPLETE',
        missingInputs: ['cadFileId (Upload a supported STEP, IGES, STL, OBJ, or DXF file)'],
        reason: 'No CAD file is attached to this project. Upload a STEP/IGES/STL/OBJ/DXF file before running CAD geometry inspection.',
      };
    }
    const latest = geometryIntelligenceService.getLatestAnalysisForFile(target.id);
    if (latest && latest.status === 'completed') {
      return name === 'recognize_cad_features'
        ? { id: latest.id, fileId: target.id, featureCount: latest.features?.length || 0, features: latest.features || [] }
        : latest;
    }
    const started = geometryIntelligenceService.startGeometryAnalysis(target.id, userId);
    const analysis = geometryIntelligenceService.getAnalysisById(started.id) || started;
    return name === 'recognize_cad_features'
      ? { id: analysis.id, fileId: target.id, featureCount: analysis.features?.length || 0, features: analysis.features || [] }
      : analysis;
  }

  if (name === 'compare_geometry_revisions') {
    if (!input.baseAnalysisId || !input.compareAnalysisId) {
      return {
        status: 'INPUT_INCOMPLETE',
        missingInputs: ['baseAnalysisId', 'compareAnalysisId'],
        reason: 'Two completed CAD geometry analysis IDs are required for comparison.',
      };
    }
    const base = geometryIntelligenceService.getAnalysisById(String(input.baseAnalysisId));
    const compare = geometryIntelligenceService.getAnalysisById(String(input.compareAnalysisId));
    if (!base || !compare) {
      return { status: 'INPUT_INCOMPLETE', missingInputs: ['Valid baseAnalysisId and compareAnalysisId'] };
    }
    const baseVol = base.summary?.volumeMm3 ?? null;
    const compVol = compare.summary?.volumeMm3 ?? null;
    return {
      success: true,
      baseAnalysisId: base.id,
      compareAnalysisId: compare.id,
      volumeDeltaMm3: baseVol !== null && compVol !== null ? Number((compVol - baseVol).toFixed(3)) : null,
      baseSummary: base.summary,
      compareSummary: compare.summary,
    };
  }

  if (name === 'inspect_manufacturability') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const files = cadIngestionService.listProjectFiles(project.id);
    const target = input.fileId ? files.find((f: any) => f.id === input.fileId) : files[0];
    if (!target) {
      return {
        status: 'INPUT_INCOMPLETE',
        missingInputs: ['Uploaded CAD file (STEP/IGES/DXF/STL) for geometric DFM inspection'],
        reason: 'Cannot execute geometry-driven DFM inspection without an uploaded CAD file.',
      };
    }
    return manufacturabilityInspectionService.runInspection({
      fileId: target.id,
      actorUserId: userId,
      targetProcess: input.targetProcess || 'auto',
      materialId: input.materialId || undefined,
      machineId: input.machineId || undefined,
      workspaceIds,
    });
  }

  if (name === 'list_cnc_machines') {
    const machines = manufacturingResourceService.listMachines({
      workspaceIds,
      category: input.category,
      search: input.search,
      minPowerKw: input.minPowerKw,
      minSpindleRpm: input.minSpindleRpm,
    });
    return { success: true, count: machines.length, machines: machines.slice(0, 20) };
  }

  if (name === 'check_machine_compatibility') {
    const machines = manufacturingResourceService.listMachines({ workspaceIds });
    const reqLength = input.lengthMm ?? project?.parameters?.length;
    const reqDia = input.diameterMm ?? project?.parameters?.diameter;
    const reqRpm = input.rpm ?? project?.parameters?.rpm;
    const missingMachine: string[] = [];
    if (reqLength === undefined) missingMachine.push('lengthMm');
    if (reqDia === undefined) missingMachine.push('diameterMm');
    if (reqRpm === undefined) missingMachine.push('rpm');
    if (missingMachine.length > 0) {
      return domainInputIncomplete(missingMachine, 'Machine compatibility requires the part envelope and speed from the tool call or the active project. No default envelope was substituted.');
    }
    const compatible = machines.filter(
      (m: any) =>
        (m.travelXMm ?? 0) >= reqLength &&
        (m.travelYMm ?? 0) >= reqDia &&
        (m.maxSpindleRpm ?? 0) >= reqRpm
    );
    return {
      success: true,
      requiredEnvelopeMm: { x: reqLength, y: reqDia, rpm: reqRpm },
      compatibleCount: compatible.length,
      compatibleMachines: compatible.map((m: any) => ({
        id: m.id,
        name: m.name,
        category: m.machineCategory,
        travelsMm: [m.travelXMm, m.travelYMm, m.travelZMm],
        maxRpm: m.maxSpindleRpm,
        powerKw: m.spindlePowerKw,
      })),
    };
  }

  if (name === 'list_cutting_tools') {
    const tools = manufacturingResourceService.listCuttingTools({
      workspaceIds,
      toolFamily: input.toolFamily,
      isoGroup: input.isoGroup,
      search: input.search,
    });
    const holders = manufacturingResourceService.listToolHolders({ workspaceIds });
    return {
      success: true,
      toolCount: tools.length,
      tools: tools.slice(0, 20),
      holderCount: holders.length,
      holders: holders.slice(0, 10),
    };
  }

  if (name === 'check_pricing_completeness') {
    const country = input.countryCode ? String(input.countryCode).toUpperCase() : undefined;
    const profiles = manufacturingResourceService.listCountryPricingProfiles({ workspaceIds, countryCode: country });
    const rates = manufacturingResourceService.listPricingRates({ workspaceIds, countryCode: country });
    const configuredRates = rates.filter((r: any) => r.amount !== null && r.amount !== undefined && r.verificationStatus !== 'unconfigured');
    const unconfiguredRates = rates.filter((r: any) => r.amount === null || r.verificationStatus === 'unconfigured');
    return {
      success: true,
      countryFilter: country || 'ALL',
      profilesCount: profiles.length,
      configuredRatesCount: configuredRates.length,
      unconfiguredRatesCount: unconfiguredRates.length,
      missingPricingFields: unconfiguredRates.map((u: any) => `${u.countryCode}:${u.rateCategory}:${u.itemKey}`),
      sampleConfiguredRates: configuredRates.slice(0, 10),
    };
  }

  if (name === 'estimate_manufacturing_cost') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const country = String(input.countryCode || 'US').toUpperCase();
    const rates = manufacturingResourceService.listPricingRates({ workspaceIds, countryCode: country });
    const plans = processPlanningService.listPlansForProject(project.id);
    const activePlan = plans[0];
    const machineRate = rates.find(
      (r: any) => r.rateCategory === 'machine_hour' && r.amount !== null && r.verificationStatus !== 'unconfigured'
    );
    const materialRate = rates.find(
      (r: any) => r.rateCategory === 'material_kg' && r.amount !== null && r.verificationStatus !== 'unconfigured'
    );
    const missingPricingFields: string[] = [];
    if (!activePlan) missingPricingFields.push('process_plan (cycle time estimate)');
    if (!machineRate) missingPricingFields.push(`${country}:machine_hour`);
    if (!materialRate) missingPricingFields.push(`${country}:material_kg`);

    if (!machineRate && !materialRate) {
      return {
        status: 'INPUT_INCOMPLETE',
        countryCode: country,
        missingPricingFields,
        reason: `No configured pricing rates found for ${country}; cannot fabricate cost numbers.`,
      };
    }

    const cycleMin = activePlan?.totalCycleTimeMinutes ?? null;
    const machineCost = machineRate && cycleMin ? Number(((cycleMin / 60) * machineRate.amount).toFixed(2)) : null;
    return {
      success: true,
      countryCode: country,
      pricingBasis: 'CONFIGURED_REGIONAL_RATES_PLUS_ESTIMATED_CYCLE_TIME',
      warnings: missingPricingFields.length > 0 ? [`Partial pricing data missing: ${missingPricingFields.join(', ')}`] : [],
      missingPricingFields,
      configuredMachineHourlyRate: machineRate ? { amount: machineRate.amount, currency: machineRate.currency, source: machineRate.verificationStatus } : null,
      configuredMaterialRate: materialRate ? { amount: materialRate.amount, currency: materialRate.currency, source: materialRate.verificationStatus } : null,
      estimatedCycleTimeMinutes: cycleMin,
      estimatedMachiningCost: machineCost,
    };
  }

  if (name === 'compare_manufacturing_strategies') {
    const len = Number(input.lengthMm || project?.parameters?.length || 320);
    const dia = Number(input.diameterMm || project?.parameters?.diameter || 45);
    const isRotational = (project?.engineeringCategory || '').toLowerCase().includes('shaft') || dia * 1.8 < len;
    const strategies = [
      {
        strategy: '2_axis_turning_plus_keyway_mill',
        recommended: isRotational,
        estimatedSetups: 2,
        estimatedToolChanges: 4,
        materialWastePct: 18,
        rationale: 'Cylindrical shaft/stepped geometry turns concentrically on a 2-axis lathe before keyway milling.',
      },
      {
        strategy: '3_axis_vmc_prismatic',
        recommended: !isRotational,
        estimatedSetups: isRotational ? 3 : 2,
        estimatedToolChanges: 6,
        materialWastePct: isRotational ? 42 : 24,
        rationale: 'Suited for planar faces, pockets, and multi-hole drilling; higher waste on round shafts.',
      },
      {
        strategy: '5_axis_mill_turn_single_setup',
        recommended: false,
        estimatedSetups: 1,
        estimatedToolChanges: 7,
        materialWastePct: 16,
        rationale: 'Minimizes datum transfer stack-up error in a single setup; requires 5-axis machine resource.',
      },
    ];
    return {
      success: true,
      componentType: project?.type || 'Mechanical Part',
      strategies,
      costComparisonNote: 'Machine hourly cost differences require configured shop rates per machine class.',
    };
  }

  if (name === 'calculate_bearing_life_and_loads') {
    const shaftLength = input.lengthMm ?? project?.parameters?.length;
    const shaftDiameter = input.diameterMm ?? project?.parameters?.diameter;
    const rpm = input.rpm ?? project?.parameters?.rpm;
    const force = input.radialForceN ?? input.force ?? project?.parameters?.force;
    const missingBearing: string[] = [];
    if (shaftLength === undefined) missingBearing.push('lengthMm');
    if (shaftDiameter === undefined) missingBearing.push('diameterMm');
    if (rpm === undefined) missingBearing.push('rpm');
    if (force === undefined) missingBearing.push('radialForceN');
    if (missingBearing.length > 0) {
      return domainInputIncomplete(missingBearing, 'Bearing life calculation requires shaft length, diameter, speed, and radial load. No default loads or speeds were substituted.');
    }
    const catalog = getAllBearings();
    const bearing =
      catalog.find((b) => Math.abs(b.d - Number(shaftDiameter)) <= 10 && b.type === 'deep_groove_ball');
    if (!bearing) return domainInputIncomplete(['suitable catalog bearing'], `No deep-groove ball bearing in the catalog fits a ${shaftDiameter} mm shaft bore within tolerance. No substitute bearing was selected.`);
    const result = runCompleteBearingAnalysis({
      shaftLength,
      shaftDiameter,
      rpm,
      xA: Math.round(shaftLength * 0.1),
      xB: Math.round(shaftLength * 0.9),
      transverseLoads: [{ id: 'load-1', name: 'Midspan Load', x: Math.round(shaftLength * 0.5), Fy: -force, Fz: 0 }],
      bearingA: bearing,
      bearingB: bearing,
    });
    return {
      success: true,
      bearingDesignation: bearing.designation,
      assumptions: [
        'Bearing stations assumed at 10% and 90% of shaft length.',
        'Single midspan transverse load assumed; provide explicit load positions for a production bearing selection.',
      ],
      result,
    };
  }

  if (name === 'calculate_shaft_hub_connection') {
    const d = input.diameterMm ?? input.nominalDiameterMm ?? project?.parameters?.diameter;
    const torque = input.torqueNm ?? input.torque ?? project?.parameters?.torque;
    const hubMatId = input.materialId ?? project?.parameters?.materialId;
    const missingHub: string[] = [];
    if (d === undefined) missingHub.push('diameterMm');
    if (torque === undefined) missingHub.push('torqueNm');
    if (!hubMatId) missingHub.push('materialId');
    if (missingHub.length > 0) {
      return domainInputIncomplete(missingHub, 'Shaft-hub connection design requires shaft diameter, torque, and material. No defaults were substituted.');
    }
    const mat = resolveEngineeringMaterial(hubMatId);
    if (!mat) return domainInputIncomplete(['materialId'], `Material '${hubMatId}' was not found in the materials catalog.`);
    const rec = getRecommendedKeyDimensions(d);
    const result = calculateParallelKey({
      shaftDiameter: d,
      keyWidth: rec.dimensions.b,
      keyHeight: rec.dimensions.h,
      keyLength: Math.max(20, Math.round(d * 1.2)),
      shaftKeywayDepth: rec.dimensions.t1,
      hubKeywayDepth: rec.dimensions.t2,
      torque,
      keyMaterial: mat,
      shaftMaterial: mat,
      hubMaterial: mat,
      safetyFactor: Number(input.safetyFactor || project?.parameters?.safetyFactor || 1.5),
    });
    return { success: true, standard: 'DIN 6885-1', recommendedKey: rec.dimensions, result };
  }

  if (name === 'calculate_gear_geometry') {
    const teeth = Number(input.teeth || 24);
    const normalModule = Number(input.moduleMm || input.normalModule || 3);
    const helixDeg = Number(input.helixAngleDeg || 0);
    const res = calculateGearGeometry({
      id: input.gearId || 'gear-1',
      type: helixDeg > 0 ? 'helical' : 'spur',
      teeth,
      normalModule,
      normalPressureAngleDeg: Number(input.pressureAngleDeg || 20),
      helixAngleDeg: helixDeg,
      helixHand: helixDeg > 0 ? 'right' : 'none',
      faceWidth: Number(input.faceWidthMm || Math.round(normalModule * 10)),
    });
    return { success: true, standard: 'ISO 21771-1:2024', geometry: res };
  }

  if (name === 'rate_cylindrical_gear_pair') {
    const gearInput: GearRatingInput = {
      pinion: input.pinion || {
        id: 'pinion',
        type: Number(input.helixAngleDeg || 0) > 0 ? 'helical' : 'spur',
        teeth: Number(input.pinionTeeth),
        normalModule: Number(input.normalModuleMm ?? input.moduleMm),
        normalPressureAngleDeg: Number(input.pressureAngleDeg ?? 20),
        helixAngleDeg: Number(input.helixAngleDeg ?? 0),
        helixHand: Number(input.helixAngleDeg || 0) > 0 ? (input.pinionHelixHand || 'right') : 'none',
        faceWidth: Number(input.pinionFaceWidthMm ?? input.faceWidthMm),
        profileShiftCoefficient: Number(input.pinionProfileShift ?? 0),
      },
      wheel: input.wheel || {
        id: 'wheel',
        type: Number(input.helixAngleDeg || 0) > 0 ? 'helical' : 'spur',
        teeth: Number(input.wheelTeeth),
        normalModule: Number(input.normalModuleMm ?? input.moduleMm),
        normalPressureAngleDeg: Number(input.pressureAngleDeg ?? 20),
        helixAngleDeg: Number(input.helixAngleDeg ?? 0),
        helixHand: Number(input.helixAngleDeg || 0) > 0 ? ((input.pinionHelixHand || 'right') === 'right' ? 'left' : 'right') : 'none',
        faceWidth: Number(input.wheelFaceWidthMm ?? input.faceWidthMm),
        profileShiftCoefficient: Number(input.wheelProfileShift ?? 0),
      },
      pinionSpeedRpm: Number(input.pinionSpeedRpm),
      transmittedPowerKw: input.transmittedPowerKw !== undefined ? Number(input.transmittedPowerKw) : undefined,
      pinionTorqueNm: input.pinionTorqueNm !== undefined ? Number(input.pinionTorqueNm) : undefined,
      efficiency: input.efficiency !== undefined ? Number(input.efficiency) : 0.98,
      pinionMaterial: input.pinionMaterial || { materialId: input.pinionMaterialId },
      wheelMaterial: input.wheelMaterial || { materialId: input.wheelMaterialId },
      loadFactors: input.loadFactors || {
        applicationFactorKA: input.applicationFactorKA !== undefined ? Number(input.applicationFactorKA) : undefined,
        dynamicFactorKv: input.dynamicFactorKv !== undefined ? Number(input.dynamicFactorKv) : undefined,
        isoAccuracyGrade: input.isoAccuracyGrade !== undefined ? Number(input.isoAccuracyGrade) : undefined,
        faceLoadFactorKHbeta: input.faceLoadFactorKHbeta !== undefined ? Number(input.faceLoadFactorKHbeta) : undefined,
        faceLoadFactorKFbeta: input.faceLoadFactorKFbeta !== undefined ? Number(input.faceLoadFactorKFbeta) : undefined,
        transverseLoadFactorKHalpha: input.transverseLoadFactorKHalpha !== undefined ? Number(input.transverseLoadFactorKHalpha) : undefined,
        transverseLoadFactorKFalpha: input.transverseLoadFactorKFalpha !== undefined ? Number(input.transverseLoadFactorKFalpha) : undefined,
      },
      serviceConditions: input.serviceConditions || {
        requiredLifeHours: input.requiredLifeHours !== undefined ? Number(input.requiredLifeHours) : undefined,
        minBendingSafetyFactorSFmin: input.minBendingSafetyFactorSFmin !== undefined ? Number(input.minBendingSafetyFactorSFmin) : undefined,
        minPittingSafetyFactorSHmin: input.minPittingSafetyFactorSHmin !== undefined ? Number(input.minPittingSafetyFactorSHmin) : undefined,
        loadSpectrumMode: input.loadSpectrumMode,
      },
    };

    const rating = rateCylindricalGearPair(gearInput);
    if (rating.status === 'INCOMPLETE' || rating.status === 'UNSUPPORTED') {
      return {
        success: false,
        status: rating.status,
        error: rating.summary,
        missingInputs: rating.missingInputs,
        invalidInputs: rating.invalidInputs,
        unsupportedReasons: rating.unsupportedReasons,
        standardReference: rating.standardReference,
      };
    }

    let analysisRunId: string | null = null;
    if (projectId) {
      const savedRun = analysisService.executeAndSaveAnalysis({
        projectId,
        analysisType: 'gear_rating',
        parameters: gearInput,
        requestedBy: context?.userId || 'copilot-agent',
      });
      analysisRunId = savedRun.id;
    }

    return {
      success: true,
      analysisRunId,
      rating,
    };
  }

  if (name === 'calculate_tolerances_and_fits') {
    const d = Number(input.nominalDiameterMm || input.diameterMm || project?.parameters?.diameter || 45);
    const fitStr = String(input.fitDesignation || 'H7/g6');
    const [holeClass, shaftClass] = fitStr.includes('/') ? fitStr.split('/') : ['H7', 'g6'];
    const fit = calculateFit(d, holeClass.trim(), shaftClass.trim());
    return { success: true, standard: 'ISO 286-1 / ISO 286-2', fit };
  }

  if (name === 'check_gdt_and_drawing') {
    const params: any = {
      diameter: input.diameterMm ?? project?.parameters?.diameter,
      length: input.lengthMm ?? project?.parameters?.length,
      torque: input.torqueNm ?? project?.parameters?.torque,
      force: input.radialForceN ?? project?.parameters?.force,
      rpm: input.rpm ?? project?.parameters?.rpm,
      materialId: input.materialId ?? project?.parameters?.materialId,
      safetyFactor: input.safetyFactor ?? project?.parameters?.safetyFactor,
      temperature: project?.parameters?.temperature ?? 20,
      criterion: project?.parameters?.criterion ?? 'Von Mises',
    };
    const missingGdt: string[] = [];
    if (params.diameter === undefined) missingGdt.push('diameterMm');
    if (params.length === undefined) missingGdt.push('lengthMm');
    if (!params.materialId) missingGdt.push('materialId');
    if (params.safetyFactor === undefined) missingGdt.push('safetyFactor');
    if (missingGdt.length > 0) {
      return domainInputIncomplete(missingGdt, 'GD&T and drawing verification requires shaft diameter, length, material, and target safety factor from the tool call or the active project. No baseline shaft case was substituted.');
    }
    const mat = resolveEngineeringMaterial(params.materialId);
    if (!mat) {
      return domainInputIncomplete(['materialId'], `Material '${params.materialId}' not found in catalog.`);
    }
    const features = extractCadFeaturesFromDesign(params as any);
    const datums = getDefaultDatums(features);
    const fcfs = getDefaultFeatureControlFrames(features, datums, 'ISO_GPS');
    const gdtValidation = validateAllFeatureControlFrames(fcfs, features, datums);
    const full = calculateFullShaftAnalysis({
      torqueNm: Number(params.torque ?? 500),
      radialForceN: Number(params.force ?? 2500),
      diameterMm: Number(params.diameter),
      lengthMm: Number(params.length ?? 320),
      rpm: Number(params.rpm ?? 1450),
      yieldStrengthMPa: mat.yieldStrength,
      tensileStrengthMPa: mat.tensileStrength,
      elasticModulusGPa: mat.elasticModulus,
      targetSafetyFactor: Number(params.safetyFactor),
      operatingTempC: Number(params.temperature ?? 20),
      criterion: (params.criterion as any) || 'Von Mises',
    });
    const drawingVerification = runDesignVerification(
      params as any,
      mat,
      toVerificationAnalysisResult(full, mat.yieldStrength, Number(params.diameter), Number(params.safetyFactor))
    );
    return { success: true, gdtSummary: gdtValidation, drawingVerification };
  }

  if (name === 'calculate_fatigue_and_stress_concentration') {
    const matId = input.materialId ?? project?.parameters?.materialId;
    const d = input.diameterMm ?? project?.parameters?.diameter;
    const missingFatigue: string[] = [];
    if (!matId) missingFatigue.push('materialId');
    if (d === undefined) missingFatigue.push('diameterMm');
    if (input.alternatingStressMpa === undefined) missingFatigue.push('alternatingStressMpa');
    if (input.meanStressMpa === undefined) missingFatigue.push('meanStressMpa');
    if (input.kf === undefined) missingFatigue.push('kf (fatigue stress concentration factor)');
    if (input.rpm === undefined && project?.parameters?.rpm === undefined) missingFatigue.push('rpm');
    if (missingFatigue.length > 0) {
      return domainInputIncomplete(missingFatigue, 'Fatigue evaluation requires material, diameter, alternating and mean stress, stress concentration factor kf, and speed. No default stresses or kf were substituted.');
    }
    const fatMat = getMaterialFatigueData(String(matId));
    if (!fatMat) {
      return domainInputIncomplete(['materialId'], `No fatigue data is available for material '${matId}'. No substitute material was used.`);
    }
    const marin = calculateMarinFactors({
      unmodifiedEnduranceLimitMpa: fatMat.unmodifiedEnduranceLimitMpa,
      sutMpa: fatMat.tensileStrengthMpa,
      diameterMm: d,
      surfaceFinish: input.surfaceFinish || 'machined',
      operatingTempC: Number(project?.parameters?.temperature ?? 20),
      reliabilityPercent: 99,
      loadingMode: 'bending',
    });
    const modSe = marin.modifiedEnduranceLimitMpa;
    const altStress = Number(input.alternatingStressMpa);
    const meanStress = Number(input.meanStressMpa);
    const evalRes = evaluateFatigueLife({
      nominalAlternatingStressMpa: altStress,
      nominalMeanStressMpa: meanStress,
      kf: Number(input.kf),
      modifiedEnduranceLimitMpa: modSe,
      material: fatMat,
      criterion: 'goodman',
      rpm: Number(input.rpm ?? project?.parameters?.rpm),
    });
    return { success: true, materialId: fatMat.materialId, marinFactors: marin, fatigueResult: evalRes };
  }

  if (name === 'calculate_vibration_critical_speed') {
    const d = input.diameterMm ?? project?.parameters?.diameter;
    const len = input.lengthMm ?? project?.parameters?.length;
    const rpm = input.rpm ?? project?.parameters?.rpm;
    const matId = input.materialId ?? project?.parameters?.materialId;
    const missingVib: string[] = [];
    if (d === undefined) missingVib.push('diameterMm');
    if (len === undefined) missingVib.push('lengthMm');
    if (rpm === undefined) missingVib.push('rpm');
    if (!matId) missingVib.push('materialId');
    if (missingVib.length > 0) {
      return domainInputIncomplete(missingVib, 'Critical-speed analysis requires diameter, length, operating speed, and material. No defaults were substituted.');
    }
    const mat = resolveEngineeringMaterial(String(matId));
    if (!mat) return domainInputIncomplete(['materialId'], `Material '${matId}' was not found in the materials catalog.`);
    if (!mat.density) return domainInputIncomplete(['material density'], `Material '${matId}' has no catalogued density for rotor mass calculation.`);
    const rotorInput = {
      segments: [{ id: 'seg-1', length: Number(len), outerDiameter: Number(d), innerDiameter: 0, materialId: mat.id, elasticModulus: mat.elasticModulus, density: mat.density }],
      supports: [
        { id: 'brg-a', stationZ: Math.round(len * 0.1), type: 'rigid_pinned' as const, radialStiffness: 1e8, label: 'Bearing A' },
        { id: 'brg-b', stationZ: Math.round(len * 0.9), type: 'rigid_pinned' as const, radialStiffness: 1e8, label: 'Bearing B' },
      ],
      operatingSpeedRpm: Number(rpm),
    };
    const modal = runModalAnalysis(rotorInput);
    const critical = evaluateCriticalSpeeds(modal, { operatingSpeedRpm: Number(rpm) });
    return { success: true, operatingSpeedRpm: rpm, firstNaturalFreqHz: modal.modes[0]?.frequencyHz, criticalSpeeds: critical };
  }

  if (name === 'run_machining_stability') {
    const natFreq = input.naturalFrequencyHz ? Number(input.naturalFrequencyHz) : undefined;
    const stiffness = input.modalStiffnessNm ? Number(input.modalStiffnessNm) : undefined;
    const damping = input.dampingRatio ? Number(input.dampingRatio) : undefined;
    const missingStability: string[] = [];
    if (!input.toolId) missingStability.push('toolId');
    if (!input.materialId) missingStability.push('materialId');
    if (input.spindleSpeedRpm === undefined) missingStability.push('spindleSpeedRpm');
    if (input.axialDepthCutMm === undefined) missingStability.push('axialDepthCutMm');
    if (missingStability.length > 0) {
      return domainInputIncomplete(missingStability, 'Machining stability evaluation requires an explicit tool, material, spindle speed, and axial depth of cut. No default cutting conditions were substituted.');
    }
    const tool = resolveToolAssemblyGeometry(input.toolId);
    return CuttingStabilityEngine.evaluateStability({
      tool,
      materialId: input.materialId,
      spindleSpeedRpm: Number(input.spindleSpeedRpm),
      axialDepthCutMm: Number(input.axialDepthCutMm),
      naturalFrequencyHz: natFreq,
      modalStiffnessNm: stiffness,
      dampingRatio: damping,
      provenance: natFreq ? 'engineer_entered' : undefined,
    });
  }

  if (name === 'generate_complete_engineering_and_manufacturing_report') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const comps = componentService.getComponentsByProject(project.id);
    const files = cadIngestionService.listProjectFiles(project.id);
    const plans = processPlanningService.listPlansForProject(project.id);
    const mem = projectMemoryService.getOrCreateMemory(project.id, comps[0]?.id || null);
    const chainStatus = engineeringDependencyService.getEngineeringChainStatus(project.id, comps[0]?.id || null);
    const db = getDb();
    const latestCost = db
      .prepare('SELECT * FROM cost_estimates WHERE project_id = ? ORDER BY created_at DESC LIMIT 1;')
      .get(project.id) as any;

    const missingEvidence: string[] = [];
    if (files.length === 0) missingEvidence.push('Uploaded STEP/IGES CAD geometry file');
    if (plans.length === 0) missingEvidence.push('Generated CNC manufacturing process plan');
    if (!mem.requirements.length) missingEvidence.push('Recorded engineering requirements');
    if (!latestCost || !latestCost.is_complete) missingEvidence.push('Complete regional pricing / batch cost estimate');

    const params: any = project.parameters;
    const missingReportParams: string[] = [];
    if (params.diameter === undefined) missingReportParams.push('diameter');
    if (params.length === undefined) missingReportParams.push('length');
    if (params.torque === undefined) missingReportParams.push('torque');
    if (params.force === undefined) missingReportParams.push('force');
    if (params.rpm === undefined) missingReportParams.push('rpm');
    if (!params.materialId) missingReportParams.push('materialId');
    if (params.safetyFactor === undefined) missingReportParams.push('safetyFactor');
    if (missingReportParams.length > 0) {
      return domainInputIncomplete(missingReportParams, 'The active project does not contain complete shaft parameters for a complete engineering report. No baseline values were substituted.');
    }
    const mat = resolveEngineeringMaterial(params.materialId);
    if (!mat) {
      return domainInputIncomplete(['materialId'], `Material '${params.materialId}' not found in catalog.`);
    }
    const full = calculateFullShaftAnalysis({
      torqueNm: params.torque,
      radialForceN: params.force,
      diameterMm: params.diameter,
      lengthMm: params.length,
      rpm: params.rpm,
      yieldStrengthMPa: mat.yieldStrength,
      tensileStrengthMPa: mat.tensileStrength,
      elasticModulusGPa: mat.elasticModulus,
      targetSafetyFactor: params.safetyFactor,
      operatingTempC: params.temperature ?? 20,
      criterion: (params.criterion as any) || 'Von Mises',
      shearModulusGPa: mat.shearModulus && mat.shearModulus > 0 ? mat.shearModulus : undefined,
      shearModulusSource: `materials catalog record ${mat.id}`,
    });

    const savedRun = analysisService.executeAndSaveAnalysis({
      projectId: project.id,
      componentId: comps[0]?.id || null,
      parameters: params,
      requestedBy: userId,
    });

    const savedBundle = reportService.generateAndSaveReportDocuments(project.id, {
      analysisRunId: savedRun.id,
      generatedBy: userId,
      aiAssisted: true,
      reportType: 'AI_ASSISTED',
    });
    const saved = savedBundle.report;
    projectMemoryService.clearStaleArtifact(project.id, 'report', comps[0]?.id || null);
    engineeringDependencyService.recordCalculationNode({
      projectId: project.id,
      componentId: comps[0]?.id || null,
      domain: 'report',
      materialId: params.materialId || 'aisi-4140',
      costEstimateId: latestCost?.id || null,
      status: 'CURRENT',
    });
    return {
      success: true,
      id: saved.id,
      reportNumber: saved.reportNumber,
      reportName: saved.reportName,
      version: saved.version,
      fullShaftSafetyFactor: full.safetyFactor.result.factorOfSafety,
      staleDomains: chainStatus.staleDomains,
      staleArtifacts: mem.staleArtifacts,
      costEstimateSummary: latestCost
        ? {
            id: latestCost.id,
            isComplete: Boolean(latestCost.is_complete),
            currencyCode: latestCost.currency_code,
            quantity: latestCost.quantity,
            missingRates: JSON.parse(latestCost.missing_rates_json || '[]'),
          }
        : null,
      missingEvidence,
      componentsCount: comps.length,
      filesCount: files.length,
      processPlansCount: plans.length,
    };
  }

  if (name === 'compare_engineering_resources') {
    const entityType = (input.entityType || 'material') as 'material' | 'machine' | 'tool';
    let ids: string[] = Array.isArray(input.ids) ? input.ids : [];
    if (ids.length === 0) {
      if (entityType === 'material') {
        ids = resourceService.getAllMaterials({ workspaceIds: context?.workspaceIds }).slice(0, 3).map((m: any) => m.id);
      } else if (entityType === 'machine') {
        ids = manufacturingResourceService.listMachines({ workspaceIds: context?.workspaceIds }).slice(0, 3).map((m) => m.id);
      } else {
        ids = manufacturingResourceService.listCuttingTools({ workspaceIds: context?.workspaceIds }).slice(0, 3).map((t) => t.id);
      }
    }
    return resourceGovernanceService.compareResources(entityType, ids, context?.workspaceIds);
  }

  if (name === 'check_tool_holder_compatibility') {
    if (!input.toolId || !input.holderId) {
      return {
        status: 'INPUT_INCOMPLETE',
        missingInputs: ['toolId', 'holderId'],
        message: 'Both toolId and holderId are required to evaluate tool-holder assembly compatibility.',
      };
    }
    return resourceGovernanceService.checkToolHolderCompatibility({
      toolId: String(input.toolId),
      holderId: String(input.holderId),
      machineId: input.machineId ? String(input.machineId) : undefined,
      workspaceIds: context?.workspaceIds,
    });
  }

  if (name === 'audit_resource_completeness') {
    return resourceGovernanceService.auditWorkspaceResourceQuality(context?.workspaceIds);
  }

  if (name === 'evaluate_machine_suitability') {
    const params = project?.parameters;
    const dims: [number, number, number] | null = Array.isArray(input.partDimensionsMm)
      ? input.partDimensionsMm
      : params
      ? [params.length || 320, params.diameter || 45, params.diameter || 45]
      : null;
    return manufacturingDecisionService.evaluateMachineSuitability({
      partDimensionsMm: dims,
      requiredProcess: input.requiredProcess || '2_axis_turning',
      requiredToolCount: input.requiredToolCount || 4,
      minRequiredRpm: input.minRequiredRpm ?? params?.rpm ?? null,
      minRequiredPowerKw: input.minRequiredPowerKw ?? null,
      minRequiredTorqueNm: input.minRequiredTorqueNm ?? null,
      requiredToolInterface: input.requiredToolInterface ?? null,
      workspaceIds: context?.workspaceIds,
    });
  }

  if (name === 'calculate_cutting_parameters') {
    return manufacturingDecisionService.selectToolAndCalculateCuttingParameters({
      operationCategory: input.operationCategory || 'turning_od_rough',
      materialId: input.materialId || project?.parameters?.materialId || null,
      machineId: input.machineId || null,
      toolId: input.toolId || null,
      holderId: input.holderId || null,
      targetDepthMm: input.targetDepthMm ?? null,
      isFinishing: Boolean(input.isFinishing),
      workspaceIds: context?.workspaceIds,
    });
  }

  if (name === 'compare_manufacturing_routes') {
    const params = project?.parameters;
    const dims: [number, number, number] | null = Array.isArray(input.partDimensionsMm)
      ? input.partDimensionsMm
      : params
      ? [params.length || 320, params.diameter || 45, params.diameter || 45]
      : null;
    return manufacturingDecisionService.compareManufacturingRoutes({
      partDimensionsMm: dims,
      materialId: input.materialId || params?.materialId || null,
      quantity: input.quantity || 1,
      workspaceIds: context?.workspaceIds,
    });
  }

  if (name === 'estimate_batch_manufacturing_cost') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const comps = componentService.getComponentsByProject(project.id);
    const params = project.parameters;
    const mat = resolveEngineeringMaterial(input.materialId || params.materialId || 'aisi-4140');
    const diaM = (params.diameter || 45) / 1000;
    const lenM = (params.length || 320) / 1000;
    const estVolM3 = Math.PI * Math.pow(diaM / 2, 2) * lenM;
    const partMassKg = input.partMassKg ?? (mat ? Math.round(estVolM3 * mat.density * 1000) / 1000 : null);
    const est = costIntelligenceService.estimateComponentCost({
      workspaceId: project.workspaceId || 'ws-default',
      workspaceIds: context?.workspaceIds,
      projectId: project.id,
      componentId: input.componentId || comps[0]?.id || null,
      materialId: input.materialId || params.materialId || null,
      machineId: input.machineId || null,
      processPlanId: input.processPlanId || null,
      countryCode: input.countryCode || 'US',
      quantity: input.quantity || 100,
      partMassKg,
      stockMassKg: input.stockMassKg ?? (partMassKg != null ? Math.round(partMassKg * 1.28 * 1000) / 1000 : null),
      cycleTimeMinPerPart: input.cycleTimeMinPerPart ?? 12.5,
      setupTimeMin: input.setupTimeMin ?? 45,
      actorUserId: userId,
    });
    engineeringDependencyService.recordCalculationNode({
      projectId: project.id,
      componentId: input.componentId || comps[0]?.id || null,
      domain: 'cost_estimate',
      materialId: input.materialId || params.materialId || null,
      costEstimateId: est.estimateId,
      status: est.isComplete ? 'CURRENT' : 'INPUT_INCOMPLETE',
    });
    return est;
  }

  if (name === 'compare_cost_alternatives') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const params = project.parameters;
    const mat = resolveEngineeringMaterial(params.materialId || 'aisi-4140');
    const diaM = (params.diameter || 45) / 1000;
    const lenM = (params.length || 320) / 1000;
    const partMassKg = mat ? Math.round(Math.PI * Math.pow(diaM / 2, 2) * lenM * mat.density * 1000) / 1000 : 4.0;
    return costIntelligenceService.compareCostAlternatives({
      base: {
        workspaceId: project.workspaceId || 'ws-default',
        workspaceIds: context?.workspaceIds,
        projectId: project.id,
        materialId: params.materialId || null,
        countryCode: input.countryCode || 'US',
        partMassKg,
        stockMassKg: Math.round(partMassKg * 1.28 * 1000) / 1000,
        cycleTimeMinPerPart: input.cycleTimeMinPerPart ?? 12.5,
        setupTimeMin: input.setupTimeMin ?? 45,
        actorUserId: userId,
      },
      quantities: input.quantities || [1, 25, 100],
      materialIds: input.materialIds,
      countryCodes: input.countryCodes,
    });
  }

  if (name === 'get_engineering_dependency_chain') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const comps = componentService.getComponentsByProject(project.id);
    return engineeringDependencyService.getEngineeringChainStatus(project.id, input.componentId || comps[0]?.id || null);
  }

  if (name === 'propagate_engineering_change_impact') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    const comps = componentService.getComponentsByProject(project.id);
    if (input.materialId && input.materialId !== project.parameters.materialId) {
      updateProject(
        project.id,
        { parameters: { ...project.parameters, materialId: String(input.materialId) } }
      );
    }
    return engineeringDependencyService.propagateChangeImpact({
      projectId: project.id,
      componentId: input.componentId || comps[0]?.id || null,
      changeType: input.changeType || 'material',
      reason: input.reason || `Material/parameter updated (${input.materialId || 'spec change'})`,
      actorUserId: userId,
    });
  }

  if (name === 'preview_resource_import') {
    if (!input.content || !input.resourceType) {
      return { status: 'INPUT_INCOMPLETE', missingInputs: ['resourceType', 'content'] };
    }
    return resourceGovernanceService.previewResourceImport(
      {
        resourceType: input.resourceType,
        sourceName: input.sourceName || 'copilot-import',
        sourceReference: input.sourceReference,
        format: input.format || 'csv',
        content: String(input.content),
        workspaceId: context?.workspaceIds?.[0] || 'ws-default',
      },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'approve_resource_import') {
    if (!input.batchId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['batchId'] };
    return resourceGovernanceService.approveImportBatch(
      String(input.batchId),
      {
        approveConflictRowIds: input.approveConflictRowIds,
        rejectRowIds: input.rejectRowIds,
        overwriteVerified: Boolean(input.overwriteVerified),
      },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'create_manufacturing_job') {
    if (!project) return { error: 'Valid project required.', status: 'INPUT_INCOMPLETE' };
    return manufacturingJobService.createJob(
      {
        projectId: project.id,
        componentId: input.componentId,
        componentRevision: input.componentRevision,
        processPlanId: input.processPlanId,
        machineId: input.machineId,
        materialId: input.materialId || project.parameters?.materialId,
        costEstimateId: input.costEstimateId,
        batchQuantity: input.batchQuantity || input.quantity || 25,
        priority: input.priority || 'NORMAL',
        notes: input.notes,
      },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'prepare_draft_production_routing') {
    const jobId = input.jobId || (project ? manufacturingJobService.listJobs({ projectId: project.id, workspaceIds: context?.workspaceIds })[0]?.id : null);
    if (!jobId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['jobId'] };
    return manufacturingJobService.createDraftRouting(
      String(jobId),
      { operations: input.operations, notes: input.notes },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'check_job_release_readiness') {
    const jobId = input.jobId || (project ? manufacturingJobService.listJobs({ projectId: project.id, workspaceIds: context?.workspaceIds })[0]?.id : null);
    if (!jobId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['jobId'] };
    return manufacturingJobService.checkJobReleaseBlockers(String(jobId), context?.workspaceIds);
  }

  if (name === 'record_production_execution') {
    if (!input.jobId || !input.operationCardId || !input.operatorUserId) {
      return {
        status: 'INPUT_INCOMPLETE',
        missingInputs: ['jobId', 'operationCardId', 'operatorUserId'],
      };
    }
    return manufacturingJobService.recordExecutionLog(
      {
        jobId: String(input.jobId),
        operationCardId: String(input.operationCardId),
        operatorUserId: String(input.operatorUserId),
        status: input.status || 'PARTIAL',
        actualStartAt: input.actualStartAt || new Date().toISOString(),
        actualFinishAt: input.actualFinishAt,
        qtyStarted: Number(input.qtyStarted || 0),
        qtyCompleted: Number(input.qtyCompleted || 0),
        qtyRejected: Number(input.qtyRejected || 0),
        qtyReworked: Number(input.qtyReworked || 0),
        recordedSetupTimeMin: Number(input.recordedSetupTimeMin || 0),
        recordedCycleTimeMin: Number(input.recordedCycleTimeMin || 0),
        downtimeMin: Number(input.downtimeMin || 0),
        downtimeReason: input.downtimeReason,
        notes: input.notes,
      },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'get_job_progress_and_traceability') {
    const jobId = input.jobId || (project ? manufacturingJobService.listJobs({ projectId: project.id, workspaceIds: context?.workspaceIds })[0]?.id : null);
    if (!jobId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['jobId'] };
    return manufacturingJobService.traceJobLineage(String(jobId), context?.workspaceIds);
  }

  if (name === 'evaluate_actual_vs_estimated_performance') {
    const jobId = input.jobId || (project ? manufacturingJobService.listJobs({ projectId: project.id, workspaceIds: context?.workspaceIds })[0]?.id : null);
    if (!jobId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['jobId'] };
    return actualPerformanceCostService.evaluateJobPerformanceAndActualCost(
      String(jobId),
      input.countryCode || 'US',
      context?.workspaceIds
    );
  }

  if (name === 'review_job_quality_and_ncrs') {
    const jobId = input.jobId || (project ? manufacturingJobService.listJobs({ projectId: project.id, workspaceIds: context?.workspaceIds })[0]?.id : null);
    if (!jobId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['jobId'] };
    return qualityAndNcrService.getJobQualitySummary(String(jobId), context?.workspaceIds);
  }

  if (name === 'generate_production_document') {
    const jobId = input.jobId || (project ? manufacturingJobService.listJobs({ projectId: project.id, workspaceIds: context?.workspaceIds })[0]?.id : null);
    if (!jobId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['jobId'] };
    return productionDocumentService.generateDocument(
      {
        jobId: String(jobId),
        documentType: input.documentType || 'JOB_TRAVELER',
        countryCode: input.countryCode || 'US',
      },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'register_customer_or_rfq') {
    const actor = { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds };
    let customerId = input.customerId as string | undefined;
    if (!customerId && input.companyName) {
      const cust = commercialOrderService.createCustomer({ companyName: String(input.companyName) }, actor);
      customerId = cust.id;
    }
    if (!customerId) {
      const existing = commercialOrderService.listCustomers(context?.workspaceIds);
      customerId = existing[0]?.id;
    }
    if (!customerId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['customerId or companyName'] };
    return commercialOrderService.createRfq(
      {
        customerId,
        projectId: project?.id || null,
        materialId: input.materialId || project?.parameters?.materialId || null,
        quantity: Number(input.quantity || 25),
      },
      actor
    );
  }

  if (name === 'prepare_customer_quotation') {
    const actor = { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds };
    const custList = commercialOrderService.listCustomers(context?.workspaceIds);
    const customerId = input.customerId || custList[0]?.id;
    if (!customerId) return { status: 'INPUT_INCOMPLETE', missingInputs: ['customerId'] };
    return commercialOrderService.createQuotation(
      {
        rfqId: input.rfqId || null,
        customerId,
        projectId: project?.id || null,
        countryCode: input.countryCode || 'US',
        markupPct: input.markupPct ?? 20,
      },
      actor
    );
  }

  if (name === 'create_purchase_requisition') {
    return procurementAndMrpService.createRequisition(
      {
        materialId: input.materialId || project?.parameters?.materialId || null,
        itemDescription: input.itemDescription || `Material requisition (${input.materialId || project?.parameters?.materialId || 'stock'})`,
        quantity: Number(input.quantity || 50),
        unit: input.unit || 'kg',
        jobId: input.jobId || null,
        salesOrderId: input.salesOrderId || null,
      },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'check_inventory_and_mrp') {
    const matId = input.materialId || project?.parameters?.materialId || 'aisi-4140';
    return {
      inventoryItems: inventoryLedgerService.listInventoryItems({ workspaceIds: context?.workspaceIds }),
      mrp: procurementAndMrpService.calculateMaterialRequirements({
        workspaceIds: context?.workspaceIds,
        materialId: matId,
        requiredQty: Number(input.requiredQty || input.quantity || 50),
        unit: input.unit || 'kg',
      }),
    };
  }

  if (name === 'reserve_inventory_stock') {
    if (!input.inventoryItemId || !input.quantity) {
      return { status: 'INPUT_INCOMPLETE', missingInputs: ['inventoryItemId', 'quantity'] };
    }
    return inventoryLedgerService.reserveStock(
      {
        inventoryItemId: String(input.inventoryItemId),
        salesOrderId: input.salesOrderId || null,
        jobId: input.jobId || null,
        quantity: Number(input.quantity),
      },
      { userId, role: context?.role || 'engineer', workspaceIds: context?.workspaceIds }
    );
  }

  if (name === 'review_order_fulfillment_and_supplier_kpis') {
    if (input.salesOrderId) {
      return fulfillmentAndPerformanceService.evaluateOrderFulfillmentAndCost(
        String(input.salesOrderId),
        input.countryCode || 'US',
        context?.workspaceIds
      );
    }
    if (input.supplierId) {
      return fulfillmentAndPerformanceService.getSupplierPerformance(String(input.supplierId), context?.workspaceIds);
    }
    return { status: 'INPUT_INCOMPLETE', missingInputs: ['salesOrderId or supplierId'] };
  }

  if (name === 'register_pilot_component_evaluation') {
    const wsId = context?.workspaceIds?.[0] || 'ws-default';
    if (!input.organizationId || !input.componentName) {
      return {
        status: 'INPUT_INCOMPLETE',
        missingInputs: ['organizationId', 'componentName'],
        hint: 'Provide organizationId and componentName to register a guided industrial pilot component evaluation.',
      };
    }
    return pilotDeploymentService.createComponentEvaluation({
      workspaceId: wsId,
      organizationId: String(input.organizationId),
      componentName: String(input.componentName),
      partNumber: input.partNumber ? String(input.partNumber) : undefined,
      revisionCode: input.revisionCode ? String(input.revisionCode) : 'Rev A',
      sourceOrigin: input.sourceOrigin === 'SYNTHETIC_TEST' ? 'SYNTHETIC_TEST' : 'GENUINE_PARTNER',
      projectId: project?.id,
      createdBy: userId,
      actorRole: context?.role || 'engineer',
    });
  }

  if (name === 'list_pilot_intake_and_missing_evidence') {
    const wsId = context?.workspaceIds?.[0] || 'ws-default';
    const submissions = pilotDeploymentService.listIntakeSubmissions(wsId, {
      organizationId: input.organizationId ? String(input.organizationId) : undefined,
      componentId: input.componentId ? String(input.componentId) : undefined,
    });
    const evaluations = pilotDeploymentService.listComponentEvaluations(wsId, {
      organizationId: input.organizationId ? String(input.organizationId) : undefined,
    });
    return {
      workspaceId: wsId,
      submittedFilesCount: submissions.length,
      submissions,
      evaluationsMissingEvidence: evaluations.map((e) => ({
        evaluationId: e.id,
        componentName: e.componentName,
        sourceOrigin: e.sourceOrigin,
        missingEvidence: e.missingEvidence,
      })),
    };
  }

  if (name === 'check_pilot_evaluation_stage_status') {
    const wsId = context?.workspaceIds?.[0] || 'ws-default';
    if (input.evaluationId) {
      const ev = pilotDeploymentService.getComponentEvaluation(String(input.evaluationId), wsId);
      if (!ev) return { error: 'Component evaluation not found' };
      return ev;
    }
    const evaluations = pilotDeploymentService.listComponentEvaluations(wsId, {
      organizationId: input.organizationId ? String(input.organizationId) : undefined,
    });
    return { workspaceId: wsId, count: evaluations.length, evaluations };
  }

  if (name === 'generate_pilot_evaluation_report') {
    const wsId = context?.workspaceIds?.[0] || 'ws-default';
    const evalId = input.evaluationId
      ? String(input.evaluationId)
      : pilotDeploymentService.listComponentEvaluations(wsId)[0]?.id;
    if (!evalId) {
      return { status: 'INPUT_INCOMPLETE', missingInputs: ['evaluationId'], reason: 'No pilot component evaluation found in workspace.' };
    }
    return pilotDeploymentService.generateComponentEvaluationReport(evalId, wsId);
  }

  if (name === 'get_pilot_evidence_readiness') {
    const wsId = context?.workspaceIds?.[0] || 'ws-default';
    return pilotDeploymentService.getEvidenceReadinessSummary(
      wsId,
      input.organizationId ? String(input.organizationId) : undefined
    );
  }

  return { error: `Domain tool ${name} handler not implemented.` };
}
