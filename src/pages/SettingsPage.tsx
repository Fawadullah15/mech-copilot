import React, { useState, useEffect } from 'react';
import { User, Sliders, Globe, Cpu, AlertCircle, RefreshCw, CheckCircle, Save, Loader2 } from 'lucide-react';
import { fetchChatProviderStatus, API_BASE_URL } from '../services/chatApi';
import { fetchUserPreferences, updateUserPreferencesApi } from '../services/workspaceApi';
import { useApp } from '../context/AppContext';
import { useTheme } from '../design-system/ThemeContext';
import type { ProviderStatusInfo } from '../types';

export default function SettingsPage() {
  const { authUser, refreshAuthUser } = useApp();
  const { theme: currentTheme, setTheme } = useTheme();

  const [providerStatus, setProviderStatus] = useState<ProviderStatusInfo | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);

  const [isLoadingPrefs, setIsLoadingPrefs] = useState(true);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [prefTheme, setPrefTheme] = useState<'light' | 'dark'>(currentTheme);
  const [numericalPrecision, setNumericalPrecision] = useState<number>(2);
  const [showDatumGrid, setShowDatumGrid] = useState<boolean>(true);
  const [show3dDimensions, setShow3dDimensions] = useState<boolean>(true);
  const [defaultFit, setDefaultFit] = useState<string>('H7/h6');
  const [profileName, setProfileName] = useState<string>(authUser?.name || '');
  const [profileTitle, setProfileTitle] = useState<string>(authUser?.jobTitle || '');

  const loadStatus = async (force = false) => {
    setIsLoadingStatus(true);
    try {
      const status = await fetchChatProviderStatus(force);
      setProviderStatus(status);
    } catch {
      setProviderStatus({
        provider: 'offline',
        status: 'failed',
        displayStatus: 'Status check unreachable',
        model: 'Deterministic Physics Kernel v2.4',
        verified: false,
      });
    } finally {
      setIsLoadingStatus(false);
    }
  };

  useEffect(() => {
    loadStatus();
    let cancelled = false;
    async function loadPreferences() {
      setIsLoadingPrefs(true);
      setPrefsError(null);
      try {
        const prefs = await fetchUserPreferences();
        if (cancelled) return;
        setPrefTheme(prefs.theme);
        setTheme(prefs.theme);
        setNumericalPrecision(prefs.numericalPrecision);
        setShowDatumGrid(prefs.showDatumGrid);
        setShow3dDimensions(prefs.show3dDimensions);
        setDefaultFit(prefs.defaultFit);
        setProfileName(prefs.profileName);
        setProfileTitle(prefs.profileTitle);
      } catch (err: any) {
        if (!cancelled) {
          setPrefsError(err.message || 'Unable to load persisted preferences');
          if (authUser) {
            setProfileName(authUser.name);
            setProfileTitle(authUser.jobTitle);
          }
        }
      } finally {
        if (!cancelled) setIsLoadingPrefs(false);
      }
    }
    loadPreferences();
    return () => {
      cancelled = true;
    };
  }, [authUser?.id]);

  const handleSavePreferences = async () => {
    setIsSaving(true);
    setPrefsError(null);
    setSaveMessage(null);
    try {
      const saved = await updateUserPreferencesApi({
        theme: prefTheme,
        unitSystem: 'SI',
        numericalPrecision,
        showDatumGrid,
        show3dDimensions,
        defaultFit,
        profileName: profileName.trim() || authUser?.name,
        profileTitle: profileTitle.trim() || authUser?.jobTitle,
      });
      setTheme(saved.theme);
      setNumericalPrecision(saved.numericalPrecision);
      setShowDatumGrid(saved.showDatumGrid);
      setShow3dDimensions(saved.show3dDimensions);
      setDefaultFit(saved.defaultFit);
      setProfileName(saved.profileName);
      setProfileTitle(saved.profileTitle);
      await refreshAuthUser();
      setSaveMessage('Workstation preferences persisted to database.');
    } catch (err: any) {
      setPrefsError(err.message || 'Failed to save preferences');
    } finally {
      setIsSaving(false);
    }
  };

  const isConnected = providerStatus?.status === 'connected';
  const isFailed = providerStatus?.status === 'failed';

  return (
    <div className="p-4 sm:p-6 lg:p-8 animate-fade-in max-w-5xl mx-auto space-y-6 bg-[#F2F4FA] dark:bg-[#111827] font-sans text-[#172033] dark:text-[#FFFFFF]">
      <div className="pb-4 border-b border-[#D9DFED] dark:border-[#28344E] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="text-xs font-mono uppercase tracking-wider text-[#315EDE] mb-1 font-bold">
            System Configuration
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#172033] dark:text-[#FFFFFF] font-display">Workstation Preferences</h1>
          <p className="text-xs text-[#64708A] font-medium mt-1">Manage unit conventions, CAD grid resolution, theme, and engineering AI endpoints.</p>
        </div>

        <button
          type="button"
          onClick={handleSavePreferences}
          disabled={isSaving || isLoadingPrefs}
          className="btn-primary text-xs font-semibold py-2 px-4 rounded-[8px] flex items-center gap-2 shadow-blueGlow disabled:opacity-60 cursor-pointer shrink-0"
        >
          {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          <span>{isSaving ? 'Saving...' : 'Save Preferences'}</span>
        </button>
      </div>

      {prefsError && (
        <div className="p-3 rounded-[8px] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertCircle size={14} />
          <span>{prefsError}</span>
        </div>
      )}

      {saveMessage && (
        <div className="p-3 rounded-[8px] bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle size={14} />
          <span>{saveMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Unit System */}
        <div className="bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-5 shadow-panel">
          <div className="flex items-center gap-2 mb-3">
            <Globe className="w-4 h-4 text-[#315EDE]" />
            <h2 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider">Unit System & Fits</h2>
          </div>

          <div className="space-y-3">
            <div className="flex gap-4 text-xs font-medium">
              <label className="flex items-center gap-2 cursor-pointer text-[#172033] dark:text-[#FFFFFF]">
                <input type="radio" name="units" className="accent-[#315EDE]" checked readOnly />
                <span>Metric (SI Standards)</span>
              </label>
              <label className="flex items-center gap-2 cursor-not-allowed opacity-40 text-[#64708A]">
                <input type="radio" name="units" className="accent-[#315EDE]" disabled />
                <span>Imperial (USCS)</span>
              </label>
            </div>
            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-[#64708A] font-medium">Default ISO Fit Tolerance</span>
              <input
                type="text"
                value={defaultFit}
                onChange={(e) => setDefaultFit(e.target.value)}
                className="w-24 bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[6px] px-2 py-1 text-xs font-mono text-center focus:outline-none focus:border-[#315EDE]"
              />
            </div>
            <div className="bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] p-3 rounded-[8px] text-[11px] font-mono text-[#64708A] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#315EDE]" />
              <span>SI Metric (N·m, mm, MPa, kW) is the standard engineering unit system enforced by the physics kernel.</span>
            </div>
          </div>
        </div>

        {/* Display Preferences */}
        <div className="bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-5 shadow-panel">
          <div className="flex items-center gap-2 mb-3">
            <Sliders className="w-4 h-4 text-[#315EDE]" />
            <h2 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider">Display Preferences</h2>
          </div>

          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#64708A] font-medium">Numerical Precision (Decimals)</span>
              <input
                type="number"
                value={numericalPrecision}
                onChange={(e) => setNumericalPrecision(Math.max(0, Math.min(6, Number(e.target.value) || 0)))}
                className="w-16 bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[6px] px-2 py-1 text-xs text-[#172033] dark:text-[#FFFFFF] font-mono text-center focus:outline-none focus:border-[#315EDE]"
                min={0}
                max={6}
              />
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[#64708A] font-medium">Show CAD datum grid</span>
              <input
                type="checkbox"
                checked={showDatumGrid}
                onChange={(e) => setShowDatumGrid(e.target.checked)}
                className="accent-[#315EDE] rounded-[4px]"
              />
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[#64708A] font-medium">Show 3D dimension overlays</span>
              <input
                type="checkbox"
                checked={show3dDimensions}
                onChange={(e) => setShow3dDimensions(e.target.checked)}
                className="accent-[#315EDE] rounded-[4px]"
              />
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-[#D9DFED] dark:border-[#28344E]">
              <span className="text-[#64708A] font-medium">Interface Color Theme</span>
              <select
                value={prefTheme}
                onChange={(e) => {
                  const next = e.target.value === 'dark' ? 'dark' : 'light';
                  setPrefTheme(next);
                  setTheme(next);
                }}
                className="bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[6px] px-2.5 py-1 text-xs font-mono focus:outline-none focus:border-[#315EDE]"
              >
                <option value="light">Light CAD Edition</option>
                <option value="dark">Dark Blueprint Edition</option>
              </select>
            </div>
          </div>
        </div>

        {/* AI Configuration */}
        <div className="bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-5 md:col-span-2 shadow-panel">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#315EDE]" />
              <h2 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider">AI Inference Engine</h2>
            </div>
            <button
              onClick={() => loadStatus(true)}
              className="btn-secondary text-[10px] py-1 px-2.5 rounded-[6px] flex items-center gap-1 font-semibold"
              title="Re-verify active AI provider connection"
            >
              <RefreshCw size={11} className={isLoadingStatus ? 'animate-spin' : ''} />
              <span>Verify Connection</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-[#64708A]">Active Kernel:</span>
                <span className="text-[#172033] dark:text-[#FFFFFF] bg-[#F8FAFC] dark:bg-[#1A2234] px-2 py-0.5 rounded-[4px] border border-[#D9DFED] dark:border-[#28344E]">
                  Deterministic Solid Mechanics Engine + Multi-Provider Copilot
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[#64708A]">Provider Status:</span>
                <div className={`flex items-center gap-1.5 font-medium ${
                  isConnected ? 'text-[#39866B]' : isFailed ? 'text-[#C4515C]' : 'text-[#64708A]'
                }`}>
                  <span className={`w-2 h-2 rounded-full ${
                    isConnected ? 'bg-[#39866B]' : isFailed ? 'bg-[#C4515C]' : 'bg-[#D97706]'
                  }`}></span>
                  {providerStatus?.displayStatus || 'Checking provider status...'}
                </div>
              </div>
              {(providerStatus?.error || providerStatus?.details) && (
                <div className="text-[11px] text-[#64708A]">
                  {providerStatus.error || providerStatus.details}
                </div>
              )}
              <div className="flex items-center gap-2">
                <span className="text-[#64708A]">Model Configured:</span>
                <span className="text-[#315EDE] font-bold">
                  {providerStatus?.model || 'Deterministic Local Engine'}
                </span>
              </div>
              <p className="text-[11px] text-[#64708A] leading-relaxed">
                Analytical shaft equations are evaluated locally by the deterministic physics kernel. The Copilot executes TypeScript calculation tools via schema-driven function calling.
              </p>
            </div>

            <div className="space-y-2">
              <label className="text-[10px] text-[#64708A] uppercase font-bold block">API Gateway Endpoint</label>
              <input
                type="text"
                disabled
                value={`${API_BASE_URL || window.location.origin}/api/chat`}
                className="w-full bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[6px] px-3 py-1.5 text-xs text-[#64708A] font-mono opacity-80 cursor-not-allowed"
              />
              <div className="p-3 bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[8px] text-[11px] text-[#64708A] space-y-1">
                <div className="text-[#172033] dark:text-[#FFFFFF] font-bold text-[10px] uppercase tracking-wider">Engine Safeguards:</div>
                <div>• Zero client-side API credential exposure</div>
                <div>• Pure deterministic execution of stresses & diameters</div>
                <div>• Automatic fallback to local offline pattern engine</div>
              </div>
            </div>
          </div>
        </div>

        {/* User Profile */}
        <div className="bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-5 shadow-panel">
          <div className="flex items-center gap-2 mb-3">
            <User className="w-4 h-4 text-[#315EDE]" />
            <h2 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider">Operator Profile ({authUser?.role || 'user'})</h2>
          </div>

          <div className="space-y-2.5 text-xs">
            <div>
              <label className="text-[10px] text-[#64708A] uppercase font-bold block mb-1">Name</label>
              <input
                type="text"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                className="input-field text-xs"
              />
            </div>
            <div>
              <label className="text-[10px] text-[#64708A] uppercase font-bold block mb-1">Title & Role</label>
              <input
                type="text"
                value={profileTitle}
                onChange={(e) => setProfileTitle(e.target.value)}
                className="input-field text-xs"
              />
            </div>
          </div>
        </div>

        {/* Workspace Metadata */}
        <div className="bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-5 flex flex-col justify-between shadow-panel">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Cpu className="w-4 h-4 text-[#315EDE]" />
              <h2 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider">System Identity</h2>
            </div>
            <div className="text-sm font-bold text-[#172033] dark:text-[#FFFFFF]">
              Quantum MechAI // Engineering Intelligence
            </div>
            <div className="text-xs text-[#64708A] mt-0.5">
              Authenticated account: {authUser?.email || 'Not signed in'}
            </div>
          </div>

          <div className="mt-4 p-2.5 bg-[#39866B]/15 border border-[#39866B]/30 rounded-[8px] text-xs font-mono text-[#39866B] flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-bold">
              <CheckCircle size={14} className="text-[#39866B]" />
              Role: {(authUser?.role || 'engineer').toUpperCase()}
            </span>
            <span>ASME / DIN Physics v2.4</span>
          </div>
        </div>
      </div>
    </div>
  );
}
