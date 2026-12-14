import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisRunDTO } from '../../../types';
import type { SavedReportDTO } from '../../../services/workspaceApi';
import type { CadModelDTO } from '../../../services/cadModelsApi';
import { fetchProjectEngineeringHistory } from '../services/engineeringApi';

export function useCalculationHistory(activeProjectId: string | null) {
  const [runs, setRuns] = useState<AnalysisRunDTO[]>([]);
  const [designRuns, setDesignRuns] = useState<AnalysisRunDTO[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [cadModels, setCadModels] = useState<CadModelDTO[]>([]);
  const [reports, setReports] = useState<SavedReportDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const activeProjectIdRef = useRef<string | null>(activeProjectId);
  activeProjectIdRef.current = activeProjectId;

  const refreshHistory = useCallback(async () => {
    const targetProjectId = activeProjectIdRef.current;
    const seq = ++requestSeqRef.current;

    if (!targetProjectId) {
      setRuns([]);
      setSelectedRunId(null);
      setCadModels([]);
      setReports([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const data = await fetchProjectEngineeringHistory(targetProjectId);
      // Guard against stale responses after project switch
      if (seq !== requestSeqRef.current || activeProjectIdRef.current !== targetProjectId) {
        return;
      }
      const shaftRuns = data.analyses.filter((r) => r.analysisType === 'shaft_static_design');
      setRuns(shaftRuns);
      setDesignRuns(data.analyses.filter((r) => r.analysisType === 'shaft_design'));
      setCadModels(data.cadModels);
      setReports(data.reports);
      setSelectedRunId((prev) =>
        prev && shaftRuns.some((r) => r.id === prev) ? prev : shaftRuns[0]?.id ?? null
      );
    } catch (err: any) {
      if (seq !== requestSeqRef.current || activeProjectIdRef.current !== targetProjectId) {
        return;
      }
      setRuns([]);
      setSelectedRunId(null);
      setError(err?.message || 'Failed to load persisted engineering history.');
    } finally {
      if (seq === requestSeqRef.current && activeProjectIdRef.current === targetProjectId) {
        setLoading(false);
      }
    }
  }, []);

  // Clear previous project state immediately and reload on project switch
  useEffect(() => {
    setRuns([]);
    setDesignRuns([]);
    setSelectedRunId(null);
    setCadModels([]);
    setReports([]);
    setError(null);
    refreshHistory();
  }, [activeProjectId, refreshHistory]);

  const activeRun = useMemo(() => {
    if (runs.length === 0) return null;
    if (selectedRunId) {
      const found = runs.find((r) => r.id === selectedRunId);
      if (found) return found;
    }
    return runs[0];
  }, [runs, selectedRunId]);

  const prependSavedRun = useCallback((run: AnalysisRunDTO) => {
    if (run.projectId !== activeProjectIdRef.current) return;
    setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
    setSelectedRunId(run.id);
  }, []);

  const prependDesignRun = useCallback((run: AnalysisRunDTO) => {
    if (run.projectId !== activeProjectIdRef.current) return;
    setDesignRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
  }, []);

  return {
    runs,
    designRuns,
    prependDesignRun,
    activeRun,
    selectedRunId,
    setSelectedRunId,
    cadModels,
    reports,
    loading,
    error,
    refreshHistory,
    prependSavedRun,
  };
}
