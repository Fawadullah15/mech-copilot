import path from 'node:path';

const SENSITIVE_KEY_PATTERN =
  /^(password|password_hash|passwordHash|apiKey|api_key|gemini_api_key|openai_api_key|secret|token|authorization|backup_key|encryption_key|private_key)$/i;

const SECRET_STRING_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /sk-[A-Za-z0-9\-_]{16,}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /(password|api_key|apiKey|token|secret)\s*[:=]\s*["']?([^\s"',;}{]+)["']?/gi,
];

/**
 * Redacts API keys, tokens, passwords, and secrets from arbitrary strings.
 */
export function redactSecretString(value: string): string {
  if (!value) return value;
  let redacted = value;
  redacted = redacted.replace(SECRET_STRING_PATTERNS[0], '[REDACTED_GEMINI_KEY]');
  redacted = redacted.replace(SECRET_STRING_PATTERNS[1], '[REDACTED_API_KEY]');
  redacted = redacted.replace(SECRET_STRING_PATTERNS[2], 'Bearer [REDACTED_TOKEN]');
  redacted = redacted.replace(SECRET_STRING_PATTERNS[3], (_m, keyName) => `${keyName}=[REDACTED]`);
  return redacted;
}

/**
 * Recursively strips sensitive credentials from objects/arrays before persisting logs,
 * Copilot history, exports, or client responses.
 */
export function redactSecrets<T>(input: T, depth = 0): T {
  if (depth > 10 || input === null || input === undefined) {
    return input;
  }
  if (typeof input === 'string') {
    return redactSecretString(input) as unknown as T;
  }
  if (typeof input !== 'object') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => redactSecrets(item, depth + 1)) as unknown as T;
  }
  const output: Record<string, any> = {};
  for (const [k, v] of Object.entries(input as Record<string, any>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      output[k] = '[REDACTED]';
    } else {
      output[k] = redactSecrets(v, depth + 1);
    }
  }
  return output as T;
}

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Normalizes and validates an untrusted filename into a safe single-segment basename.
 */
export function sanitizeFilename(rawName: string): string {
  if (!rawName || typeof rawName !== 'string' || rawName.includes('\0')) {
    throw new Error('Invalid filename');
  }
  if (rawName.includes('..')) {
    const normalized = rawName.replace(/\\/g, '/');
    if (normalized.split('/').some((seg) => seg === '..')) {
      throw new Error('Security Error: Path traversal segment detected in filename');
    }
  }
  const base = path.basename(rawName.replace(/\\/g, '/')).trim();
  if (!base || base === '.' || base === '..') {
    throw new Error('Unsafe filename');
  }
  const cleaned = base.replace(/[^a-zA-Z0-9._ -]/g, '_').replace(/\s+/g, '_').slice(0, 180);
  if (!cleaned || cleaned.startsWith('.') || RESERVED_WINDOWS_NAMES.test(cleaned)) {
    throw new Error('Prohibited or reserved filename');
  }
  return cleaned;
}

const ALLOWED_EXTENSION_MAP: Record<string, { category: string; mimes: string[] }> = {
  '.pdf': { category: 'reports', mimes: ['application/pdf'] },
  '.step': { category: 'cad', mimes: ['application/step'] },
  '.stp': { category: 'cad', mimes: ['application/step'] },
  '.iges': { category: 'cad', mimes: ['model/iges'] },
  '.igs': { category: 'cad', mimes: ['model/iges'] },
  '.stl': { category: 'cad', mimes: ['model/stl'] },
  '.obj': { category: 'cad', mimes: ['model/obj'] },
  '.dxf': { category: 'drawings', mimes: ['application/dxf'] },
  '.nc': { category: 'cad', mimes: ['text/x-gcode'] },
  '.tap': { category: 'cad', mimes: ['text/x-gcode'] },
  '.gcode': { category: 'cad', mimes: ['text/x-gcode'] },
  '.cnc': { category: 'cad', mimes: ['text/x-gcode'] },
  '.sldprt': { category: 'cad', mimes: ['application/x-ole-storage'] },
  '.sldasm': { category: 'cad', mimes: ['application/x-ole-storage'] },
  '.slddrw': { category: 'drawings', mimes: ['application/x-ole-storage'] },
  '.ipt': { category: 'cad', mimes: ['application/x-ole-storage'] },
  '.iam': { category: 'cad', mimes: ['application/x-ole-storage'] },
  '.idw': { category: 'drawings', mimes: ['application/x-ole-storage'] },
  '.f3d': { category: 'cad', mimes: ['application/zip'] },
  '.svg': { category: 'drawings', mimes: ['image/svg+xml'] },
  '.png': { category: 'attachments', mimes: ['image/png'] },
  '.jpg': { category: 'attachments', mimes: ['image/jpeg'] },
  '.jpeg': { category: 'attachments', mimes: ['image/jpeg'] },
  '.webp': { category: 'attachments', mimes: ['image/webp'] },
  '.csv': { category: 'attachments', mimes: ['text/csv'] },
  '.json': { category: 'analysis', mimes: ['application/json'] },
  '.txt': { category: 'attachments', mimes: ['text/plain'] },
  '.zip': { category: 'exports', mimes: ['application/zip'] },
};

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.ps1', '.sh', '.msi', '.vbs', '.js', '.mjs', '.cjs',
  '.php', '.py', '.rb', '.pl', '.html', '.htm', '.scr', '.com', '.pif',
]);

export interface ValidatedUpload {
  safeName: string;
  extension: string;
  fileType: string;
  mimeType: string;
  sizeBytes: number;
}

/**
 * Validates file extension, double extensions, magic bytes / content signatures, and size.
 * Never trusts client-supplied filenames or MIME types blindly.
 */
export function validateUploadedFile(
  rawFilename: string,
  buffer: Buffer,
  maxBytes = 25 * 1024 * 1024
): ValidatedUpload {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('File payload must be binary buffer');
  }
  if (buffer.length === 0) {
    throw new Error('Empty files are not permitted');
  }
  if (buffer.length > maxBytes) {
    throw new Error(`File size (${buffer.length} bytes) exceeds maximum allowed limit (${maxBytes} bytes)`);
  }

  const safeName = sanitizeFilename(rawFilename);
  const ext = path.extname(safeName).toLowerCase();
  if (!ext || !ALLOWED_EXTENSION_MAP[ext]) {
    throw new Error(`Unsupported or unauthorized file extension '${ext || '(none)'}'`);
  }

  // Block dangerous multi-extension payloads such as report.pdf.exe or script.bat.txt
  const parts = safeName.toLowerCase().split('.');
  for (const part of parts.slice(1)) {
    if (BLOCKED_EXTENSIONS.has(`.${part}`)) {
      throw new Error(`Executable or dangerous file extension token '.${part}' rejected`);
    }
  }

  const headerAscii = buffer.subarray(0, 256).toString('utf8').trimStart();
  let detectedMime = ALLOWED_EXTENSION_MAP[ext].mimes[0];

  if (ext === '.pdf') {
    if (!buffer.subarray(0, 5).toString('ascii').startsWith('%PDF-')) {
      throw new Error('Invalid PDF content: missing %PDF- file signature');
    }
    detectedMime = 'application/pdf';
  } else if (ext === '.png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!buffer.subarray(0, 8).equals(pngSig)) {
      throw new Error('Invalid PNG content: corrupted header signature');
    }
    detectedMime = 'image/png';
  } else if (ext === '.jpg' || ext === '.jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new Error('Invalid JPEG content: corrupted header signature');
    }
    detectedMime = 'image/jpeg';
  } else if (ext === '.webp') {
    if (
      buffer.length < 12 ||
      buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
      buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
    ) {
      throw new Error('Invalid WebP image signature');
    }
    detectedMime = 'image/webp';
  } else if (ext === '.zip') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new Error('Invalid ZIP archive signature');
    }
    detectedMime = 'application/zip';
  } else if (ext === '.json') {
    try {
      JSON.parse(buffer.toString('utf8'));
    } catch {
      throw new Error('Invalid JSON file: failed syntax validation');
    }
    detectedMime = 'application/json';
  } else if (ext === '.svg') {
    const lower = headerAscii.toLowerCase();
    if (!lower.includes('<svg') && !lower.startsWith('<?xml')) {
      throw new Error('Invalid SVG file: missing <svg root element');
    }
    const fullLower = buffer.toString('utf8').toLowerCase();
    if (fullLower.includes('<script') || fullLower.includes('javascript:')) {
      throw new Error('Unsafe SVG blocked: embedded scripts are not permitted');
    }
    detectedMime = 'image/svg+xml';
  } else if (ext === '.step' || ext === '.stp') {
    if (!headerAscii.toUpperCase().includes('ISO-10303-21')) {
      throw new Error('Invalid STEP file: missing ISO-10303-21 header');
    }
    detectedMime = 'application/step';
  } else if (ext === '.stl') {
    const isAsciiSolid = headerAscii.toLowerCase().startsWith('solid ');
    const isValidBinaryStl = buffer.length >= 84;
    if (!isAsciiSolid && !isValidBinaryStl) {
      throw new Error('Invalid STL geometry file');
    }
    detectedMime = 'model/stl';
  }

  return {
    safeName,
    extension: ext,
    fileType: ALLOWED_EXTENSION_MAP[ext].category,
    mimeType: detectedMime,
    sizeBytes: buffer.length,
  };
}

/**
 * Strips potentially sensitive filesystem paths or stack internals from client error messages.
 */
export function sanitizeErrorForClient(err: any, fallback = 'An unexpected server error occurred'): string {
  const msg = typeof err?.message === 'string' ? err.message : fallback;
  const cleaned = redactSecretString(msg)
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '[internal-path]')
    .replace(/\/(home|Users|var|tmp|srv|opt|etc)\/[^\s'"]+/g, '[internal-path]');
  return cleaned || fallback;
}
