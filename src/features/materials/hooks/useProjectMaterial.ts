import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchProjectMaterialSelectionApi,
  selectProjectMaterialApi,
} from '../services/materialsApi';
import type { ProjectMaterialSelectionDTO } from '../types/materials.types';

export function useProjectMaterial(
  activeProjectId: string | null,
  onProjectSynced?: () => Promise<void>
) {
  const [selection, setSelection] = useState<ProjectMaterialSelectionDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const activeProjectIdRef = useRef<string | null>(activeProjectId);
  activeProjectIdRef.current = activeProjectId;
  const seqRef = useRef(0);

  const loadSelection = useCallback(async () => {
    const targetProjectId = activeProjectIdRef.current;
    const seq = ++seqRef.current;
    if (!targetProjectId) {
      setSelection(null);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const result = await fetchProjectMaterialSelectionApi(targetProjectId);
      if (seq !== seqRef.current || activeProjectIdRef.current !== targetProjectId) return;
      setSelection(result);
    } catch (err: any) {
      if (seq !== seqRef.current || activeProjectIdRef.current !== targetProjectId) return;
      setSelection(null);
      setError(err?.message || 'Failed to load project material selection.');
    } finally {
      if (seq === seqRef.current && activeProjectIdRef.current === targetProjectId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setSelection(null);
    setError(null);
    setSaveSuccess(null);
    loadSelection();
  }, [activeProjectId, loadSelection]);

  const assignMaterialToProject = useCallback(
    async (materialId: string) => {
      const targetProjectId = activeProjectIdRef.current;
      if (!targetProjectId) {
        setError('Select or create a persisted project before assigning a material.');
        return null;
      }

      setSaving(true);
      setError(null);
      setSaveSuccess(null);
      try {
        const res = await selectProjectMaterialApi(targetProjectId, materialId);
        if (activeProjectIdRef.current !== targetProjectId) return null;
        setSelection(res.selection);
        setSaveSuccess(`Assigned "${res.material.name}" to project.`);
        if (onProjectSynced) {
          await onProjectSynced();
        }
        return res;
      } catch (err: any) {
        if (activeProjectIdRef.current === targetProjectId) {
          setError(err?.message || 'Failed to persist project material selection.');
        }
        return null;
      } finally {
        if (activeProjectIdRef.current === targetProjectId) {
          setSaving(false);
        }
      }
    },
    [onProjectSynced]
  );

  return {
    selection,
    loading,
    saving,
    error,
    saveSuccess,
    assignMaterialToProject,
    reloadSelection: loadSelection,
  };
}
