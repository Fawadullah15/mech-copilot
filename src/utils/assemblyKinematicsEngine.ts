import * as THREE from 'three';
import {
  GEAR_CENTER_DISTANCE,
  INPUT_GEAR_TEETH,
  OUTPUT_GEAR_TEETH,
} from './defaultDemoAssembly';

export type JointType = 'fixed' | 'revolute' | 'prismatic' | 'gear_coupling';

export interface AssemblyJointDefinition {
  id: string;
  name: string;
  type: JointType;
  parentComponent: string;
  childComponent: string;
  origin: [number, number, number];
  axis: [number, number, number];
  minLimit?: number | null; // deg for revolute, mm for prismatic
  maxLimit?: number | null;
  // Gear coupling specific fields
  inputJointId?: string | null;
  outputJointId?: string | null;
  inputTeeth?: number | null;
  outputTeeth?: number | null;
  isExternalMesh?: boolean;
}

export interface MotionDriverDefinition {
  id: string;
  jointId: string;
  driverType: 'revolute_rpm' | 'prismatic_linear';
  rpm?: number; // for revolute_rpm
  velocityMmPerSec?: number; // for prismatic_linear
  initialValue?: number; // deg or mm
  direction: 1 | -1;
  durationSec?: number | null;
  maxTravelMm?: number | null;
}

export interface AssemblyKinematicsConfig {
  id: string;
  name: string;
  cadFileId?: string | null;
  sourceRevisionHash?: string | null;
  revisionNumber: number;
  status: 'VALID' | 'NEEDS_REVIEW';
  joints: AssemblyJointDefinition[];
  drivers: MotionDriverDefinition[];
}

export interface JointRuntimeState {
  jointId: string;
  name: string;
  type: JointType;
  currentValue: number; // deg for revolute, mm for prismatic, ratio for gear_coupling
  unit: 'deg' | 'mm' | 'ratio' | 'fixed';
  effectiveRpm?: number;
  clampedToLimit: boolean;
}

export interface ComponentWorldTransform {
  name: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  matrixElements: number[];
}

export interface KinematicsValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  orderedJointIds: string[];
}

export interface KinematicsSolveResult {
  valid: boolean;
  errors: string[];
  elapsedSeconds: number;
  jointStates: Record<string, JointRuntimeState>;
  componentTransforms: Record<string, ComponentWorldTransform>;
}

function normalizeAxis(axis: [number, number, number]): THREE.Vector3 | null {
  const v = new THREE.Vector3(axis[0], axis[1], axis[2]);
  const len = v.length();
  if (!Number.isFinite(len) || len < 1e-8) return null;
  return v.divideScalar(len);
}

function makeTransformAboutOrigin(
  origin: [number, number, number],
  axis: THREE.Vector3,
  angleRad: number,
  translationMm = 0
): THREE.Matrix4 {
  const mat = new THREE.Matrix4();
  if (Math.abs(angleRad) > 1e-10) {
    const tNeg = new THREE.Matrix4().makeTranslation(-origin[0], -origin[1], -origin[2]);
    const rot = new THREE.Matrix4().makeRotationAxis(axis, angleRad);
    const tPos = new THREE.Matrix4().makeTranslation(origin[0], origin[1], origin[2]);
    mat.multiply(tPos).multiply(rot).multiply(tNeg);
  }
  if (Math.abs(translationMm) > 1e-10) {
    const trans = new THREE.Matrix4().makeTranslation(
      axis.x * translationMm,
      axis.y * translationMm,
      axis.z * translationMm
    );
    mat.premultiply(trans);
  }
  return mat;
}

export function validateAssemblyKinematics(
  config: AssemblyKinematicsConfig,
  availableComponents?: string[]
): KinematicsValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const compSet = availableComponents ? new Set(availableComponents) : null;

  if (compSet && compSet.size <= 1) {
    errors.push('Single-solid geometry has fewer than 2 distinct assembly components; multi-component joints cannot be defined.');
  }

  const jointById = new Map<string, AssemblyJointDefinition>();
  const childDriverCount = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  const jointNames = new Set<string>();

  for (const j of config.joints) {
    if (!j.name?.trim()) {
      errors.push(`Joint '${j.id}' must have a name.`);
    } else if (jointNames.has(j.name.trim())) {
      errors.push(`Duplicate joint name '${j.name}'.`);
    } else {
      jointNames.add(j.name.trim());
    }

    if (jointById.has(j.id)) {
      errors.push(`Duplicate joint ID '${j.id}'.`);
    }
    jointById.set(j.id, j);

    if (j.type === 'gear_coupling') {
      if (!j.inputJointId || !j.outputJointId) {
        errors.push(`Gear coupling '${j.name}' must select both an input revolute joint and an output revolute joint.`);
      } else if (j.inputJointId === j.outputJointId) {
        errors.push(`Gear coupling '${j.name}' cannot couple a joint to itself.`);
      }
      if (!j.inputTeeth || j.inputTeeth <= 0 || !Number.isFinite(j.inputTeeth)) {
        errors.push(`Gear coupling '${j.name}' requires a positive input tooth count.`);
      }
      if (!j.outputTeeth || j.outputTeeth <= 0 || !Number.isFinite(j.outputTeeth)) {
        errors.push(`Gear coupling '${j.name}' requires a positive output tooth count.`);
      }
      continue;
    }

    if (!j.parentComponent || !j.childComponent) {
      errors.push(`Joint '${j.name}' requires both a parent and a child component.`);
      continue;
    }
    if (j.parentComponent === j.childComponent) {
      errors.push(`Joint '${j.name}' cannot connect '${j.parentComponent}' to itself.`);
    }
    if (compSet) {
      if (!compSet.has(j.parentComponent)) {
        errors.push(`Joint '${j.name}' references missing parent component '${j.parentComponent}'.`);
      }
      if (!compSet.has(j.childComponent)) {
        errors.push(`Joint '${j.name}' references missing child component '${j.childComponent}'.`);
      }
    }

    if ((j.type === 'revolute' || j.type === 'prismatic') && !normalizeAxis(j.axis)) {
      errors.push(`Joint '${j.name}' has an invalid zero-length axis [${j.axis.join(', ')}].`);
    }

    if (
      j.minLimit != null &&
      j.maxLimit != null &&
      Number.isFinite(j.minLimit) &&
      Number.isFinite(j.maxLimit) &&
      j.minLimit > j.maxLimit
    ) {
      errors.push(`Joint '${j.name}' has conflicting limits: min (${j.minLimit}) > max (${j.maxLimit}).`);
    }

    const prevCount = childDriverCount.get(j.childComponent) || 0;
    if (prevCount >= 1) {
      errors.push(
        `Conflicting constraint: component '${j.childComponent}' is already driven as a child by another joint. Tree-shaped assemblies allow at most one parent joint per child component.`
      );
    }
    childDriverCount.set(j.childComponent, prevCount + 1);

    if (!adjacency.has(j.parentComponent)) adjacency.set(j.parentComponent, []);
    adjacency.get(j.parentComponent)!.push(j.childComponent);
  }

  // Validate gear couplings reference valid revolute joints
  for (const j of config.joints) {
    if (j.type !== 'gear_coupling') continue;
    const inJ = j.inputJointId ? jointById.get(j.inputJointId) : undefined;
    const outJ = j.outputJointId ? jointById.get(j.outputJointId) : undefined;
    if (!inJ || inJ.type !== 'revolute') {
      errors.push(`Gear coupling '${j.name}' input joint must be a valid revolute joint.`);
    }
    if (!outJ || outJ.type !== 'revolute') {
      errors.push(`Gear coupling '${j.name}' output joint must be a valid revolute joint.`);
    }
  }

  // Validate motion drivers
  const drivenJoints = new Set<string>();
  for (const d of config.drivers) {
    const targetJoint = jointById.get(d.jointId);
    if (!targetJoint) {
      errors.push(`Motion driver '${d.id}' references unknown joint '${d.jointId}'.`);
      continue;
    }
    if (drivenJoints.has(d.jointId)) {
      errors.push(`Joint '${targetJoint.name}' has multiple conflicting motion drivers.`);
    }
    drivenJoints.add(d.jointId);

    if (d.driverType === 'revolute_rpm') {
      if (targetJoint.type !== 'revolute') {
        errors.push(`Revolute RPM driver '${d.id}' cannot be assigned to '${targetJoint.type}' joint '${targetJoint.name}'.`);
      }
      if (d.rpm === undefined || !Number.isFinite(d.rpm)) {
        errors.push(`Motion driver '${d.id}' has invalid RPM value.`);
      }
    }
    if (d.driverType === 'prismatic_linear') {
      if (targetJoint.type !== 'prismatic') {
        errors.push(`Prismatic linear driver '${d.id}' cannot be assigned to '${targetJoint.type}' joint '${targetJoint.name}'.`);
      }
      if (d.velocityMmPerSec === undefined || !Number.isFinite(d.velocityMmPerSec)) {
        errors.push(`Motion driver '${d.id}' has invalid linear velocity value.`);
      }
    }
    if (d.durationSec != null && (!Number.isFinite(d.durationSec) || d.durationSec < 0)) {
      errors.push(`Motion driver '${d.id}' has invalid negative duration.`);
    }
  }

  // Detect unsupported constraint cycles via DFS
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const orderedComponents: string[] = [];

  const dfs = (node: string): boolean => {
    if (visiting.has(node)) return false;
    if (visited.has(node)) return true;
    visiting.add(node);
    for (const next of adjacency.get(node) || []) {
      if (!dfs(next)) return false;
    }
    visiting.delete(node);
    visited.add(node);
    orderedComponents.push(node);
    return true;
  };

  const allNodes = new Set<string>();
  for (const j of config.joints) {
    if (j.type !== 'gear_coupling') {
      allNodes.add(j.parentComponent);
      allNodes.add(j.childComponent);
    }
  }
  for (const node of allNodes) {
    if (!visited.has(node) && !dfs(node)) {
      errors.push(`Unsupported constraint cycle detected involving component '${node}'. Closed-loop linkages are not supported.`);
      break;
    }
  }

  // Topological order of joints (parents before children)
  const rank = new Map<string, number>();
  const topo = [...orderedComponents].reverse();
  topo.forEach((c, idx) => rank.set(c, idx));

  const nonCoupling = config.joints
    .filter((j) => j.type !== 'gear_coupling')
    .sort((a, b) => (rank.get(a.childComponent) ?? 0) - (rank.get(b.childComponent) ?? 0));
  const couplings = config.joints.filter((j) => j.type === 'gear_coupling');

  if (config.status === 'NEEDS_REVIEW') {
    warnings.push('Source CAD revision changed; verify joint origins, axes, and component mappings.');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    orderedJointIds: [...nonCoupling.map((j) => j.id), ...couplings.map((j) => j.id)],
  };
}

export function solveAssemblyKinematicsAtTime(
  config: AssemblyKinematicsConfig,
  elapsedSeconds: number,
  availableComponents: string[]
): KinematicsSolveResult {
  const validation = validateAssemblyKinematics(config, availableComponents);
  const identity = new THREE.Matrix4();
  const componentMatrices = new Map<string, THREE.Matrix4>();
  for (const name of availableComponents) {
    componentMatrices.set(name, identity.clone());
  }

  if (!validation.valid) {
    const emptyTransforms: Record<string, ComponentWorldTransform> = {};
    for (const name of availableComponents) {
      emptyTransforms[name] = {
        name,
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        matrixElements: identity.elements.slice(),
      };
    }
    return {
      valid: false,
      errors: validation.errors,
      elapsedSeconds,
      jointStates: {},
      componentTransforms: emptyTransforms,
    };
  }

  const jointById = new Map(config.joints.map((j) => [j.id, j]));
  const driverByJointId = new Map(config.drivers.map((d) => [d.jointId, d]));
  const jointScalarDegOrMm = new Map<string, number>();
  const jointEffectiveRpm = new Map<string, number>();
  const jointClamped = new Map<string, boolean>();
  const jointStates: Record<string, JointRuntimeState> = {};

  // 1. Evaluate directly driven revolute & prismatic joints from t = elapsedSeconds (zero drift)
  for (const j of config.joints) {
    if (j.type === 'gear_coupling') continue;
    const drv = driverByJointId.get(j.id);
    if (!drv) {
      jointScalarDegOrMm.set(j.id, 0);
      jointEffectiveRpm.set(j.id, 0);
      jointClamped.set(j.id, false);
      continue;
    }

    const activeTime = drv.durationSec != null ? Math.min(elapsedSeconds, drv.durationSec) : elapsedSeconds;
    let rawVal = drv.initialValue || 0;
    if (drv.driverType === 'revolute_rpm') {
      const rpm = (drv.rpm || 0) * drv.direction;
      rawVal += (rpm * 360 / 60) * activeTime;
      jointEffectiveRpm.set(j.id, rpm);
    } else if (drv.driverType === 'prismatic_linear') {
      const vel = (drv.velocityMmPerSec || 0) * drv.direction;
      let delta = vel * activeTime;
      if (drv.maxTravelMm != null && Math.abs(delta) > drv.maxTravelMm) {
        delta = Math.sign(delta) * drv.maxTravelMm;
      }
      rawVal += delta;
    }

    let clamped = false;
    if (j.minLimit != null && rawVal < j.minLimit) {
      rawVal = j.minLimit;
      clamped = true;
    }
    if (j.maxLimit != null && rawVal > j.maxLimit) {
      rawVal = j.maxLimit;
      clamped = true;
    }
    jointScalarDegOrMm.set(j.id, rawVal);
    jointClamped.set(j.id, clamped);
  }

  // 2. Evaluate gear couplings (Output = Input * inputTeeth / outputTeeth, reversed if external)
  for (const j of config.joints) {
    if (j.type !== 'gear_coupling') continue;
    const inId = j.inputJointId!;
    const outId = j.outputJointId!;
    const outJoint = jointById.get(outId)!;
    const zIn = j.inputTeeth!;
    const zOut = j.outputTeeth!;
    const sign = j.isExternalMesh === false ? 1 : -1;
    const ratio = sign * (zIn / zOut);

    const inAngle = jointScalarDegOrMm.get(inId) || 0;
    const inRpm = jointEffectiveRpm.get(inId) || 0;
    let outAngle = inAngle * ratio;
    let clamped = false;
    if (outJoint.minLimit != null && outAngle < outJoint.minLimit) {
      outAngle = outJoint.minLimit;
      clamped = true;
    }
    if (outJoint.maxLimit != null && outAngle > outJoint.maxLimit) {
      outAngle = outJoint.maxLimit;
      clamped = true;
    }
    jointScalarDegOrMm.set(outId, outAngle);
    jointEffectiveRpm.set(outId, inRpm * ratio);
    jointClamped.set(outId, clamped);

    jointStates[j.id] = {
      jointId: j.id,
      name: j.name,
      type: j.type,
      currentValue: Number(ratio.toFixed(4)),
      unit: 'ratio',
      effectiveRpm: Number((inRpm * ratio).toFixed(2)),
      clampedToLimit: false,
    };
  }

  // 3. Propagate hierarchical transforms in topological parent -> child order
  for (const jId of validation.orderedJointIds) {
    const j = jointById.get(jId)!;
    if (j.type === 'gear_coupling') continue;

    const parentMat = componentMatrices.get(j.parentComponent) || identity;
    const val = jointScalarDegOrMm.get(j.id) || 0;
    const clamped = jointClamped.get(j.id) || false;
    let localMat = identity.clone();

    if (j.type === 'revolute') {
      const axisVec = normalizeAxis(j.axis)!;
      localMat = makeTransformAboutOrigin(j.origin, axisVec, THREE.MathUtils.degToRad(val), 0);
      jointStates[j.id] = {
        jointId: j.id,
        name: j.name,
        type: j.type,
        currentValue: Number(val.toFixed(2)),
        unit: 'deg',
        effectiveRpm: Number((jointEffectiveRpm.get(j.id) || 0).toFixed(2)),
        clampedToLimit: clamped,
      };
    } else if (j.type === 'prismatic') {
      const axisVec = normalizeAxis(j.axis)!;
      localMat = makeTransformAboutOrigin(j.origin, axisVec, 0, val);
      jointStates[j.id] = {
        jointId: j.id,
        name: j.name,
        type: j.type,
        currentValue: Number(val.toFixed(2)),
        unit: 'mm',
        clampedToLimit: clamped,
      };
    } else {
      jointStates[j.id] = {
        jointId: j.id,
        name: j.name,
        type: j.type,
        currentValue: 0,
        unit: 'fixed',
        clampedToLimit: false,
      };
    }

    const childWorld = new THREE.Matrix4().multiplyMatrices(parentMat, localMat);
    componentMatrices.set(j.childComponent, childWorld);
  }

  const componentTransforms: Record<string, ComponentWorldTransform> = {};
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();

  for (const name of availableComponents) {
    const m = componentMatrices.get(name) || identity;
    m.decompose(pos, quat, scl);
    componentTransforms[name] = {
      name,
      position: [pos.x, pos.y, pos.z],
      quaternion: [quat.x, quat.y, quat.z, quat.w],
      matrixElements: m.elements.slice(),
    };
  }

  return {
    valid: true,
    errors: [],
    elapsedSeconds,
    jointStates,
    componentTransforms,
  };
}

export function createDefaultDemoKinematicsConfig(): AssemblyKinematicsConfig {
  return {
    id: 'demo-kinematics-two-gear',
    name: 'Two-Gear Meshing Transmission Kinematics',
    cadFileId: null,
    sourceRevisionHash: null,
    revisionNumber: 1,
    status: 'VALID',
    joints: [
      {
        id: 'j-input-gear-rev',
        name: 'Input Pinion Revolute',
        type: 'revolute',
        parentComponent: 'Gearbox_Base',
        childComponent: 'Input_Pinion_Gear',
        origin: [0, 0, 0],
        axis: [1, 0, 0],
        minLimit: null,
        maxLimit: null,
      },
      {
        id: 'j-input-shaft-fixed',
        name: 'Input Shaft Lock',
        type: 'fixed',
        parentComponent: 'Input_Pinion_Gear',
        childComponent: 'Input_Shaft',
        origin: [0, 0, 0],
        axis: [1, 0, 0],
      },
      {
        id: 'j-output-gear-rev',
        name: 'Output Bull Revolute',
        type: 'revolute',
        parentComponent: 'Gearbox_Base',
        childComponent: 'Output_Bull_Gear',
        origin: [0, 0, GEAR_CENTER_DISTANCE],
        axis: [1, 0, 0],
        minLimit: null,
        maxLimit: null,
      },
      {
        id: 'j-output-shaft-fixed',
        name: 'Output Shaft Lock',
        type: 'fixed',
        parentComponent: 'Output_Bull_Gear',
        childComponent: 'Output_Shaft',
        origin: [0, 0, GEAR_CENTER_DISTANCE],
        axis: [1, 0, 0],
      },
      {
        id: 'j-gear-coupling',
        name: 'Gear Mesh Coupling (14T : 28T)',
        type: 'gear_coupling',
        parentComponent: 'Input_Pinion_Gear',
        childComponent: 'Output_Bull_Gear',
        origin: [0, 0, GEAR_CENTER_DISTANCE / 2],
        axis: [1, 0, 0],
        inputJointId: 'j-input-gear-rev',
        outputJointId: 'j-output-gear-rev',
        inputTeeth: INPUT_GEAR_TEETH,
        outputTeeth: OUTPUT_GEAR_TEETH,
        isExternalMesh: true,
      },
    ],
    drivers: [
      {
        id: 'drv-input-rpm',
        jointId: 'j-input-gear-rev',
        driverType: 'revolute_rpm',
        rpm: 30,
        initialValue: 0,
        direction: 1,
        durationSec: null,
      },
    ],
  };
}
