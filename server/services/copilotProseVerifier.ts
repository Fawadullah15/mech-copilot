/**
 * Deterministic verification of LLM prose against tool outputs.
 *
 * The language model explains results; it must never invent engineering
 * numbers. After a tool loop, every engineering number claimed in the final
 * prose is cross-checked against the numbers that actually appear in tool
 * inputs, tool outputs, the user's own message, and the active project's
 * parameters. When a claimed number cannot be verified and deterministic
 * tool results exist, the prose is replaced with a deterministic summary of
 * those results. When no tools ran, unverified unit-bearing numbers are
 * flagged instead of being presented as verified results.
 */

export interface ProseVerificationResult {
  status: 'VERIFIED' | 'RESULT_UNVERIFIED' | 'NO_NUMERIC_CLAIMS';
  unverifiedNumbers: number[];
  verifiedCount: number;
  /** Replacement text when the draft prose failed verification and tool results exist. */
  replacementText?: string;
  /** Note to append when no deterministic replacement is available. */
  appendedNote?: string;
}

const NUMBER_PATTERN = /-?\d[\d,]*(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
const UNIT_PATTERN =
  /^\s*(MPa|GPa|kPa|Pa|mm|cm|m\b|N·m|Nm|N·mm|N\b|kN|kW|W\b|hp|rpm|RPM|°|deg|%|x\b|×|mm⁴|mm3|mm³|cycles|Hz)/;

function collectNumbers(value: unknown, out: number[], depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) out.push(value);
    return;
  }
  if (typeof value === 'string') {
    for (const m of value.matchAll(NUMBER_PATTERN)) {
      const n = Number(m[0].replace(/,/g, ''));
      if (Number.isFinite(n)) out.push(n);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectNumbers(item, out, depth + 1);
    }
  }
}

function decimalsOf(token: string): number {
  const cleaned = token.replace(/,/g, '');
  const dot = cleaned.indexOf('.');
  if (dot === -1) return 0;
  const exp = cleaned.search(/[eE]/);
  const frac = exp === -1 ? cleaned.slice(dot + 1) : cleaned.slice(dot + 1, exp);
  return frac.length;
}

function isVerified(claimed: number, token: string, verified: number[]): boolean {
  const decimals = decimalsOf(token);
  const factor = Math.pow(10, decimals);
  for (const v of verified) {
    if (v === claimed) return true;
    // Rounded equality at the precision the model claimed (e.g. 27.9 vs 27.94).
    if (Math.round(v * factor) / factor === claimed) return true;
    // Truncated equality (models often truncate instead of rounding).
    if (Math.trunc(v * factor) / factor === claimed) return true;
    // Small relative tolerance for unit conversions performed by the model.
    const denom = Math.max(Math.abs(v), Math.abs(claimed), 1e-9);
    if (Math.abs(v - claimed) / denom <= 0.005) return true;
  }
  return false;
}

export interface ClaimedNumber {
  value: number;
  token: string;
  hasUnit: boolean;
  index: number;
}

export function extractClaimedNumbers(text: string): ClaimedNumber[] {
  const claims: ClaimedNumber[] = [];
  for (const m of text.matchAll(NUMBER_PATTERN)) {
    const token = m[0];
    const value = Number(token.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    const after = text.slice((m.index ?? 0) + token.length, (m.index ?? 0) + token.length + 8);
    const hasUnit = UNIT_PATTERN.test(after);
    const isSmallInteger = Number.isInteger(value) && Math.abs(value) <= 10 && !token.includes('.');
    // Small bare integers are almost always enumerations ("step 2", "3 checks");
    // unit-bearing or larger/decimal numbers are engineering claims.
    if (isSmallInteger && !hasUnit) continue;
    // Four-digit years in dates are not engineering claims.
    if (Number.isInteger(value) && value >= 1900 && value <= 2100 && !hasUnit) continue;
    claims.push({ value, token, hasUnit, index: m.index ?? 0 });
  }
  return claims;
}

function buildDeterministicSummary(toolOutputs: unknown[]): string {
  const lines: string[] = [];
  for (const output of toolOutputs) {
    if (!output || typeof output !== 'object') continue;
    const o = output as Record<string, any>;
    if (typeof o.summary === 'string' && o.summary.trim()) {
      lines.push(o.summary.trim());
      continue;
    }
    if (o.code === 'INPUT_INCOMPLETE' || o.status === 'INPUT_INCOMPLETE') {
      const missing = Array.isArray(o.missingInputs) ? o.missingInputs.join(', ') : 'required inputs';
      lines.push(`INPUT_INCOMPLETE: missing ${missing}. No calculation was performed.`);
      continue;
    }
    const numericLines: string[] = [];
    for (const [key, value] of Object.entries(o)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        numericLines.push(`- ${key}: ${value}`);
      }
    }
    if (numericLines.length > 0) {
      lines.push(`Verified tool results${o.tool ? ` (${o.tool})` : ''}:\n${numericLines.slice(0, 14).join('\n')}`);
    }
    if (typeof o.validationStatus === 'string') {
      lines.push(`Validation status: ${o.validationStatus}.`);
    }
    if (typeof o.overallStatus === 'string') {
      lines.push(`Overall status: ${o.overallStatus}.`);
    }
  }
  return lines.join('\n\n');
}

export interface VerifyCopilotProseInput {
  text: string;
  /** Parsed outputs of tools that actually executed this turn. */
  toolOutputs: unknown[];
  /** Arguments the model passed to those tools. */
  toolInputs?: unknown[];
  /** The user's message this turn (numbers the user supplied are legitimate to repeat). */
  userMessage?: string;
  /** Active project parameters (user-owned values the model may repeat). */
  projectParameters?: unknown;
}

export function verifyCopilotProse(input: VerifyCopilotProseInput): ProseVerificationResult {
  const claims = extractClaimedNumbers(input.text || '');
  if (claims.length === 0) {
    return { status: 'NO_NUMERIC_CLAIMS', unverifiedNumbers: [], verifiedCount: 0 };
  }

  const verified: number[] = [];
  collectNumbers(input.toolOutputs, verified);
  collectNumbers(input.toolInputs ?? [], verified);
  if (input.userMessage) collectNumbers(input.userMessage, verified);
  if (input.projectParameters) collectNumbers(input.projectParameters, verified);

  const unverified: number[] = [];
  let verifiedCount = 0;
  for (const claim of claims) {
    if (isVerified(claim.value, claim.token, verified)) {
      verifiedCount++;
    } else {
      unverified.push(claim.value);
    }
  }

  if (unverified.length === 0) {
    return { status: 'VERIFIED', unverifiedNumbers: [], verifiedCount };
  }

  const hasToolOutputs = (input.toolOutputs || []).some((o) => o && typeof o === 'object');
  if (hasToolOutputs) {
    const summary = buildDeterministicSummary(input.toolOutputs);
    if (summary) {
      return {
        status: 'RESULT_UNVERIFIED',
        unverifiedNumbers: unverified,
        verifiedCount,
        replacementText:
          `The draft reply contained numbers that do not match the deterministic tool results (${unverified.join(', ')}), so the verified results are shown instead.\n\n${summary}`,
      };
    }
  }

  return {
    status: 'RESULT_UNVERIFIED',
    unverifiedNumbers: unverified,
    verifiedCount,
    appendedNote:
      '\n\nNote: the numbers above were not produced by a deterministic engineering tool in this reply. Ask me to run the calculation for verified results.',
  };
}

/**
 * Deterministic requirements summary for cloud providers (previously only the
 * offline provider computed requirements.missing). Identified inputs come
 * from the active project and executed tool inputs; missing inputs come from
 * INPUT_INCOMPLETE tool outputs.
 */
export function buildRequirementsSummary(input: {
  projectParameters?: Record<string, any> | null;
  toolInputs?: unknown[];
  toolOutputs?: unknown[];
}): { identified: Record<string, any>; missing: string[]; assumptions: string[] } {
  const identified: Record<string, any> = {};
  const params = input.projectParameters || {};
  for (const key of ['diameter', 'length', 'torque', 'force', 'rpm', 'materialId', 'safetyFactor', 'temperature', 'criterion']) {
    if (params[key] !== undefined && params[key] !== null) identified[key] = params[key];
  }
  for (const toolInput of input.toolInputs ?? []) {
    if (toolInput && typeof toolInput === 'object') {
      for (const [k, v] of Object.entries(toolInput as Record<string, unknown>)) {
        if (v !== undefined && v !== null) identified[k] = v;
      }
    }
  }
  const missing: string[] = [];
  const assumptions: string[] = [];
  for (const output of input.toolOutputs ?? []) {
    if (!output || typeof output !== 'object') continue;
    const o = output as Record<string, any>;
    if (Array.isArray(o.missingInputs)) {
      for (const m of o.missingInputs) {
        const s = String(m);
        if (!missing.includes(s)) missing.push(s);
      }
    }
    if (Array.isArray(o.assumptions)) {
      for (const a of o.assumptions) {
        const s = String(a);
        if (!assumptions.includes(s)) assumptions.push(s);
      }
    }
    if (o.validationStatus === 'PRELIMINARY') {
      const note = 'Static shaft results are PRELIMINARY until fatigue, stress-concentration, and critical-speed validation pass.';
      if (!assumptions.includes(note)) assumptions.push(note);
    }
  }
  return { identified, missing, assumptions };
}
