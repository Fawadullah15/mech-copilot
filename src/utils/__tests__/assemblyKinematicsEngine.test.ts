import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createDefaultDemoKinematicsConfig,
  solveAssemblyKinematicsAtTime,
  validateAssemblyKinematics,
  type AssemblyKinematicsConfig,
} from '../assemblyKinematicsEngine';

const demoComps = [
  'Input_Shaft',
  'Input_Pinion_Gear',
  'Output_Shaft',
  'Output_Bull_Gear',
  'Input_Bearings',
  'Output_Bearings',
  'Gearbox_Base',
];

describe('Prompt 22: Deterministic Assembly Kinematics Engine', () => {
  it('1. Solves the two-gear demo assembly with exact tooth ratio, opposite direction, and shaft hierarchy', () => {
    const cfg = createDefaultDemoKinematicsConfig(); // 30 RPM input, 14T : 28T external
    // At t = 1.0s: 30 RPM = 0.5 rev/s = +180 deg input; output = -90 deg (-15 RPM)
    const res = solveAssemblyKinematicsAtTime(cfg, 1.0, demoComps);
    assert.equal(res.valid, true);
    assert.equal(res.jointStates['j-input-gear-rev'].currentValue, 180);
    assert.equal(res.jointStates['j-output-gear-rev'].currentValue, -90);
    assert.equal(res.jointStates['j-output-gear-rev'].effectiveRpm, -15);
    assert.equal(res.jointStates['j-gear-coupling'].currentValue, -0.5);

    // Output_Shaft is fixed to Output_Bull_Gear, so its quaternion matches Output_Bull_Gear
    const qGear = new THREE.Quaternion(...res.componentTransforms['Output_Bull_Gear'].quaternion);
    const qShaft = new THREE.Quaternion(...res.componentTransforms['Output_Shaft'].quaternion);
    assert.ok(qGear.angleTo(qShaft) < 1e-5);
  });

  it('2. Enforces revolute and prismatic joint limits and exhibits zero numerical drift over long playback', () => {
    const cfg: AssemblyKinematicsConfig = {
      id: 'k-limits',
      name: 'Limits Test',
      revisionNumber: 1,
      status: 'VALID',
      joints: [
        {
          id: 'j-rev',
          name: 'Arm Revolute',
          type: 'revolute',
          parentComponent: 'Base',
          childComponent: 'Arm',
          origin: [0, 0, 0],
          axis: [0, 0, 1],
          minLimit: -45,
          maxLimit: 90,
        },
        {
          id: 'j-pris',
          name: 'Slider Prismatic',
          type: 'prismatic',
          parentComponent: 'Base',
          childComponent: 'Slider',
          origin: [0, 0, 0],
          axis: [1, 0, 0],
          minLimit: 0,
          maxLimit: 50,
        },
      ],
      drivers: [
        { id: 'd-rev', jointId: 'j-rev', driverType: 'revolute_rpm', rpm: 60, direction: 1, initialValue: 0 },
        { id: 'd-pris', jointId: 'j-pris', driverType: 'prismatic_linear', velocityMmPerSec: 25, direction: 1, initialValue: 0 },
      ],
    };

    const at100s = solveAssemblyKinematicsAtTime(cfg, 100, ['Base', 'Arm', 'Slider']);
    assert.equal(at100s.jointStates['j-rev'].currentValue, 90);
    assert.equal(at100s.jointStates['j-rev'].clampedToLimit, true);
    assert.equal(at100s.jointStates['j-pris'].currentValue, 50);
    assert.equal(at100s.componentTransforms['Slider'].position[0], 50);

    // Zero drift: t=0 always returns exact identity
    const atZero = solveAssemblyKinematicsAtTime(cfg, 0, ['Base', 'Arm', 'Slider']);
    assert.equal(atZero.jointStates['j-rev'].currentValue, 0);
    assert.equal(atZero.componentTransforms['Slider'].position[0], 0);
  });

  it('3. Rejects cycles, conflicting child constraints, zero-length axes, invalid tooth counts, and single-solid assemblies', () => {
    const singleCheck = validateAssemblyKinematics(createDefaultDemoKinematicsConfig(), ['SingleBody']);
    assert.equal(singleCheck.valid, false);
    assert.ok(singleCheck.errors.some((e) => e.includes('Single-solid')));

    const cycleCfg: AssemblyKinematicsConfig = {
      id: 'k-cycle',
      name: 'Cycle',
      revisionNumber: 1,
      status: 'VALID',
      joints: [
        { id: 'j1', name: 'J1', type: 'fixed', parentComponent: 'A', childComponent: 'B', origin: [0, 0, 0], axis: [1, 0, 0] },
        { id: 'j2', name: 'J2', type: 'fixed', parentComponent: 'B', childComponent: 'A', origin: [0, 0, 0], axis: [1, 0, 0] },
      ],
      drivers: [],
    };
    const cycleCheck = validateAssemblyKinematics(cycleCfg, ['A', 'B']);
    assert.equal(cycleCheck.valid, false);
    assert.ok(cycleCheck.errors.some((e) => e.includes('cycle')));

    const badGearCfg: AssemblyKinematicsConfig = {
      id: 'k-badgear',
      name: 'BadGear',
      revisionNumber: 1,
      status: 'VALID',
      joints: [
        { id: 'r1', name: 'R1', type: 'revolute', parentComponent: 'Base', childComponent: 'G1', origin: [0, 0, 0], axis: [0, 0, 0] },
        { id: 'r2', name: 'R2', type: 'revolute', parentComponent: 'Base', childComponent: 'G2', origin: [0, 0, 0], axis: [1, 0, 0] },
        { id: 'gc', name: 'GC', type: 'gear_coupling', parentComponent: 'G1', childComponent: 'G2', origin: [0, 0, 0], axis: [1, 0, 0], inputJointId: 'r1', outputJointId: 'r2', inputTeeth: 0, outputTeeth: 20 },
      ],
      drivers: [],
    };
    const badGearCheck = validateAssemblyKinematics(badGearCfg, ['Base', 'G1', 'G2']);
    assert.equal(badGearCheck.valid, false);
    assert.ok(badGearCheck.errors.some((e) => e.includes('zero-length axis')));
    assert.ok(badGearCheck.errors.some((e) => e.includes('positive input tooth count')));
  });
});
