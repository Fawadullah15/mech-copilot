import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Save, Trash2, Wrench } from 'lucide-react';
import {
  validateAssemblyKinematics,
  type AssemblyJointDefinition,
  type AssemblyKinematicsConfig,
  type JointRuntimeState,
  type JointType,
  type MotionDriverDefinition,
} from '../../utils/assemblyKinematicsEngine';

interface AssemblyJointEditorProps {
  componentNames: string[];
  config: AssemblyKinematicsConfig;
  onChangeConfig: (next: AssemblyKinematicsConfig) => void;
  runtimeStates: Record<string, JointRuntimeState>;
  isDemoMode: boolean;
  canWrite: boolean;
  isSaving?: boolean;
  saveStatusMsg?: string | null;
  onSaveToDatabase?: () => void;
}

export const AssemblyJointEditor: React.FC<AssemblyJointEditorProps> = ({
  componentNames,
  config,
  onChangeConfig,
  runtimeStates,
  isDemoMode,
  canWrite,
  isSaving = false,
  saveStatusMsg = null,
  onSaveToDatabase,
}) => {
  const [jointType, setJointType] = useState<JointType>('revolute');
  const [jointName, setJointName] = useState('');
  const [parentComp, setParentComp] = useState(componentNames[0] || '');
  const [childComp, setChildComp] = useState(componentNames[1] || '');
  const [originX, setOriginX] = useState('0');
  const [originY, setOriginY] = useState('0');
  const [originZ, setOriginZ] = useState('0');
  const [axisX, setAxisX] = useState('1');
  const [axisY, setAxisY] = useState('0');
  const [axisZ, setAxisZ] = useState('0');
  const [minLimit, setMinLimit] = useState('');
  const [maxLimit, setMaxLimit] = useState('');
  const [inputJointId, setInputJointId] = useState('');
  const [outputJointId, setOutputJointId] = useState('');
  const [inputTeeth, setInputTeeth] = useState('14');
  const [outputTeeth, setOutputTeeth] = useState('28');
  const [isExternalMesh, setIsExternalMesh] = useState(true);
  const [driverEnabled, setDriverEnabled] = useState(false);
  const [driverRate, setDriverRate] = useState('30');
  const [driverDir, setDriverDir] = useState<1 | -1>(1);
  const [formError, setFormError] = useState<string | null>(null);

  const validation = useMemo(
    () => validateAssemblyKinematics(config, componentNames),
    [config, componentNames]
  );

  const revoluteJoints = useMemo(
    () => config.joints.filter((j) => j.type === 'revolute'),
    [config.joints]
  );

  if (componentNames.length <= 1) {
    return (
      <div className="p-4 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] text-xs font-mono space-y-1.5">
        <div className="font-bold flex items-center gap-2 text-[#64748B]">
          <Wrench size={14} /> Assembly Joint Editor (Single-Solid Geometry)
        </div>
        <p className="text-[#64748B]">
          This CAD file contains a single solid body. Multi-component mechanical joints require an imported assembly with 2 or more distinct components.
        </p>
      </div>
    );
  }

  const handleAddJoint = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const id = `j-${Date.now()}`;
    const newJoint: AssemblyJointDefinition = {
      id,
      name: jointName.trim() || `${jointType}_${config.joints.length + 1}`,
      type: jointType,
      parentComponent: parentComp || componentNames[0],
      childComponent: childComp || componentNames[1],
      origin: [Number(originX) || 0, Number(originY) || 0, Number(originZ) || 0],
      axis: [Number(axisX) || 0, Number(axisY) || 0, Number(axisZ) || 0],
      minLimit: minLimit.trim() !== '' ? Number(minLimit) : null,
      maxLimit: maxLimit.trim() !== '' ? Number(maxLimit) : null,
      inputJointId: jointType === 'gear_coupling' ? inputJointId : null,
      outputJointId: jointType === 'gear_coupling' ? outputJointId : null,
      inputTeeth: jointType === 'gear_coupling' ? Number(inputTeeth) : null,
      outputTeeth: jointType === 'gear_coupling' ? Number(outputTeeth) : null,
      isExternalMesh,
    };

    const nextDrivers = [...config.drivers];
    if (driverEnabled && (jointType === 'revolute' || jointType === 'prismatic')) {
      const drv: MotionDriverDefinition = {
        id: `drv-${Date.now()}`,
        jointId: id,
        driverType: jointType === 'revolute' ? 'revolute_rpm' : 'prismatic_linear',
        rpm: jointType === 'revolute' ? Number(driverRate) || 0 : undefined,
        velocityMmPerSec: jointType === 'prismatic' ? Number(driverRate) || 0 : undefined,
        initialValue: 0,
        direction: driverDir,
      };
      nextDrivers.push(drv);
    }

    const candidate: AssemblyKinematicsConfig = {
      ...config,
      joints: [...config.joints, newJoint],
      drivers: nextDrivers,
    };

    const check = validateAssemblyKinematics(candidate, componentNames);
    if (!check.valid) {
      setFormError(check.errors.join(' '));
      return;
    }

    onChangeConfig(candidate);
    setJointName('');
  };

  const handleRemoveJoint = (jointId: string) => {
    onChangeConfig({
      ...config,
      joints: config.joints.filter(
        (j) => j.id !== jointId && j.inputJointId !== jointId && j.outputJointId !== jointId
      ),
      drivers: config.drivers.filter((d) => d.jointId !== jointId),
    });
  };

  const handleDriverRpmChange = (driverId: string, newRate: number) => {
    onChangeConfig({
      ...config,
      drivers: config.drivers.map((d) =>
        d.id === driverId
          ? d.driverType === 'revolute_rpm'
            ? { ...d, rpm: newRate }
            : { ...d, velocityMmPerSec: newRate }
          : d
      ),
    });
  };

  return (
    <div className="rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] p-4 space-y-4 text-xs font-mono">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-2">
        <div className="flex items-center gap-2">
          <Wrench size={14} className="text-[#2563EB]" />
          <span className="font-bold uppercase text-[#2563EB]">
            Assembly Joint Editor & Motion Drivers
          </span>
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
              config.status === 'NEEDS_REVIEW'
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                : validation.valid
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                  : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
            }`}
          >
            {config.status === 'NEEDS_REVIEW'
              ? 'NEEDS REVIEW (CAD Revision Changed)'
              : validation.valid
                ? 'SOLVER VALID'
                : 'CONSTRAINT ERROR'}
          </span>
        </div>

        {!isDemoMode && canWrite && onSaveToDatabase && (
          <button
            type="button"
            disabled={isSaving || !validation.valid}
            onClick={onSaveToDatabase}
            className="px-3 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white font-semibold flex items-center gap-1.5"
          >
            <Save size={12} /> {isSaving ? 'Saving...' : 'Save Kinematics'}
          </button>
        )}
      </div>

      {saveStatusMsg && (
        <div className="px-2.5 py-1.5 rounded bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
          <CheckCircle2 size={13} /> {saveStatusMsg}
        </div>
      )}

      {(!validation.valid || formError) && (
        <div className="p-2.5 rounded bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 space-y-1">
          <div className="font-bold flex items-center gap-1.5">
            <AlertTriangle size={13} /> Kinematic Constraint Validation Error
          </div>
          {formError && <div>• {formError}</div>}
          {validation.errors.map((err, i) => (
            <div key={i}>• {err}</div>
          ))}
        </div>
      )}

      {/* Motion Driver Quick Controls */}
      {config.drivers.length > 0 && (
        <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-2">
          <div className="font-bold text-[10px] uppercase text-[#64748B]">Active Motion Drivers</div>
          <div className="flex flex-wrap items-center gap-3">
            {config.drivers.map((drv) => {
              const target = config.joints.find((j) => j.id === drv.jointId);
              const val = drv.driverType === 'revolute_rpm' ? drv.rpm ?? 0 : drv.velocityMmPerSec ?? 0;
              return (
                <div key={drv.id} className="flex items-center gap-2 text-[11px]">
                  <span className="font-semibold">{target?.name || drv.jointId}:</span>
                  <input
                    type="number"
                    aria-label={`Motion driver speed for ${target?.name || drv.jointId}`}
                    value={val}
                    onChange={(e) => handleDriverRpmChange(drv.id, Number(e.target.value))}
                    className="w-20 px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
                  />
                  <span className="text-[#64748B]">{drv.driverType === 'revolute_rpm' ? 'RPM' : 'mm/s'}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Defined Joints Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-[11px]">
          <thead>
            <tr className="border-b border-[#E2E8F0] dark:border-[#24344F] text-[#64748B]">
              <th className="py-1.5 pr-2">Joint</th>
              <th className="py-1.5 pr-2">Components / Pair</th>
              <th className="py-1.5 pr-2">Type</th>
              <th className="py-1.5 pr-2">Axis</th>
              <th className="py-1.5 pr-2">Position / Ratio</th>
              <th className="py-1.5 pr-2">Limits</th>
              <th className="py-1.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {config.joints.map((j) => {
              const rt = runtimeStates[j.id];
              return (
                <tr key={j.id} className="border-b border-[#E2E8F0]/60 dark:border-[#1E2D45]">
                  <td className="py-1.5 pr-2 font-semibold">{j.name}</td>
                  <td className="py-1.5 pr-2">
                    {j.type === 'gear_coupling'
                      ? `${j.inputTeeth}T → ${j.outputTeeth}T (${j.isExternalMesh === false ? 'Internal' : 'External'})`
                      : `${j.parentComponent} → ${j.childComponent}`}
                  </td>
                  <td className="py-1.5 pr-2 uppercase text-[10px]">{j.type}</td>
                  <td className="py-1.5 pr-2">[{j.axis.join(', ')}]</td>
                  <td className="py-1.5 pr-2 tabular-nums">
                    {rt
                      ? `${rt.currentValue} ${rt.unit}${rt.effectiveRpm !== undefined ? ` (${rt.effectiveRpm} RPM)` : ''}`
                      : j.type === 'gear_coupling' && j.inputTeeth && j.outputTeeth
                        ? `${j.isExternalMesh === false ? '' : '-'}${(j.inputTeeth / j.outputTeeth).toFixed(3)}x`
                        : '0'}
                  </td>
                  <td className="py-1.5 pr-2">
                    {j.minLimit != null || j.maxLimit != null ? `[${j.minLimit ?? '-∞'}, ${j.maxLimit ?? '+∞'}]` : 'Unbounded'}
                  </td>
                  <td className="py-1.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleRemoveJoint(j.id)}
                      className="p-1 text-rose-500 hover:text-rose-700"
                      title={`Remove ${j.name}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Add Joint Form */}
      <form onSubmit={handleAddJoint} className="pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45] grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
        <input
          type="text"
          placeholder="Joint name"
          value={jointName}
          onChange={(e) => setJointName(e.target.value)}
          className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
        />
        <select
          value={jointType}
          onChange={(e) => setJointType(e.target.value as JointType)}
          className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
        >
          <option value="revolute">Revolute Joint</option>
          <option value="prismatic">Prismatic Joint</option>
          <option value="fixed">Fixed Joint</option>
          <option value="gear_coupling">Gear Coupling</option>
        </select>

        {jointType === 'gear_coupling' ? (
          <>
            <select
              value={inputJointId}
              onChange={(e) => setInputJointId(e.target.value)}
              className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
            >
              <option value="">Input Revolute Joint...</option>
              {revoluteJoints.map((rj) => (
                <option key={rj.id} value={rj.id}>{rj.name}</option>
              ))}
            </select>
            <select
              value={outputJointId}
              onChange={(e) => setOutputJointId(e.target.value)}
              className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
            >
              <option value="">Output Revolute Joint...</option>
              {revoluteJoints.map((rj) => (
                <option key={rj.id} value={rj.id}>{rj.name}</option>
              ))}
            </select>
            <input
              type="number"
              placeholder="Input Teeth"
              value={inputTeeth}
              onChange={(e) => setInputTeeth(e.target.value)}
              className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
            />
            <input
              type="number"
              placeholder="Output Teeth"
              value={outputTeeth}
              onChange={(e) => setOutputTeeth(e.target.value)}
              className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
            />
            <label className="flex items-center gap-1.5 col-span-2">
              <input type="checkbox" checked={isExternalMesh} onChange={(e) => setIsExternalMesh(e.target.checked)} />
              External Mesh (Opposite Direction)
            </label>
          </>
        ) : (
          <>
            <select
              value={parentComp}
              onChange={(e) => setParentComp(e.target.value)}
              className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
            >
              {componentNames.map((c) => (
                <option key={c} value={c}>Parent: {c}</option>
              ))}
            </select>
            <select
              value={childComp}
              onChange={(e) => setChildComp(e.target.value)}
              className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
            >
              {componentNames.map((c) => (
                <option key={c} value={c}>Child: {c}</option>
              ))}
            </select>
            <div className="flex items-center gap-1 col-span-2">
              <span className="text-[#64748B]">Origin:</span>
              <input type="number" value={originX} onChange={(e) => setOriginX(e.target.value)} className="w-14 px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
              <input type="number" value={originY} onChange={(e) => setOriginY(e.target.value)} className="w-14 px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
              <input type="number" value={originZ} onChange={(e) => setOriginZ(e.target.value)} className="w-14 px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
            </div>
            <div className="flex items-center gap-1 col-span-2">
              <span className="text-[#64748B]">Axis:</span>
              <input type="number" value={axisX} onChange={(e) => setAxisX(e.target.value)} className="w-14 px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
              <input type="number" value={axisY} onChange={(e) => setAxisY(e.target.value)} className="w-14 px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
              <input type="number" value={axisZ} onChange={(e) => setAxisZ(e.target.value)} className="w-14 px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
            </div>
            <input type="number" placeholder="Min limit" value={minLimit} onChange={(e) => setMinLimit(e.target.value)} className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
            <input type="number" placeholder="Max limit" value={maxLimit} onChange={(e) => setMaxLimit(e.target.value)} className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
            {(jointType === 'revolute' || jointType === 'prismatic') && (
              <div className="flex items-center gap-1.5 col-span-2">
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={driverEnabled} onChange={(e) => setDriverEnabled(e.target.checked)} />
                  Driver ({jointType === 'revolute' ? 'RPM' : 'mm/s'}):
                </label>
                {driverEnabled && (
                  <>
                    <input type="number" value={driverRate} onChange={(e) => setDriverRate(e.target.value)} className="w-16 px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]" />
                    <select value={driverDir} onChange={(e) => setDriverDir(Number(e.target.value) as 1 | -1)} className="px-1 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]">
                      <option value={1}>+Dir</option>
                      <option value={-1}>-Dir</option>
                    </select>
                  </>
                )}
              </div>
            )}
          </>
        )}

        <button
          type="submit"
          className="px-3 py-1 rounded bg-[#1E293B] hover:bg-[#334155] text-white font-semibold flex items-center justify-center gap-1 col-span-2 sm:col-span-4"
        >
          <Plus size={12} /> Add Joint
        </button>
      </form>
    </div>
  );
};
