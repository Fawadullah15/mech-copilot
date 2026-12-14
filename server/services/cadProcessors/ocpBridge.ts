import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export interface OcpFaceRange {
  faceIndex: number;
  surfaceType: string;
  triangleStart: number;
  triangleCount: number;
  centroid: [number, number, number];
}

export interface OcpRecognizedFeature {
  id: string;
  featureType:
    | 'through_hole'
    | 'blind_hole'
    | 'counterbore'
    | 'countersink'
    | 'cylindrical_bore'
    | 'slot'
    | 'pocket'
    | 'recess'
    | 'boss'
    | 'step'
    | 'fillet'
    | 'chamfer'
    | 'planar_face'
    | 'cylindrical_face'
    | 'tapered_surface'
    | 'thread_feature';
  position: [number, number, number];
  orientation: [number, number, number];
  dimensions: Record<string, number | null>;
  depthMm: number | null;
  diameterMm: number | null;
  radiusMm: number | null;
  confidence: number;
  recognitionMethod: string;
  supportingFaceIndices: number[];
  uncertainReason?: string | null;
}

export interface OcpWallThicknessSample {
  faceIndex: number;
  position: [number, number, number];
  thicknessMm: number;
}

export interface OcpGeometricRisk {
  riskType:
    | 'thin_wall'
    | 'sharp_internal_corner'
    | 'small_internal_radius'
    | 'deep_pocket'
    | 'narrow_slot'
    | 'potential_undercut'
    | 'geometry_validity';
  severity: 'info' | 'warning' | 'critical';
  measuredValue: number | null;
  unit: string | null;
  location: [number, number, number] | null;
  affectedFaceIndices: number[];
  calculationMethod: string;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
}

export interface OcpAssemblyComponent {
  id: string;
  name: string;
  occurrenceCount: number;
  transformMatrix: number[] | null;
  boundingBox: {
    min: [number, number, number];
    max: [number, number, number];
    dimensions: [number, number, number];
    center: [number, number, number];
  } | null;
  volumeMm3: number | null;
  surfaceAreaMm2: number | null;
}

export interface OcpAnalysisResponse {
  available: boolean;
  ok?: boolean;
  kernelVersion?: string;
  error?: string;
  reason?: string;
  sourceUnits?: string;
  sourceLengthUnit?: string;
  unitScaleToMm?: number;
  limits?: {
    maxSolidsAnalyzed: number;
    maxTriangles: number;
  };
  truncation?: {
    solidsTruncated: boolean;
    trianglesTruncated: boolean;
    solidsTotal: number;
    solidsAnalyzed: number;
  };
  isValidBrep?: boolean;
  validityIssues?: string[];
  solidCount?: number;
  shellCount?: number;
  openShellCount?: number;
  closedShellCount?: number;
  faceCount?: number;
  edgeCount?: number;
  vertexCount?: number;
  planarFaceCount?: number;
  curvedFaceCount?: number;
  surfaceTypeCounts?: Record<string, number>;
  volume?: number | null;
  surfaceArea?: number | null;
  centerOfMass?: [number, number, number] | null;
  principalAxes?: number[][] | null;
  principalMoments?: number[] | null;
  boundingBox?: {
    min: [number, number, number];
    max: [number, number, number];
    dimensions: [number, number, number];
    center: [number, number, number];
  };
  assemblyComponents?: OcpAssemblyComponent[];
  interferencePairs?: Array<{ componentA: string; componentB: string; minDistanceMm: number }>;
  features?: OcpRecognizedFeature[];
  wallThickness?: {
    minMm: number | null;
    meanMm: number | null;
    maxMm: number | null;
    sampleCount: number;
    method: string;
    thinWallRegions: OcpWallThicknessSample[];
  } | null;
  geometricRisks?: OcpGeometricRisk[];
  triangleCount?: number;
  positions?: number[];
  faceTriangleRanges?: OcpFaceRange[];
}

function parseFirstJsonObject<T>(stdout: string): T {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // OCCT can emit transfer statistics around the JSON payload on some
    // platforms. Parse the first complete JSON object and ignore kernel
    // chatter outside it; malformed payloads still fail below.
    const start = stdout.indexOf('{');
    if (start === -1) throw new Error('Worker stdout did not contain a JSON object');
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < stdout.length; i++) {
      const ch = stdout[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return JSON.parse(stdout.slice(start, i + 1)) as T;
        }
      }
    }
    throw new Error('Worker stdout contained an incomplete JSON object');
  }
}

export function resolveCadWorkerPython(): string {
  const explicit = process.env.CAD_WORKER_PYTHON?.trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  const winVenv = path.resolve(process.cwd(), 'server', 'workers', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;

  const unixVenv = path.resolve(process.cwd(), 'server', 'workers', '.venv', 'bin', 'python');
  if (fs.existsSync(unixVenv)) return unixVenv;

  if (process.platform === 'win32') return 'python';
  if (process.env.VIRTUAL_ENV) {
    const venvPy = path.join(process.env.VIRTUAL_ENV, 'bin', 'python');
    if (fs.existsSync(venvPy)) return venvPy;
  }
  return 'python3';
}

export function runOcpWorkerSync(
  filePath: string,
  format: 'STEP' | 'IGES',
  options?: { timeoutMs?: number; maxTriangles?: number; deepInspect?: boolean }
): OcpAnalysisResponse | null {
  try {
    const workerScript = path.resolve(process.cwd(), 'server', 'workers', 'cad_geometry_worker.py');
    const pythonCmd = resolveCadWorkerPython();
    const res = spawnSync(pythonCmd, ['-E', workerScript], {
      input: JSON.stringify({
        filePath,
        format,
        maxTriangles: options?.maxTriangles ?? 120000,
        deepInspect: options?.deepInspect ?? true,
      }),
      encoding: 'utf8',
      timeout: options?.timeoutMs ?? 25000,
      maxBuffer: 50 * 1024 * 1024,
      windowsHide: true,
    });
    if (res.error || !res.stdout) return null;
    return parseFirstJsonObject<OcpAnalysisResponse>(res.stdout);
  } catch {
    return null;
  }
}

async function runOcpWorkerViaHttp(
  workersBaseUrl: string,
  filePath: string,
  format: 'STEP' | 'IGES',
  options?: { timeoutMs?: number; maxTriangles?: number; deepInspect?: boolean; signal?: AbortSignal }
): Promise<OcpAnalysisResponse> {
  const timeoutMs = options?.timeoutMs ?? 30000;
  const fileBuffer = await fs.promises.readFile(filePath);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  if (options?.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new Error('PROCESSING_CANCELLED: Geometry worker aborted');
    }
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    const endpoint = new URL('/analyze', workersBaseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const workerSecret = process.env.CAD_WORKER_SECRET?.trim();
    if (workerSecret) {
      headers['x-cad-worker-secret'] = workerSecret;
    }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fileContentBase64: fileBuffer.toString('base64'),
        format,
        maxTriangles: options?.maxTriangles ?? 120000,
        deepInspect: options?.deepInspect ?? true,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Geometry worker HTTP ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as OcpAnalysisResponse;
  } catch (err: any) {
    if (options?.signal?.aborted) {
      throw new Error('PROCESSING_CANCELLED: Geometry worker aborted');
    }
    if (err?.name === 'AbortError') {
      throw new Error(`PROCESSING_TIMEOUT: Geometry kernel exceeded ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (options?.signal) {
      options.signal.removeEventListener('abort', onParentAbort);
    }
  }
}

export function runOcpWorkerAsync(
  filePath: string,
  format: 'STEP' | 'IGES',
  options?: { timeoutMs?: number; maxTriangles?: number; deepInspect?: boolean; signal?: AbortSignal }
): Promise<OcpAnalysisResponse> {
  const workersUrl = process.env.WORKERS_URL?.trim();
  if (workersUrl) {
    return runOcpWorkerViaHttp(workersUrl, filePath, format, options);
  }

  return new Promise((resolve, reject) => {
    const workerScript = path.resolve(process.cwd(), 'server', 'workers', 'cad_geometry_worker.py');
    const pythonCmd = resolveCadWorkerPython();
    const timeoutMs = options?.timeoutMs ?? 30000;

    const child = spawn(pythonCmd, ['-E', workerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (options?.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill('SIGTERM');
      reject(new Error('PROCESSING_CANCELLED: Geometry worker aborted'));
    };

    if (options?.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort);
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill('SIGTERM');
      reject(new Error(`PROCESSING_TIMEOUT: Geometry kernel exceeded ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 50 * 1024 * 1024) {
        if (!settled) {
          settled = true;
          cleanup();
          child.kill('SIGTERM');
          reject(new Error('Geometry worker output exceeded 50 MB buffer limit'));
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!stdout.trim()) {
        reject(new Error(stderr.trim() || `Geometry worker exited with code ${code}`));
        return;
      }
      try {
        resolve(parseFirstJsonObject<OcpAnalysisResponse>(stdout));
      } catch {
        reject(new Error(`Invalid JSON from geometry worker: ${stdout.slice(0, 200)}`));
      }
    });

    child.stdin.write(
      JSON.stringify({
        filePath,
        format,
        maxTriangles: options?.maxTriangles ?? 120000,
        deepInspect: options?.deepInspect ?? true,
      })
    );
    child.stdin.end();
  });
}

export interface ShaftSectionSpec {
  sectionId?: string;
  diameterMm: number;
  lengthMm: number;
  provenance?: 'USER_PROVIDED' | 'IMPORTED' | 'CONFIRMED_ASSUMPTION' | 'ENGINEERING_SELECTED';
}

export interface OcpShaftGenerationRequest {
  geometryType: 'solid_shaft';
  unit: 'mm';
  sections: ShaftSectionSpec[];
  features?: any[];
  maxTriangles?: number;
}

export interface OcpShaftGenerationResponse {
  available: boolean;
  ok?: boolean;
  reason?: string;
  error?: string;
  kernelVersion?: string;
  geometryType?: 'solid_shaft';
  unit?: 'mm';
  validationStatus?: 'VALIDATED' | 'FAILED';
  isValidBrep?: boolean;
  validityIssues?: string[];
  solidCount?: number;
  shellCount?: number;
  faceCount?: number;
  edgeCount?: number;
  vertexCount?: number;
  volumeMm3?: number;
  analyticalVolumeMm3?: number;
  volumeRelativeError?: number;
  surfaceAreaMm2?: number;
  centerOfMass?: [number, number, number];
  boundingBox?: {
    min: [number, number, number];
    max: [number, number, number];
    dimensions: [number, number, number];
    center: [number, number, number];
  };
  totalLengthMm?: number;
  maxDiameterMm?: number;
  minDiameterMm?: number;
  sectionCount?: number;
  featureResults?: Array<{
    featureId: string;
    type: string;
    operation: string;
    success: boolean;
    measuredDimensions: Record<string, any>;
  }>;
  stepExport?: {
    format: 'STEP';
    unit: 'MM';
    byteLength: number;
    reimportVerified: boolean;
    reimportedValidBrep: boolean;
    reimportedSolidCount: number;
    reimportedVolumeMm3: number;
  };
  stepBase64?: string;
  stlExport?: {
    format: 'STL';
    unit: 'MM';
    encoding: 'binary';
    byteLength: number;
    triangleCount: number;
    linearDeflectionMm: number;
    angularDeflectionRad: number;
    roundTripVerified: boolean;
    roundTripVolumeMm3: number;
    volumeRelativeError: number;
    boundingBoxDimensions: [number, number, number];
  };
  stlBase64?: string;
  tessellation?: {
    linearDeflectionMm: number;
    angularDeflectionRad: number;
    triangleCount: number;
    positions: number[];
    faceTriangleRanges: Array<{
      faceIndex: number;
      surfaceType: string;
      triangleStart: number;
      triangleCount: number;
    }>;
  };
}


async function generateShaftViaHttp(
  workersBaseUrl: string,
  req: OcpShaftGenerationRequest,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<OcpShaftGenerationResponse> {
  const timeoutMs = options?.timeoutMs ?? 30000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  if (options?.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new Error('PROCESSING_CANCELLED: CAD generation worker aborted');
    }
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    const endpoint = new URL('/generate', workersBaseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const workerSecret = process.env.CAD_WORKER_SECRET?.trim();
    if (workerSecret) headers['x-cad-worker-secret'] = workerSecret;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'generate_shaft',
        geometryType: req.geometryType,
        unit: req.unit,
        sections: req.sections.map((s) => ({
          ...(s.sectionId ? { sectionId: s.sectionId } : {}),
          diameterMm: s.diameterMm,
          lengthMm: s.lengthMm,
        })),
        features: req.features || [],
        maxTriangles: req.maxTriangles ?? 120000,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`CAD generation worker HTTP ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as OcpShaftGenerationResponse;
  } catch (err: any) {
    if (options?.signal?.aborted) throw new Error('PROCESSING_CANCELLED: CAD generation worker aborted');
    if (err?.name === 'AbortError') throw new Error(`PROCESSING_TIMEOUT: CAD generation kernel exceeded ${timeoutMs}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
    if (options?.signal) options.signal.removeEventListener('abort', onParentAbort);
  }
}

export function generateShaftViaOcpWorkerSync(
  req: OcpShaftGenerationRequest,
  options?: { timeoutMs?: number }
): OcpShaftGenerationResponse {
  const workerScript = path.resolve(process.cwd(), 'server', 'workers', 'cad_geometry_worker.py');
  const pythonCmd = resolveCadWorkerPython();
  const res = spawnSync(pythonCmd, ['-E', workerScript], {
    input: JSON.stringify({
      action: 'generate_shaft',
      geometryType: req.geometryType,
      unit: req.unit,
      sections: req.sections.map((s) => ({
        ...(s.sectionId ? { sectionId: s.sectionId } : {}),
        diameterMm: s.diameterMm,
        lengthMm: s.lengthMm,
      })),
      features: req.features || [],
      maxTriangles: req.maxTriangles ?? 120000,
    }),
    encoding: 'utf8',
    timeout: options?.timeoutMs ?? 30000,
    maxBuffer: 50 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.error) {
    throw res.error;
  }
  if (!res.stdout || !res.stdout.trim()) {
    throw new Error(res.stderr?.trim() || `CAD generation worker exited with status ${res.status}`);
  }
  return parseFirstJsonObject<OcpShaftGenerationResponse>(res.stdout);
}

export function generateShaftViaOcpWorker(
  req: OcpShaftGenerationRequest,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<OcpShaftGenerationResponse> {
  const workersUrl = process.env.WORKERS_URL?.trim();
  if (workersUrl) {
    return generateShaftViaHttp(workersUrl, req, options);
  }
  return new Promise((resolve, reject) => {
    const workerScript = path.resolve(process.cwd(), 'server', 'workers', 'cad_geometry_worker.py');
    const pythonCmd = resolveCadWorkerPython();
    const timeoutMs = options?.timeoutMs ?? 30000;

    const child = spawn(pythonCmd, ['-E', workerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (options?.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill('SIGTERM');
      reject(new Error('PROCESSING_CANCELLED: CAD generation worker aborted'));
    };

    if (options?.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort);
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill('SIGTERM');
      reject(new Error(`PROCESSING_TIMEOUT: CAD generation kernel exceeded ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 50 * 1024 * 1024) {
        if (!settled) {
          settled = true;
          cleanup();
          child.kill('SIGTERM');
          reject(new Error('CAD generation worker output exceeded 50 MB buffer limit'));
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!stdout.trim()) {
        reject(new Error(stderr.trim() || `CAD generation worker exited with code ${code}`));
        return;
      }
      try {
        resolve(parseFirstJsonObject<OcpShaftGenerationResponse>(stdout));
      } catch {
        reject(new Error(`Invalid JSON from CAD generation worker: ${stdout.slice(0, 200)}`));
      }
    });

    child.stdin.write(
      JSON.stringify({
        action: 'generate_shaft',
        geometryType: req.geometryType,
        unit: req.unit,
        sections: req.sections.map((s) => ({
          ...(s.sectionId ? { sectionId: s.sectionId } : {}),
          diameterMm: s.diameterMm,
          lengthMm: s.lengthMm,
        })),
        features: req.features || [],
        maxTriangles: req.maxTriangles ?? 120000,
      })
    );
    child.stdin.end();
  });
}
