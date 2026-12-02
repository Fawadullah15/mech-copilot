export const API_BASE_URL =
  (import.meta as any).env?.VITE_API_URL ||
  (typeof window !== 'undefined' &&
  window.location.hostname !== 'localhost' &&
  window.location.hostname !== '127.0.0.1'
    ? ''
    : 'http://localhost:3001');

const TOKEN_STORAGE_KEY = 'mech_copilot_auth_token';
let inMemoryToken: string | null = null;

export type UserRole = 'owner' | 'administrator' | 'engineer' | 'viewer';

export interface AuthUserProfile {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: string;
  jobTitle: string;
  avatarInitials: string;
  workspaceIds: string[];
}

export interface SetupStatusResponse {
  setupRequired: boolean;
  authMode: 'enforced' | 'local_workstation';
}

export interface AuthSessionResponse {
  token: string;
  expiresAt: string;
  user: AuthUserProfile;
  workspaceId?: string;
  setupRequired?: boolean;
}

export function getStoredAuthToken(): string | null {
  if (typeof sessionStorage !== 'undefined') {
    try {
      const fromStore = sessionStorage.getItem(TOKEN_STORAGE_KEY);
      if (fromStore) return fromStore;
    } catch {
      // ignore storage errors in restricted environments
    }
  }
  return inMemoryToken;
}

export function setStoredAuthToken(token: string | null): void {
  inMemoryToken = token;
  if (typeof sessionStorage !== 'undefined') {
    try {
      if (token) {
        sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
      } else {
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function clearStoredAuthToken(): void {
  setStoredAuthToken(null);
}

export async function authorizedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = getStoredAuthToken();
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(input, {
    ...init,
    headers,
    credentials: init.credentials || 'include',
  });

  if (response.status === 401 && !input.includes('/api/auth/login') && !input.includes('/api/auth/setup') && !input.includes('/api/auth/register')) {
    if (token) {
      clearStoredAuthToken();
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mech-auth-expired'));
    }
  }

  return response;
}

async function parseAuthJson<T>(res: Response, fallbackMsg: string): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) {
    throw new Error('Authentication API unreachable (server returned HTML)');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `${fallbackMsg} (HTTP ${res.status})`);
  }
  return data as T;
}

export async function fetchSetupStatus(): Promise<SetupStatusResponse> {
  const res = await fetch(`${API_BASE_URL}/api/auth/setup-status`, {
    credentials: 'include',
  });
  return parseAuthJson<SetupStatusResponse>(res, 'Failed to check setup status');
}

export async function submitFirstRunSetup(payload: {
  name: string;
  email: string;
  password: string;
  jobTitle?: string;
  workspaceName?: string;
}): Promise<AuthSessionResponse> {
  const res = await fetch(`${API_BASE_URL}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  const session = await parseAuthJson<AuthSessionResponse>(res, 'First-run administrator setup failed');
  if (session.token) {
    setStoredAuthToken(session.token);
  }
  return session;
}

export async function loginWithCredentials(email: string, password: string): Promise<AuthSessionResponse> {
  const res = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ email, password }),
  });
  const session = await parseAuthJson<AuthSessionResponse>(res, 'Sign in failed');
  if (session.token) {
    setStoredAuthToken(session.token);
  }
  return session;
}

export async function registerAccount(payload: {
  name: string;
  email: string;
  password: string;
  jobTitle?: string;
}): Promise<AuthSessionResponse> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const session = await parseAuthJson<AuthSessionResponse>(res, 'Account registration failed');
  if (session.token) {
    setStoredAuthToken(session.token);
  }
  return session;
}

export async function fetchCurrentUser(): Promise<AuthUserProfile | null> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/auth/me`);
  if (res.status === 401) {
    clearStoredAuthToken();
    return null;
  }
  const data = await parseAuthJson<{ user: AuthUserProfile | null }>(res, 'Session verification failed');
  return data.user;
}

export async function logoutSession(): Promise<void> {
  try {
    await authorizedFetch(`${API_BASE_URL}/api/auth/logout`, {
      method: 'POST',
    });
  } finally {
    clearStoredAuthToken();
  }
}
