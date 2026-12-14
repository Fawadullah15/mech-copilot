import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { resolveCadWorkerPython } from '../services/cadProcessors/ocpBridge.ts';

export interface OcpAvailability {
  available: boolean;
  python: string;
  reason: string;
  version?: string;
}

let cachedAvailability: OcpAvailability | null = null;

export function getOcpAvailability(): OcpAvailability {
  if (cachedAvailability) return cachedAvailability;
  const python = resolveCadWorkerPython();
  const probe = spawnSync(
    python,
    [
      '-E',
      '-c',
      "import OCP; from OCP.StlAPI import StlAPI_Writer; print(getattr(OCP, '__version__', 'OCP'))",
    ],
    {
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    }
  );

  if (probe.error) {
    cachedAvailability = {
      available: false,
      python,
      reason: `${python}: ${probe.error.message}`,
    };
    return cachedAvailability;
  }

  if (probe.status !== 0) {
    const detail = (probe.stderr || probe.stdout || `exit status ${probe.status}`).trim().split('\n')[0];
    cachedAvailability = {
      available: false,
      python,
      reason: `${python}: ${detail}`,
    };
    return cachedAvailability;
  }

  cachedAvailability = {
    available: true,
    python,
    reason: 'OpenCASCADE (OCP) import verified',
    version: (probe.stdout || '').trim() || 'OCP',
  };
  return cachedAvailability;
}

export const ocpAvailability = getOcpAvailability();

export const ocpSkipReason = ocpAvailability.available
  ? false
  : `OpenCASCADE (OCP) unavailable: ${ocpAvailability.reason}`;

export const ocpDescribeOptions = { skip: ocpSkipReason } as const;

export function generateOcpFixtures(fixtureDir: string): void {
  const scriptPath = path.resolve(process.cwd(), 'server/__tests__/fixtures/generateOcpFixtures.py');
  execFileSync(ocpAvailability.python, [scriptPath, fixtureDir], {
    windowsHide: true,
    stdio: 'pipe',
  });
}
