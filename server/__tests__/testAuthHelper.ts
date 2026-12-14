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

/** Extracts the mech_session token from a login/setup HTTP response cookie. */
export function sessionTokenFromResponse(res: Response): string {
  const cookies = typeof (res.headers as any).getSetCookie === 'function'
    ? (res.headers as any).getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  for (const c of cookies) {
    const m = /mech_session=([^;]+)/.exec(String(c));
    if (m) return decodeURIComponent(m[1]);
  }
  throw new Error('mech_session cookie missing from auth response');
}

/** Parses an auth HTTP response and attaches the cookie session token. */
export async function httpAuthSession(res: Response): Promise<any> {
  const body = await res.json();
  body.token = sessionTokenFromResponse(res);
  return body;
}
