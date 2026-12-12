import React, { useState } from 'react';
import { ShieldCheck, Lock, UserPlus, LogIn, Loader2, AlertCircle, Cpu } from 'lucide-react';
import { useApp } from '../context/AppContext';

export default function AuthGate() {
  const { setupRequired, completeFirstRunSetup, loginUser, registerAccountAction } = useApp();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (setupRequired) {
        await completeFirstRunSetup({
          name: name.trim(),
          email: email.trim(),
          password,
          jobTitle: jobTitle.trim() || undefined,
          workspaceName: workspaceName.trim() || undefined,
        });
      } else if (mode === 'register') {
        await registerAccountAction({
          name: name.trim(),
          email: email.trim(),
          password,
          jobTitle: jobTitle.trim() || undefined,
        });
      } else {
        await loginUser(email.trim(), password);
      }
    } catch (err: any) {
      setError(err.message || 'Authentication error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center overflow-y-auto bg-[#F5F7FB] dark:bg-[#0A1120] p-4 py-6 font-sans text-[#0F172A] dark:text-[#F0F4FA]">
      <div className="w-full max-w-md my-auto rounded-2xl bg-white dark:bg-[#111A2E] border border-[#D9DFED] dark:border-[#25334F] shadow-xl p-6 sm:p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-xl bg-[#2563EB] flex items-center justify-center text-white shadow-sm">
            {setupRequired ? <ShieldCheck size={22} /> : <Cpu size={22} />}
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight">Quantum MechAI</h1>
            <p className="text-xs text-[#64708A] dark:text-[#94A3B8]">
              {setupRequired
                ? 'First-Run Administrator Setup'
                : 'Manufacturing Intelligence & Engineering Workstation'}
            </p>
          </div>
        </div>

        {setupRequired ? (
          <div className="mb-5 p-3 rounded-lg bg-[#EFF6FF] dark:bg-[#172645] border border-[#BFDBFE] dark:border-[#2A4375] text-xs text-[#1E40AF] dark:text-[#BFDBFE]">
            No active administrator account is provisioned yet. Create the initial workspace owner account to secure all engineering APIs.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F1F5F9] dark:bg-[#1A2540] mb-5 border border-[#E2E8F0] dark:border-[#283655]">
            <button
              type="button"
              onClick={() => { setMode('login'); setError(null); }}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-md text-xs font-semibold transition-all ${
                mode === 'login'
                  ? 'bg-white dark:bg-[#111A2E] text-[#2563EB] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
              }`}
            >
              <LogIn size={13} />
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setError(null); }}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-md text-xs font-semibold transition-all ${
                mode === 'register'
                  ? 'bg-white dark:bg-[#111A2E] text-[#2563EB] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A] dark:hover:text-white'
              }`}
            >
              <UserPlus size={13} />
              Create Account
            </button>
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
            <AlertCircle size={15} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {(setupRequired || mode === 'register') && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">Full Name</label>
              <input
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter your full name"
                className="w-full px-3 py-2 rounded-lg text-sm bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#CBD5E1] dark:border-[#2C3B59] focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1.5">Work Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="engineer@company.com"
              className="w-full px-3 py-2 rounded-lg text-sm bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#CBD5E1] dark:border-[#2C3B59] focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5">Password</label>
            <input
              type="password"
              required
              minLength={setupRequired || mode === 'register' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={setupRequired || mode === 'register' ? 'Minimum 8 characters' : 'Enter your password'}
              className="w-full px-3 py-2 rounded-lg text-sm bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#CBD5E1] dark:border-[#2C3B59] focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
            />
          </div>

          {(setupRequired || mode === 'register') && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">Job Title (Optional)</label>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder="e.g., Senior Manufacturing Engineer"
                className="w-full px-3 py-2 rounded-lg text-sm bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#CBD5E1] dark:border-[#2C3B59] focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
              />
            </div>
          )}

          {setupRequired && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">Organization / Workspace Name (Optional)</label>
              <input
                type="text"
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                placeholder="e.g., Daudsons Precision Manufacturing"
                className="w-full px-3 py-2 rounded-lg text-sm bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#CBD5E1] dark:border-[#2C3B59] focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
          >
            {submitting ? (
              <><Loader2 size={15} className="animate-spin" /><span>Verifying...</span></>
            ) : setupRequired ? (
              <><ShieldCheck size={15} /><span>Initialize Owner & Workspace</span></>
            ) : mode === 'register' ? (
              <><UserPlus size={15} /><span>Create Engineer Account</span></>
            ) : (
              <><Lock size={15} /><span>Sign In to Workstation</span></>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
