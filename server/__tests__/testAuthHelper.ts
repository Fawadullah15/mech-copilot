import { isInitialSetupRequired, loginWithPassword, performFirstRunSetup, registerUser } from '../services/authService.js';

export interface TestSessionInfo {
  token: string;
  expiresAt: string;
  user: {
    id: string;
    name: string;
    email: string;
    role: 'owner' | 'administrator' | 'engineer' | 'viewer';
    workspaceIds: string[];
  };
}

export function ensureTestOwnerSession(
  email = 'owner-test@mech-copilot.local',
  password = 'StrongTestPassword!123',
  name = 'Test Owner'
): TestSessionInfo {
  if (isInitialSetupRequired()) {
    return performFirstRunSetup({ name, email, password });
  }
  try {
    return loginWithPassword(email, password);
  } catch {
    const reg = registerUser({ name, email, password, role: 'owner', createOwnWorkspace: true });
    return loginWithPassword(reg.user.email, password);
  }
}

export function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}
