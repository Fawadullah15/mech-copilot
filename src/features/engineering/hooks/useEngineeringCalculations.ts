import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnalysisRunDTO } from '../../../types';
import {
  EngineeringApiError,
  executeShaftStaticCalculation,
  generateAnalysisReport,
} from '../services/engineeringApi';
import type {
  EngineeringStructuredError,
  ShaftCalculationFormState,
} from '../types/engineering.types';

export const INITIAL_SHAFT_FORM: ShaftCalculationFormState = {
  mode: 'size_and_verify',
  loadingCondition: 'static',
  geometryType: 'solid_circular',
  torqueVal: '',
  torqueUnit: 'N·m',
  momentVal: '',
  momentUnit: 'N·m',
  diameterVal: '',
  diameterUnit: 'mm',
  speedVal: '',
  speedUnit: 'RPM',
  safetyFactorVal: '',
  materialSource: 'catalog',
  selectedMaterialId: '',
  manualMaterialName: '',
  manualYieldMPa: '',
};

/**
 * Builds the explicit payload for the server deterministic solver without
 * substituting any default loads, geometry, safety factors, or materials.
 */
export function buildShaftStaticParameters(form: ShaftCalculationFormState): Record<string, any> {
  const parameters: Record<string, any> = {
    mode: form.mode,
    loadingCondition: form.loadingCondition,
    geometryType: form.geometryType,
  };

  if (form.torqueVal.trim() !== '') {
    parameters.torque = { value: Number(form.torqueVal), unit: form.torqueUnit };
  }
  if (form.momentVal.trim() !== '') {
    parameters.bendingMoment = { value: Number(form.momentVal), unit: form.momentUnit };
  }
  if ((form.mode === 'verify' || form.mode === 'size_and_verify') && form.diameterVal.trim() !== '') {
    parameters.diameter = { value: Number(form.diameterVal), unit: form.diameterUnit };
  }
  if (form.speedVal.trim() !== '') {
    parameters.rotationalSpeed = { value: Number(form.speedVal), unit: form.speedUnit };
  }
  if (form.safetyFactorVal.trim() !== '') {
    parameters.requiredSafetyFactor = Number(form.safetyFactorVal);
  }

  if (form.materialSource === 'catalog') {
    if (form.selectedMaterialId.trim() !== '') {
      parameters.materialId = form.selectedMaterialId.trim();
    }
  } else if (form.manualYieldMPa.trim() !== '') {
    parameters.material = {
      name: form.manualMaterialName.trim() || 'User-Supplied Material',
      yieldStrength: { value: Number(form.manualYieldMPa), unit: 'MPa' },
      dataQualityStatus: 'unverified',
    };
  }

  return parameters;
}

interface UseEngineeringCalculationsOptions {
  activeProjectId: string | null;
  onCalculationSaved: (run: AnalysisRunDTO) => void;
  onRefreshHistory: () => Promise<void>;
  onProjectSync?: () => Promise<void>;
}

export function useEngineeringCalculations({
  activeProjectId,
  onCalculationSaved,
  onRefreshHistory,
  onProjectSync,
}: UseEngineeringCalculationsOptions) {
  const [form, setForm] = useState<ShaftCalculationFormState>(INITIAL_SHAFT_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [structuredError, setStructuredError] = useState<EngineeringStructuredError | null>(null);
  const [generatingReportForId, setGeneratingReportForId] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  const activeProjectIdRef = useRef<string | null>(activeProjectId);
  activeProjectIdRef.current = activeProjectId;

  useEffect(() => {
    setStructuredError(null);
    setReportError(null);
    setSubmitting(false);
  }, [activeProjectId]);

  const updateField = useCallback(
    <K extends keyof ShaftCalculationFormState>(key: K, value: ShaftCalculationFormState[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
    },
    []
  );

  const submitCalculation = useCallback(async () => {
    const targetProjectId = activeProjectIdRef.current;
    if (!targetProjectId) {
      setStructuredError({
        code: 'NO_PROJECT',
        message: 'Select or create a persisted project before executing a calculation.',
      });
      return;
    }

    setSubmitting(true);
    setStructuredError(null);

    try {
      const parameters = buildShaftStaticParameters(form);
      const createdRun = await executeShaftStaticCalculation(targetProjectId, parameters);
      if (activeProjectIdRef.current !== targetProjectId) return;
      onCalculationSaved(createdRun);
      if (onProjectSync) {
        await onProjectSync();
      }
      await onRefreshHistory();
    } catch (err: any) {
      if (activeProjectIdRef.current !== targetProjectId) return;
      if (err instanceof EngineeringApiError) {
        setStructuredError(err.structured);
      } else {
        setStructuredError({
          code: 'HTTP_ERROR',
          message: err?.message || 'Server calculation request failed. No fallback result generated.',
        });
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setSubmitting(false);
      }
    }
  }, [form, onCalculationSaved, onProjectSync, onRefreshHistory]);

  const createReportForRun = useCallback(
    async (analysisRunId: string) => {
      const targetProjectId = activeProjectIdRef.current;
      if (!targetProjectId) return null;
      setGeneratingReportForId(analysisRunId);
      setReportError(null);
      try {
        const report = await generateAnalysisReport(targetProjectId, analysisRunId);
        await onRefreshHistory();
        return report;
      } catch (err: any) {
        setReportError(err?.message || 'Failed to generate engineering report.');
        return null;
      } finally {
        setGeneratingReportForId(null);
      }
    },
    [onRefreshHistory]
  );

  return {
    form,
    updateField,
    submitting,
    structuredError,
    submitCalculation,
    generatingReportForId,
    reportError,
    createReportForRun,
  };
}
