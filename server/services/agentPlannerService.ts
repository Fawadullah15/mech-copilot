import { getProjectById } from './projectService.js';
import { componentService } from './componentService.js';
import { cadIngestionService } from './cadIngestionService.js';

export type AgentWorkflowTemplateKey =
  | 'new_engineering_project'
  | 'component_engineering_analysis'
  | 'cad_to_manufacturing'
  | 'cam_program_inspection'
  | 'manufacturing_optimization'
  | 'change_impact_analysis'
  | 'complete_manufacturing_report'
  | 'cad_to_manufacturing_plan'
  | 'complete_manufacturing_simulation'
  | 'cost_and_process_optimization'
  | 'custom_engineering_query';

export type SqlWorkflowType =
  | 'cad_to_manufacturing_plan'
  | 'cam_program_inspection'
  | 'complete_manufacturing_simulation'
  | 'cost_and_process_optimization'
  | 'custom_engineering_query';

export interface PlannedWorkflowStepNode {
  stepKey: string;
  name: string;
  description: string;
  toolName: string;
  dependencies: string[];
  parallelGroup?: string;
  requiresApproval?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
  expectedOutput: string;
}

export interface AgentExecutionPlan {
  objective: string;
  workflowType: AgentWorkflowTemplateKey;
  sqlWorkflowType: SqlWorkflowType;
  title: string;
  projectId: string;
  componentId: string | null;
  componentRevision: string | null;
  requiredInputs: string[];
  missingInputs: string[];
  nodes: PlannedWorkflowStepNode[];
  approvalRequiredSteps: string[];
  completionConditions: string[];
  allowSyntheticDemo?: boolean;
}

export const AGENTIC_WORKFLOW_TEMPLATES: Record<AgentWorkflowTemplateKey, PlannedWorkflowStepNode[]> = {
  // Workflow A: New engineering project
  new_engineering_project: [
    {
      stepKey: 'resolve_project',
      name: 'Verify Workspace & Project',
      description: 'Confirm persisted project specification and active baseline parameters.',
      toolName: 'get_project',
      dependencies: [],
      expectedOutput: 'Persisted SQLite project record',
    },
    {
      stepKey: 'record_requirements',
      name: 'Persist Engineering Requirements',
      description: 'Record design objective and load requirements with USER_PROVIDED provenance.',
      toolName: 'record_project_requirement',
      dependencies: ['resolve_project'],
      parallelGroup: 'init',
      expectedOutput: 'Persisted requirement entry in agentic_project_contexts',
    },
    {
      stepKey: 'ensure_component',
      name: 'Initialize Tracked Component',
      description: 'Verify or create target mechanical component with Rev A baseline.',
      toolName: 'list_project_components',
      dependencies: ['resolve_project'],
      parallelGroup: 'init',
      expectedOutput: 'Project component inventory and Rev A baseline',
    },
    {
      stepKey: 'preliminary_sizing',
      name: 'Minimum Shaft Diameter Sizing',
      description: 'Calculate deterministic ASME/solid-mechanics required diameter.',
      toolName: 'calculate_required_diameter',
      dependencies: ['record_requirements', 'ensure_component'],
      expectedOutput: 'Required diameter in mm and safety margin',
    },
  ],

  // Workflow B: Complete component engineering analysis
  component_engineering_analysis: [
    {
      stepKey: 'get_project_context',
      name: 'Retrieve Project & Component Context',
      description: 'Load active project and component revision specification.',
      toolName: 'get_project',
      dependencies: [],
      parallelGroup: 'intake',
      expectedOutput: 'Project and component specifications',
    },
    {
      stepKey: 'get_material_specs',
      name: 'Retrieve Certified Material Properties',
      description: 'Fetch yield strength, tensile strength, elastic modulus, and fatigue baseline.',
      toolName: 'get_material_details',
      dependencies: [],
      parallelGroup: 'intake',
      expectedOutput: 'Verified material mechanical properties',
    },
    {
      stepKey: 'validate_inputs',
      name: 'Validate Operating Conditions & Units',
      description: 'Detect missing torque, speed, span, radial force, or safety factor inputs.',
      toolName: 'validate_engineering_inputs',
      dependencies: ['get_project_context'],
      expectedOutput: 'Input completeness and physical unit validation',
    },
    {
      stepKey: 'run_shaft_analysis',
      name: 'Full Deterministic Shaft Mechanics',
      description: 'Execute torsion, bending, Von Mises / Tresca stress, FoS, and deflection calculations.',
      toolName: 'run_complete_shaft_analysis',
      dependencies: ['validate_inputs', 'get_material_specs'],
      parallelGroup: 'mechanics_suite',
      expectedOutput: 'Saved analysis snapshot with stresses, FoS, deflection, and verdict',
    },
    {
      stepKey: 'run_fatigue_check',
      name: 'Marin & Basquin Fatigue Assessment',
      description: 'Compute modified endurance limit and finite/infinite life safety margin.',
      toolName: 'calculate_fatigue_and_stress_concentration',
      dependencies: ['validate_inputs', 'get_material_specs'],
      parallelGroup: 'mechanics_suite',
      expectedOutput: 'Marin factors and fatigue life result',
    },
    {
      stepKey: 'run_bearing_check',
      name: 'ISO 281 Bearing Life & Reactions',
      description: 'Resolve support reactions and bearing L10h / static safety.',
      toolName: 'calculate_bearing_life_and_loads',
      dependencies: ['validate_inputs', 'get_material_specs'],
      parallelGroup: 'mechanics_suite',
      expectedOutput: 'ISO 281 L10h rating life and bearing reactions',
    },
    {
      stepKey: 'validate_design',
      name: '9-Point Engineering Design Verification',
      description: 'Verify safety factor, deflection ratio, critical checks, and warnings.',
      toolName: 'validate_design_results',
      dependencies: ['run_shaft_analysis', 'run_fatigue_check', 'run_bearing_check'],
      expectedOutput: 'Pass/warning/fail matrix and limitation notes',
    },
    {
      stepKey: 'generate_report',
      name: 'Generate & Save Engineering Report',
      description: 'Persist versioned PDF/JSON engineering report under active project.',
      toolName: 'generate_complete_engineering_and_manufacturing_report',
      dependencies: ['validate_design'],
      expectedOutput: 'Persisted report ID and version number',
    },
  ],

  // Workflow C: CAD to manufacturing (strictly grounded in real files & configured pricing)
  cad_to_manufacturing: [
    {
      stepKey: 'inspect_cad_file',
      name: 'Verify Uploaded CAD Integrity & Checksum',
      description: 'Inspect CAD file SHA-256 checksum, format capability, and duplicates.',
      toolName: 'inspect_file_metadata',
      dependencies: [],
      expectedOutput: 'Verified CAD file metadata record',
    },
    {
      stepKey: 'cad_geometry',
      name: 'B-Rep Geometry & Solid Analysis',
      description: 'Run deterministic OpenCASCADE geometry analysis on uploaded CAD file.',
      toolName: 'analyze_cad_geometry',
      dependencies: ['inspect_cad_file'],
      expectedOutput: 'Solid volume, surface area, bounding box, and topology validity',
    },
    {
      stepKey: 'cad_features',
      name: 'Geometric Feature Recognition',
      description: 'Identify machinable holes, planar faces, pockets, and cylindrical steps.',
      toolName: 'recognize_cad_features',
      dependencies: ['cad_geometry'],
      parallelGroup: 'cad_downstream',
      expectedOutput: 'Recognized geometric feature list',
    },
    {
      stepKey: 'dfm_inspection',
      name: 'DFM Manufacturability Rules',
      description: 'Inspect wall thickness, tool accessibility, and corner radii.',
      toolName: 'inspect_manufacturability',
      dependencies: ['cad_geometry'],
      parallelGroup: 'cad_downstream',
      expectedOutput: 'DFM outcome and rule findings',
    },
    {
      stepKey: 'machine_compatibility',
      name: 'CNC Machine Envelope Matching',
      description: 'Filter compatible CNC machines by travel limits, RPM, and spindle power.',
      toolName: 'check_machine_compatibility',
      dependencies: ['cad_geometry'],
      parallelGroup: 'resource_matching',
      expectedOutput: 'Compatible CNC machine list',
    },
    {
      stepKey: 'cutting_tools',
      name: 'Cutting Tool & Holder Search',
      description: 'Select compatible cutting tools and toolholders from catalog.',
      toolName: 'list_cutting_tools',
      dependencies: ['dfm_inspection'],
      parallelGroup: 'resource_matching',
      expectedOutput: 'Tooling and holder candidates',
    },
    {
      stepKey: 'process_planning',
      name: 'Generate CNC Manufacturing Process Plan',
      description: 'Generate operation sequence, speeds/feeds, and documented cycle-time estimates.',
      toolName: 'generate_process_plan',
      dependencies: ['cad_features', 'dfm_inspection', 'machine_compatibility', 'cutting_tools'],
      expectedOutput: 'Persisted process plan ID and cycle-time breakdown',
    },
    {
      stepKey: 'pricing_check',
      name: 'Check Pricing & Cost Estimate',
      description: 'Evaluate configured regional rates vs missing pricing records.',
      toolName: 'estimate_manufacturing_cost',
      dependencies: ['process_planning'],
      expectedOutput: 'Conditional cost breakdown or explicit missing pricing gaps',
    },
  ],

  // Workflow D: CAM program inspection
  cam_program_inspection: [
    {
      stepKey: 'inspect_cam_file',
      name: 'Verify Uploaded NC / G-Code Program',
      description: 'Locate uploaded G-code program and inspect SHA-256 integrity.',
      toolName: 'inspect_file_metadata',
      dependencies: [],
      expectedOutput: 'Verified NC program file record',
    },
    {
      stepKey: 'gcode_parsing',
      name: 'Parse G-Code & Detect Rapid / Syntax Risks',
      description: 'Identify dialect, unsupported M/G commands, modal states, and rapid plunges.',
      toolName: 'inspect_gcode_program',
      dependencies: ['inspect_cam_file'],
      parallelGroup: 'cam_checks',
      expectedOutput: 'CAM inspection summary with unsupported commands and warnings',
    },
    {
      stepKey: 'machine_compatibility',
      name: 'Check Machine & Tool Compatibility',
      description: 'Validate programmed bounds and RPM against machine catalog.',
      toolName: 'check_machine_compatibility',
      dependencies: ['inspect_cam_file'],
      parallelGroup: 'cam_checks',
      expectedOutput: 'Machine envelope and spindle check',
    },
    {
      stepKey: 'simulation_run',
      name: 'Conditional CNC Simulation Check',
      description: 'Run collision and stock removal simulation when setup/prerequisites exist.',
      toolName: 'run_cnc_simulation',
      dependencies: ['gcode_parsing', 'machine_compatibility'],
      expectedOutput: 'Collision check, material removal, and limitations',
    },
  ],

  // Workflow E: Manufacturing optimization
  manufacturing_optimization: [
    {
      stepKey: 'get_project_context',
      name: 'Retrieve Geometry & Requirements',
      description: 'Inspect active component geometry and engineering specifications.',
      toolName: 'get_project',
      dependencies: [],
      parallelGroup: 'opt_intake',
      expectedOutput: 'Active project & component requirements',
    },
    {
      stepKey: 'list_machines',
      name: 'Inventory CNC Machines & Resources',
      description: 'Load available 2-axis lathe, 3-axis VMC, and 5-axis machines.',
      toolName: 'list_cnc_machines',
      dependencies: [],
      parallelGroup: 'opt_intake',
      expectedOutput: 'Machine capability catalog',
    },
    {
      stepKey: 'pricing_check',
      name: 'Check Pricing Rate Completeness',
      description: 'Inspect configured shop-floor hourly and material rates.',
      toolName: 'check_pricing_completeness',
      dependencies: [],
      parallelGroup: 'opt_intake',
      expectedOutput: 'Configured vs missing pricing summary',
    },
    {
      stepKey: 'compare_strategies',
      name: 'Evaluate Alternative Manufacturing Strategies',
      description: 'Compare setups, tool changes, cycle time, and material waste trade-offs.',
      toolName: 'compare_manufacturing_strategies',
      dependencies: ['get_project_context', 'list_machines'],
      expectedOutput: 'Ranked strategy comparison with engineering rationale',
    },
    {
      stepKey: 'process_planning',
      name: 'Prepare Proposed Optimized Process Plan',
      description: 'Build draft proposed manufacturing plan preserving approved baseline.',
      toolName: 'generate_process_plan',
      dependencies: ['compare_strategies', 'pricing_check'],
      expectedOutput: 'Draft proposed plan ID',
    },
    {
      stepKey: 'handoff_approval',
      name: 'Engineer Approval Gate for Plan Replacement',
      description: 'Require explicit human confirmation before approving or replacing an existing production plan.',
      toolName: 'approve_manufacturing_handoff',
      dependencies: ['process_planning'],
      requiresApproval: true,
      expectedOutput: 'Signed engineer handoff decision',
    },
  ],

  // Workflow F: Project continuation & change impact analysis
  change_impact_analysis: [
    {
      stepKey: 'get_project_context',
      name: 'Inspect Active Component Revision Baseline',
      description: 'Retrieve current active component revision, material, and saved analyses.',
      toolName: 'get_project',
      dependencies: [],
      expectedOutput: 'Baseline revision and parameter snapshot',
    },
    {
      stepKey: 'mark_stale',
      name: 'Flag Dependent Results & Plans Stale',
      description: 'Mark upstream analyses, DFM, process plans, and reports outdated in persistent memory.',
      toolName: 'mark_dependent_artifacts_stale',
      dependencies: ['get_project_context'],
      expectedOutput: 'Stale artifact inventory in agentic_project_contexts',
    },
    {
      stepKey: 'update_material',
      name: 'Apply Material / Parameter Change',
      description: 'Select certified replacement material cleanly into draft state.',
      toolName: 'select_material',
      dependencies: ['mark_stale'],
      expectedOutput: 'Selected replacement material properties',
    },
    {
      stepKey: 'create_draft_revision',
      name: 'Preserve Baseline & Create Draft Component Revision',
      description: 'Create non-destructive draft revision so previously approved revisions remain immutable.',
      toolName: 'create_component_revision',
      dependencies: ['update_material'],
      expectedOutput: 'New component revision code (e.g. Rev B/C)',
    },
    {
      stepKey: 'recalc_shaft',
      name: 'Re-run Deterministic Shaft Calculations',
      description: 'Recompute Von Mises stress, factor of safety, and deflection under updated material.',
      toolName: 'run_complete_shaft_analysis',
      dependencies: ['create_draft_revision'],
      parallelGroup: 'impact_recalc',
      expectedOutput: 'Updated analysis run snapshot',
    },
    {
      stepKey: 'recalc_fatigue',
      name: 'Re-run Marin & Fatigue Assessment',
      description: 'Evaluate updated material endurance and safety margins.',
      toolName: 'calculate_fatigue_and_stress_concentration',
      dependencies: ['create_draft_revision'],
      parallelGroup: 'impact_recalc',
      expectedOutput: 'Updated fatigue evaluation',
    },
    {
      stepKey: 'recheck_pricing',
      name: 'Assess Pricing & Impact Summary',
      description: 'Verify material pricing completeness and summarize delta impact.',
      toolName: 'check_pricing_completeness',
      dependencies: ['recalc_shaft', 'recalc_fatigue'],
      expectedOutput: 'Change impact verification summary',
    },
  ],

  // Workflow G: Final unified engineering & manufacturing report
  complete_manufacturing_report: [
    {
      stepKey: 'retrieve_history',
      name: 'Aggregate Complete Project History',
      description: 'Gather revisions, calculations, DFM, process plans, CAM, and simulations.',
      toolName: 'retrieve_project_history',
      dependencies: [],
      parallelGroup: 'report_gather',
      expectedOutput: 'Complete chronological project history',
    },
    {
      stepKey: 'list_files',
      name: 'Inventory Uploaded CAD/CAM Evidence',
      description: 'Collect SHA-256 verified file attachments and processing status.',
      toolName: 'list_project_files',
      dependencies: [],
      parallelGroup: 'report_gather',
      expectedOutput: 'Verified project files list',
    },
    {
      stepKey: 'pricing_check',
      name: 'Audit Pricing & Cost Assumptions',
      description: 'Distinguish configured shop rates from missing pricing records.',
      toolName: 'check_pricing_completeness',
      dependencies: [],
      parallelGroup: 'report_gather',
      expectedOutput: 'Configured vs unconfigured pricing audit',
    },
    {
      stepKey: 'check_gdt',
      name: 'Verify GD&T & Drawing Readiness',
      description: 'Check ISO GPS feature control frames and 9-point verification matrix.',
      toolName: 'check_gdt_and_drawing',
      dependencies: ['retrieve_history'],
      expectedOutput: 'GD&T and drawing readiness status',
    },
    {
      stepKey: 'compile_report',
      name: 'Compile & Persist Traceable Report',
      description: 'Generate PDF/JSON report stating verified results and explicit missing evidence.',
      toolName: 'generate_complete_engineering_and_manufacturing_report',
      dependencies: ['retrieve_history', 'list_files', 'pricing_check', 'check_gdt'],
      expectedOutput: 'Saved versioned report record in SQLite',
    },
  ],

  // Legacy Phase 9 templates retained for full backward compatibility
  cad_to_manufacturing_plan: [
    { stepKey: 'cad_geometry', name: 'B-Rep Geometry Analysis', description: 'Analyze CAD solid topology, volume, and bounding box.', toolName: 'analyze_cad_geometry', dependencies: [], expectedOutput: 'CAD B-Rep summary' },
    { stepKey: 'dfm_inspection', name: 'DFM Manufacturability Inspection', description: 'Verify wall thickness and tool access.', toolName: 'inspect_manufacturability', dependencies: ['cad_geometry'], expectedOutput: 'DFM outcome' },
    { stepKey: 'material_selection', name: 'Material Selection', description: 'Select industrial material from verified catalog.', toolName: 'select_material', dependencies: ['dfm_inspection'], expectedOutput: 'Selected material' },
    { stepKey: 'machine_selection', name: 'Machine Compatibility Check', description: 'Evaluate machine envelope and power limits.', toolName: 'select_cnc_machine', dependencies: ['material_selection'], expectedOutput: 'Selected CNC machine' },
    { stepKey: 'process_planning', name: 'Process Planning & Sequencing', description: 'Generate 12-stage CNC routing and time estimate.', toolName: 'generate_process_plan', dependencies: ['machine_selection'], expectedOutput: 'Process plan & cycle time' },
    { stepKey: 'simulation_config', name: 'Virtual Setup Configuration', description: 'Mount workpiece in Kurt DX6 vise.', toolName: 'configure_cnc_simulation', dependencies: ['process_planning'], expectedOutput: 'Simulation configuration' },
    { stepKey: 'simulation_run', name: 'Kinematic & Collision Simulation', description: 'Verify toolpath clearance and swept volume.', toolName: 'run_cnc_simulation', dependencies: ['simulation_config'], expectedOutput: 'Collision and removal verdict' },
  ],
  complete_manufacturing_simulation: [
    { stepKey: 'simulation_config', name: 'Virtual Setup Configuration', description: 'Configure machine, fixtures, and stock.', toolName: 'configure_cnc_simulation', dependencies: [], expectedOutput: 'Simulation setup ID' },
    { stepKey: 'simulation_run', name: 'High-Fidelity CNC Simulation', description: 'Run collision detection, material removal, and deviation.', toolName: 'run_cnc_simulation', dependencies: ['simulation_config'], expectedOutput: 'Simulation job verdict' },
    { stepKey: 'stability_analysis', name: 'Cutting Stability Evaluation', description: 'Evaluate regenerative chatter boundaries.', toolName: 'evaluate_machining_stability', dependencies: ['simulation_run'], expectedOutput: 'Stability lobe status or INSUFFICIENT_DATA' },
  ],
  cost_and_process_optimization: [
    { stepKey: 'process_planning', name: 'Process Plan Evaluation', description: 'Calculate cycle times and setup overhead.', toolName: 'generate_process_plan', dependencies: [], expectedOutput: 'Cycle time estimate' },
  ],
  custom_engineering_query: [
    { stepKey: 'cad_geometry', name: 'Geometry Extraction', description: 'Extract dimensions from CAD part.', toolName: 'analyze_cad_geometry', dependencies: [], expectedOutput: 'CAD geometry summary' },
  ],
};

function mapToSqlWorkflowType(tpl: AgentWorkflowTemplateKey): SqlWorkflowType {
  switch (tpl) {
    case 'cam_program_inspection':
      return 'cam_program_inspection';
    case 'cad_to_manufacturing':
    case 'cad_to_manufacturing_plan':
      return 'cad_to_manufacturing_plan';
    case 'complete_manufacturing_simulation':
      return 'complete_manufacturing_simulation';
    case 'manufacturing_optimization':
    case 'cost_and_process_optimization':
      return 'cost_and_process_optimization';
    default:
      return 'custom_engineering_query';
  }
}

export class AgentPlannerService {
  public inferTemplateFromPrompt(objective: string): AgentWorkflowTemplateKey {
    const low = objective.toLowerCase();
    if (/create .*project|new .*project|initialize .*project/.test(low)) return 'new_engineering_project';
    if (/change .*material|replace .*material|material change|impact|update everything affected/.test(low)) {
      return 'change_impact_analysis';
    }
    if (/(step|iges|cad).*(manufacturing|process plan)|prepare a manufacturing plan|analyze this step file/.test(low)) {
      return 'cad_to_manufacturing';
    }
    if (/cam program|g-code|gcode|nc program|safe to review for production/.test(low)) {
      return 'cam_program_inspection';
    }
    if (/better manufacturing strategy|optimize|compare .*strategy|optimization/.test(low)) {
      return 'manufacturing_optimization';
    }
    if (/complete engineering and manufacturing report|final.*report|prepare the complete .*report/.test(low)) {
      return 'complete_manufacturing_report';
    }
    if (/analyze this shaft|operating conditions|stress|safety factor|fatigue|bearing/.test(low)) {
      return 'component_engineering_analysis';
    }
    return 'component_engineering_analysis';
  }

  public createStructuredPlan(input: {
    projectId: string;
    objective?: string;
    workflowType?: AgentWorkflowTemplateKey;
    title?: string;
    componentId?: string | null;
    componentRevision?: string | null;
    inputParameters?: Record<string, any>;
    /**
     * Postgres mode (Phase 5): caller preloads project/components/files
     * from PG services so planning never reads the SQLite store. When
     * omitted, the SQLite lookups below run exactly as before.
     */
    preloadedContext?: {
      project: any | null;
      components: any[];
      files: any[];
    };
  }): AgentExecutionPlan {
    const workflowType: AgentWorkflowTemplateKey =
      input.workflowType && AGENTIC_WORKFLOW_TEMPLATES[input.workflowType]
        ? input.workflowType
        : this.inferTemplateFromPrompt(input.objective || '');

    const templateNodes = AGENTIC_WORKFLOW_TEMPLATES[workflowType];
    const project = input.preloadedContext ? input.preloadedContext.project : getProjectById(input.projectId);
    const comps = input.preloadedContext
      ? input.preloadedContext.components
      : project
        ? componentService.getComponentsByProject(project.id)
        : [];
    const activeComp =
      (input.componentId ? comps.find((c) => c.id === input.componentId) : null) ||
      comps.find((c) => c.componentType === 'shaft') ||
      comps[0] ||
      null;

    const files = input.preloadedContext
      ? input.preloadedContext.files
      : project
        ? cadIngestionService.listProjectFiles(project.id)
        : [];
    const hasCadFile =
      Boolean(input.inputParameters?.fileId || input.inputParameters?.cadFileId) ||
      files.some((f: any) => !String(f.originalFilename || '').match(/\.(nc|ngc|tap|gcode|mpf)$/i));
    const hasGcodeFile =
      Boolean(input.inputParameters?.gcodeFileId || input.inputParameters?.fileId) ||
      files.some((f: any) => String(f.originalFilename || '').match(/\.(nc|ngc|tap|gcode|mpf)$/i));

    const requiredInputs: string[] = ['projectId'];
    const missingInputs: string[] = [];

    if (!project) missingInputs.push(`Valid active project (${input.projectId})`);
    if (workflowType === 'cad_to_manufacturing') {
      requiredInputs.push('uploaded STEP/IGES/STL/DXF CAD file');
      if (!hasCadFile) missingInputs.push('Uploaded CAD file for geometric B-Rep and DFM inspection');
    }
    if (workflowType === 'cam_program_inspection') {
      requiredInputs.push('uploaded G-code program (.nc/.ngc/.tap/.gcode)');
      if (!hasGcodeFile && !input.inputParameters?._allowSyntheticDemo) {
        missingInputs.push('Uploaded CNC G-code file');
      }
    }
    if (workflowType === 'component_engineering_analysis') {
      requiredInputs.push('torqueNm', 'rpm', 'materialId', 'safetyFactor');
      const p = { ...(project?.parameters || {}), ...(input.inputParameters || {}) };
      if (p.torque === undefined && p.torqueNm === undefined) missingInputs.push('Transmitted torque (N·m)');
      if (p.rpm === undefined) missingInputs.push('Operating speed (RPM)');
    }

    const legacyPermitsDemo =
      (workflowType === 'cad_to_manufacturing_plan' ||
        workflowType === 'complete_manufacturing_simulation' ||
        workflowType === 'cost_and_process_optimization' ||
        workflowType === 'custom_engineering_query') &&
      input.inputParameters?.strictVerification !== true;

    const approvalRequiredSteps = templateNodes.filter((n) => n.requiresApproval).map((n) => n.stepKey);

    return {
      objective: input.objective || input.title || `Execute ${workflowType.replace(/_/g, ' ')}`,
      workflowType,
      sqlWorkflowType: mapToSqlWorkflowType(workflowType),
      title: input.title || `Workflow: ${workflowType.replace(/_/g, ' ').toUpperCase()}`,
      projectId: input.projectId,
      componentId: activeComp?.id || null,
      componentRevision: input.componentRevision || activeComp?.activeRevision || null,
      requiredInputs,
      missingInputs,
      nodes: templateNodes,
      approvalRequiredSteps,
      completionConditions: [
        'All planned tool invocations completed or explicitly marked with honest missing-input/warning verification statuses',
        'Zero fabricated calculations or unverified synthetic defaults presented as verified data',
        'Results persisted to SQLite under project and component revision',
      ],
      allowSyntheticDemo: legacyPermitsDemo,
    };
  }
}

export const agentPlannerService = new AgentPlannerService();
