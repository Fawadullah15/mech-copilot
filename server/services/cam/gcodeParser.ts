/**
 * Deterministic ISO / RS-274NGC CNC G-code Parser.
 * Parses G-code text into structured commands, modal machine states, interpreted motions,
 * dialect assumptions, warnings, and unsupported instruction records without executing code.
 */

export type MotionMode = 'G00' | 'G01' | 'G02' | 'G03';
export type PlaneMode = 'G17' | 'G18' | 'G19';
export type UnitMode = 'mm' | 'in';
export type PositioningMode = 'G90' | 'G91';
export type FeedMode = 'G94' | 'G95';
export type CutterCompMode = 'G40' | 'G41' | 'G42';
export type ToolLengthCompMode = 'G43' | 'G49';
export type SpindleState = 'M03' | 'M04' | 'M05';
export type CoolantState = 'M08' | 'M09';

export interface ModalMachineState {
  motionMode: MotionMode;
  plane: PlaneMode;
  units: UnitMode;
  unitsAssumed: boolean;
  positioning: PositioningMode;
  feedMode: FeedMode;
  cutterComp: CutterCompMode;
  toolLengthComp: ToolLengthCompMode;
  toolLengthOffsetH: number | null;
  cutterCompOffsetD: number | null;
  wcs: string;
  wcsExplicit: boolean;
  cannedCycle: string | null;
  cannedCycleR: number | null;
  cannedCycleZ: number | null;
  cannedCycleQ: number | null;
  cannedCycleP: number | null;
  spindleState: SpindleState;
  spindleRpm: number | null;
  feedRate: number | null;
  activeTool: string | null;
  coolant: CoolantState;
  position: [number, number, number];
}

export interface ParsedWord {
  letter: string;
  value: number;
  raw: string;
}

export interface ParsedGcodeLine {
  lineNumber: number;
  blockNumber: number | null;
  rawText: string;
  cleanText: string;
  comment: string | null;
  words: ParsedWord[];
  unsupportedTokens: string[];
}

export interface InterpretedMotion {
  lineNumber: number;
  kind:
    | 'rapid'
    | 'linear_cut'
    | 'arc_cw'
    | 'arc_ccw'
    | 'canned_cycle'
    | 'dwell'
    | 'tool_change'
    | 'reference_return'
    | 'program_end'
    | 'state_change';
  startPos: [number, number, number];
  endPos: [number, number, number];
  arcCenter: [number, number, number] | null;
  arcRadius: number | null;
  arcAngleRad: number | null;
  arcError: string | null;
  dwellSeconds: number | null;
  cannedCycleCode: string | null;
  stateAfter: ModalMachineState;
}

export interface ParserIssue {
  lineNumber: number;
  code: string;
  severity: 'WARNING' | 'FAIL';
  message: string;
  token?: string;
}

export interface GcodeParseResult {
  parserVersion: string;
  dialect: string;
  dialectAssumptions: string[];
  totalSourceLines: number;
  nonEmptyProgramLines: number;
  hasProgramEnd: boolean;
  units: UnitMode;
  unitsAssumed: boolean;
  toolsDetected: string[];
  wcsUsed: string[];
  parsedLines: ParsedGcodeLine[];
  motions: InterpretedMotion[];
  warnings: ParserIssue[];
  unsupportedInstructions: Array<{ lineNumber: number; token: string; reason: string }>;
  finalState: ModalMachineState;
}

const SUPPORTED_G_CODES = new Set([
  0, 1, 2, 3, 4,
  17, 18, 19,
  20, 21,
  28, 30,
  40, 41, 42, 43, 49,
  54, 55, 56, 57, 58, 59,
  80, 81, 82, 83, 84, 85, 86, 87, 88, 89,
  90, 91, 94, 95, 98, 99,
]);

const SUPPORTED_M_CODES = new Set([0, 1, 2, 3, 4, 5, 6, 8, 9, 30]);
const SUPPORTED_LETTERS = new Set(['N', 'G', 'M', 'T', 'S', 'F', 'X', 'Y', 'Z', 'I', 'J', 'K', 'R', 'P', 'Q', 'H', 'D']);

const MAX_LINES = 250_000;
const MAX_BYTES = 20 * 1024 * 1024;

function r6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function cloneState(s: ModalMachineState): ModalMachineState {
  return {
    ...s,
    position: [s.position[0], s.position[1], s.position[2]],
  };
}

function solveArc2D(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  iOffset: number | null,
  jOffset: number | null,
  rParam: number | null,
  cw: boolean
): { cx: number; cy: number; radius: number; angleRad: number; error: string | null } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const chord = Math.hypot(dx, dy);

  if (iOffset !== null || jOffset !== null) {
    const cx = x0 + (iOffset ?? 0);
    const cy = y0 + (jOffset ?? 0);
    const rStart = Math.hypot(x0 - cx, y0 - cy);
    const rEnd = Math.hypot(x1 - cx, y1 - cy);
    if (rStart < 1e-6) {
      return { cx, cy, radius: 0, angleRad: 0, error: 'Zero-radius arc from I/J/K center offset' };
    }
    const radiusDiff = Math.abs(rStart - rEnd);
    let err: string | null = null;
    if (radiusDiff > Math.max(0.05, rStart * 0.01)) {
      err = `Arc endpoint radius mismatch: start R=${rStart.toFixed(4)}, end R=${rEnd.toFixed(4)}`;
    }
    const a0 = Math.atan2(y0 - cy, x0 - cx);
    const a1 = Math.atan2(y1 - cy, x1 - cx);
    let sweep = cw ? a0 - a1 : a1 - a0;
    if (chord < 1e-6) {
      sweep = 2 * Math.PI; // Full circle
    } else {
      while (sweep <= 0) sweep += 2 * Math.PI;
      while (sweep > 2 * Math.PI + 1e-9) sweep -= 2 * Math.PI;
    }
    return { cx, cy, radius: rStart, angleRad: sweep, error: err };
  }

  if (rParam !== null) {
    const rAbs = Math.abs(rParam);
    if (rAbs < 1e-6) {
      return { cx: x0, cy: y0, radius: 0, angleRad: 0, error: 'Zero R arc radius specified' };
    }
    if (chord < 1e-6) {
      return {
        cx: x0,
        cy: y0,
        radius: rAbs,
        angleRad: 0,
        error: 'Ambiguous full-circle arc using R parameter; use I/J/K center offsets instead',
      };
    }
    if (chord > 2 * rAbs + 1e-4) {
      return {
        cx: (x0 + x1) / 2,
        cy: (y0 + y1) / 2,
        radius: rAbs,
        angleRad: 0,
        error: `Arc radius R=${rAbs} is smaller than half chord (${(chord / 2).toFixed(4)})`,
      };
    }
    const halfChord = chord / 2;
    const h = Math.sqrt(Math.max(0, rAbs * rAbs - halfChord * halfChord));
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    const ux = -dy / chord;
    const uy = dx / chord;
    // Standard ISO: R > 0 chooses <= 180 deg, R < 0 chooses > 180 deg
    const chooseSign = (cw ? -1 : 1) * (rParam >= 0 ? 1 : -1);
    const cx = mx + chooseSign * h * ux;
    const cy = my + chooseSign * h * uy;
    const a0 = Math.atan2(y0 - cy, x0 - cx);
    const a1 = Math.atan2(y1 - cy, x1 - cx);
    let sweep = cw ? a0 - a1 : a1 - a0;
    while (sweep <= 0) sweep += 2 * Math.PI;
    return { cx, cy, radius: rAbs, angleRad: sweep, error: null };
  }

  return {
    cx: (x0 + x1) / 2,
    cy: (y0 + y1) / 2,
    radius: 0,
    angleRad: 0,
    error: 'Circular interpolation (G02/G03) requires I/J/K offsets or R radius',
  };
}

export function parseGcodeProgram(sourceText: string): GcodeParseResult {
  if (Buffer.byteLength(sourceText, 'utf8') > MAX_BYTES) {
    throw new Error(`G-code program exceeds maximum supported size (${MAX_BYTES / (1024 * 1024)} MB)`);
  }

  const rawLines = sourceText.split(/\r?\n/);
  if (rawLines.length > MAX_LINES) {
    throw new Error(`G-code program exceeds maximum supported line count (${MAX_LINES.toLocaleString()} lines)`);
  }

  const state: ModalMachineState = {
    motionMode: 'G00',
    plane: 'G17',
    units: 'mm',
    unitsAssumed: true,
    positioning: 'G90',
    feedMode: 'G94',
    cutterComp: 'G40',
    toolLengthComp: 'G49',
    toolLengthOffsetH: null,
    cutterCompOffsetD: null,
    wcs: 'G54',
    wcsExplicit: false,
    cannedCycle: null,
    cannedCycleR: null,
    cannedCycleZ: null,
    cannedCycleQ: null,
    cannedCycleP: null,
    spindleState: 'M05',
    spindleRpm: null,
    feedRate: null,
    activeTool: null,
    coolant: 'M09',
    position: [0, 0, 0],
  };

  const parsedLines: ParsedGcodeLine[] = [];
  const motions: InterpretedMotion[] = [];
  const warnings: ParserIssue[] = [];
  const unsupportedInstructions: Array<{ lineNumber: number; token: string; reason: string }> = [];
  const toolsDetected = new Set<string>();
  const wcsUsed = new Set<string>();

  let nonEmptyProgramLines = 0;
  let hasProgramEnd = false;
  let dialect = 'ISO / RS-274NGC (Fanuc/Haas style)';
  const dialectAssumptions: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const lineNumber = i + 1;
    const rawText = rawLines[i];

    // Extract comments (parentheses and/or semicolon)
    const parenMatches = rawText.match(/\([^)]*\)/g) || [];
    const semiIdx = rawText.indexOf(';');
    const semiComment = semiIdx >= 0 ? rawText.slice(semiIdx + 1).trim() : null;
    const commentParts = [...parenMatches.map((c) => c.slice(1, -1).trim()), ...(semiComment ? [semiComment] : [])].filter(Boolean);
    const comment = commentParts.length > 0 ? commentParts.join(' | ') : null;

    const cleanText = rawText
      .replace(/\([^)]*\)/g, ' ')
      .split(';')[0]
      .trim()
      .toUpperCase();

    if (!cleanText || cleanText === '%') {
      continue;
    }
    if (cleanText.startsWith('O') && /^O\d+$/.test(cleanText)) {
      dialect = 'Fanuc / Haas ISO O-number program';
      nonEmptyProgramLines++;
      parsedLines.push({ lineNumber, blockNumber: null, rawText, cleanText, comment, words: [], unsupportedTokens: [] });
      continue;
    }

    nonEmptyProgramLines++;

    const words: ParsedWord[] = [];
    const unsupportedTokens: string[] = [];
    let blockNumber: number | null = null;

    // Match letter + signed number, or detect unrecognized non-whitespace tokens
    const tokenRegex = /([A-Z])([-+]?(?:\d+\.?\d*|\.\d+))|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRegex.exec(cleanText)) !== null) {
      if (m[1] && m[2]) {
        const letter = m[1];
        const value = Number(m[2]);
        const raw = `${letter}${m[2]}`;
        if (!Number.isFinite(value)) {
          unsupportedTokens.push(raw);
          continue;
        }
        if (!SUPPORTED_LETTERS.has(letter)) {
          unsupportedTokens.push(raw);
          unsupportedInstructions.push({
            lineNumber,
            token: raw,
            reason: `Unsupported address letter "${letter}"`,
          });
          continue;
        }
        if (letter === 'N') {
          blockNumber = Math.round(value);
          continue;
        }
        words.push({ letter, value, raw });
      } else if (m[3]) {
        const tok = m[3];
        if (tok === '/') continue; // optional block skip
        unsupportedTokens.push(tok);
        unsupportedInstructions.push({
          lineNumber,
          token: tok,
          reason: `Unrecognized syntax or controller-specific keyword "${tok}"`,
        });
      }
    }

    parsedLines.push({
      lineNumber,
      blockNumber,
      rawText,
      cleanText,
      comment,
      words,
      unsupportedTokens,
    });

    // Apply modal & non-modal words for this block
    const startPos: [number, number, number] = [state.position[0], state.position[1], state.position[2]];
    let targetX = startPos[0];
    let targetY = startPos[1];
    let targetZ = startPos[2];
    let hasX = false, hasY = false, hasZ = false;
    let wordI: number | null = null, wordJ: number | null = null, wordK: number | null = null, wordR: number | null = null;
    let wordP: number | null = null, wordQ: number | null = null;
    let isDwell = false;
    let isRefReturn = false;
    let isToolChange = false;
    let isProgramEnd = false;
    let invokedCannedCode: string | null = null;

    for (const w of words) {
      if (w.letter === 'G') {
        const gCode = Math.round(w.value * 10) / 10;
        if (!SUPPORTED_G_CODES.has(gCode)) {
          unsupportedInstructions.push({
            lineNumber,
            token: w.raw,
            reason: `Unsupported G-code G${gCode}`,
          });
          warnings.push({
            lineNumber,
            code: 'UNSUPPORTED_G_CODE',
            severity: 'WARNING',
            message: `Unsupported G-code ${w.raw} encountered; motion behavior may differ on controller.`,
            token: w.raw,
          });
          continue;
        }
        if (gCode === 0) { state.motionMode = 'G00'; state.cannedCycle = null; }
        else if (gCode === 1) { state.motionMode = 'G01'; state.cannedCycle = null; }
        else if (gCode === 2) { state.motionMode = 'G02'; state.cannedCycle = null; }
        else if (gCode === 3) { state.motionMode = 'G03'; state.cannedCycle = null; }
        else if (gCode === 4) { isDwell = true; }
        else if (gCode === 17) { state.plane = 'G17'; }
        else if (gCode === 18) { state.plane = 'G18'; }
        else if (gCode === 19) { state.plane = 'G19'; }
        else if (gCode === 20) { state.units = 'in'; state.unitsAssumed = false; }
        else if (gCode === 21) { state.units = 'mm'; state.unitsAssumed = false; }
        else if (gCode === 28 || gCode === 30) { isRefReturn = true; }
        else if (gCode === 40) { state.cutterComp = 'G40'; }
        else if (gCode === 41) { state.cutterComp = 'G41'; }
        else if (gCode === 42) { state.cutterComp = 'G42'; }
        else if (gCode === 43) { state.toolLengthComp = 'G43'; }
        else if (gCode === 49) { state.toolLengthComp = 'G49'; state.toolLengthOffsetH = null; }
        else if (gCode >= 54 && gCode <= 59) {
          state.wcs = `G${gCode}`;
          state.wcsExplicit = true;
          wcsUsed.add(state.wcs);
        } else if (gCode === 80) {
          state.cannedCycle = null;
        } else if (gCode >= 81 && gCode <= 89) {
          state.cannedCycle = `G${gCode}`;
          invokedCannedCode = `G${gCode}`;
        } else if (gCode === 90) { state.positioning = 'G90'; }
        else if (gCode === 91) { state.positioning = 'G91'; }
        else if (gCode === 94) { state.feedMode = 'G94'; }
        else if (gCode === 95) { state.feedMode = 'G95'; }
      } else if (w.letter === 'M') {
        const mCode = Math.round(w.value);
        if (!SUPPORTED_M_CODES.has(mCode)) {
          unsupportedInstructions.push({
            lineNumber,
            token: w.raw,
            reason: `Unsupported M-code M${mCode}`,
          });
          continue;
        }
        if (mCode === 3) state.spindleState = 'M03';
        else if (mCode === 4) state.spindleState = 'M04';
        else if (mCode === 5) state.spindleState = 'M05';
        else if (mCode === 6) isToolChange = true;
        else if (mCode === 8) state.coolant = 'M08';
        else if (mCode === 9) state.coolant = 'M09';
        else if (mCode === 2 || mCode === 30) {
          isProgramEnd = true;
          hasProgramEnd = true;
          state.spindleState = 'M05';
          state.coolant = 'M09';
        }
      } else if (w.letter === 'T') {
        state.activeTool = `T${Math.round(w.value)}`;
        toolsDetected.add(state.activeTool);
      } else if (w.letter === 'S') {
        state.spindleRpm = w.value;
      } else if (w.letter === 'F') {
        state.feedRate = w.value;
      } else if (w.letter === 'H') {
        state.toolLengthOffsetH = Math.round(w.value);
      } else if (w.letter === 'D') {
        state.cutterCompOffsetD = Math.round(w.value);
      } else if (w.letter === 'I') {
        wordI = w.value;
      } else if (w.letter === 'J') {
        wordJ = w.value;
      } else if (w.letter === 'K') {
        wordK = w.value;
      } else if (w.letter === 'R') {
        wordR = w.value;
      } else if (w.letter === 'P') {
        wordP = w.value;
      } else if (w.letter === 'Q') {
        wordQ = w.value;
      } else if (w.letter === 'X') {
        targetX = state.positioning === 'G90' ? w.value : startPos[0] + w.value;
        hasX = true;
      } else if (w.letter === 'Y') {
        targetY = state.positioning === 'G90' ? w.value : startPos[1] + w.value;
        hasY = true;
      } else if (w.letter === 'Z') {
        targetZ = state.positioning === 'G90' ? w.value : startPos[2] + w.value;
        hasZ = true;
      }
    }

    if (state.cannedCycle) {
      if (wordR !== null) state.cannedCycleR = wordR;
      if (hasZ) state.cannedCycleZ = targetZ;
      if (wordQ !== null) state.cannedCycleQ = wordQ;
      if (wordP !== null) state.cannedCycleP = wordP;
    }

    const moved = hasX || hasY || hasZ || (wordI !== null || wordJ !== null || wordK !== null);

    if (isDwell) {
      const dwellSec = wordP !== null ? (wordP >= 50 ? wordP / 1000 : wordP) : (hasX ? targetX : 0);
      motions.push({
        lineNumber,
        kind: 'dwell',
        startPos,
        endPos: startPos,
        arcCenter: null,
        arcRadius: null,
        arcAngleRad: null,
        arcError: null,
        dwellSeconds: r6(dwellSec),
        cannedCycleCode: null,
        stateAfter: cloneState(state),
      });
      continue;
    }

    if (isToolChange) {
      motions.push({
        lineNumber,
        kind: 'tool_change',
        startPos,
        endPos: startPos,
        arcCenter: null,
        arcRadius: null,
        arcAngleRad: null,
        arcError: null,
        dwellSeconds: null,
        cannedCycleCode: null,
        stateAfter: cloneState(state),
      });
    }

    if (isRefReturn) {
      const endPos: [number, number, number] = [
        hasX ? 0 : startPos[0],
        hasY ? 0 : startPos[1],
        hasZ ? 0 : startPos[2],
      ];
      state.position = endPos;
      motions.push({
        lineNumber,
        kind: 'reference_return',
        startPos,
        endPos,
        arcCenter: null,
        arcRadius: null,
        arcAngleRad: null,
        arcError: null,
        dwellSeconds: null,
        cannedCycleCode: null,
        stateAfter: cloneState(state),
      });
      continue;
    }

    if (state.cannedCycle && (invokedCannedCode || hasX || hasY)) {
      const holeX = targetX;
      const holeY = targetY;
      const retractZ = state.cannedCycleR ?? startPos[2];
      const depthZ = state.cannedCycleZ ?? targetZ;
      const endPos: [number, number, number] = [holeX, holeY, retractZ];
      state.position = endPos;
      motions.push({
        lineNumber,
        kind: 'canned_cycle',
        startPos,
        endPos: [holeX, holeY, depthZ],
        arcCenter: null,
        arcRadius: null,
        arcAngleRad: null,
        arcError: null,
        dwellSeconds: state.cannedCycleP,
        cannedCycleCode: state.cannedCycle,
        stateAfter: cloneState(state),
      });
      continue;
    }

    if (moved) {
      const endPos: [number, number, number] = [r6(targetX), r6(targetY), r6(targetZ)];
      state.position = endPos;

      if (state.motionMode === 'G02' || state.motionMode === 'G03') {
        const cw = state.motionMode === 'G02';
        let solved;
        let arcCenter: [number, number, number] = [endPos[0], endPos[1], endPos[2]];

        if (state.plane === 'G17') {
          solved = solveArc2D(startPos[0], startPos[1], endPos[0], endPos[1], wordI, wordJ, wordR, cw);
          arcCenter = [r6(solved.cx), r6(solved.cy), r6((startPos[2] + endPos[2]) / 2)];
        } else if (state.plane === 'G18') {
          solved = solveArc2D(startPos[0], startPos[2], endPos[0], endPos[2], wordI, wordK, wordR, cw);
          arcCenter = [r6(solved.cx), r6((startPos[1] + endPos[1]) / 2), r6(solved.cy)];
        } else {
          solved = solveArc2D(startPos[1], startPos[2], endPos[1], endPos[2], wordJ, wordK, wordR, cw);
          arcCenter = [r6((startPos[0] + endPos[0]) / 2), r6(solved.cx), r6(solved.cy)];
        }

        if (solved.error) {
          warnings.push({
            lineNumber,
            code: 'INVALID_ARC_DEFINITION',
            severity: 'FAIL',
            message: solved.error,
          });
        }

        motions.push({
          lineNumber,
          kind: cw ? 'arc_cw' : 'arc_ccw',
          startPos,
          endPos,
          arcCenter,
          arcRadius: r6(solved.radius),
          arcAngleRad: r6(solved.angleRad),
          arcError: solved.error,
          dwellSeconds: null,
          cannedCycleCode: null,
          stateAfter: cloneState(state),
        });
      } else {
        motions.push({
          lineNumber,
          kind: state.motionMode === 'G00' ? 'rapid' : 'linear_cut',
          startPos,
          endPos,
          arcCenter: null,
          arcRadius: null,
          arcAngleRad: null,
          arcError: null,
          dwellSeconds: null,
          cannedCycleCode: null,
          stateAfter: cloneState(state),
        });
      }
    } else if (isProgramEnd) {
      motions.push({
        lineNumber,
        kind: 'program_end',
        startPos,
        endPos: startPos,
        arcCenter: null,
        arcRadius: null,
        arcAngleRad: null,
        arcError: null,
        dwellSeconds: null,
        cannedCycleCode: null,
        stateAfter: cloneState(state),
      });
    }
  }

  if (state.unitsAssumed) {
    dialectAssumptions.push('No G20 (inch) or G21 (mm) unit command found; assumed metric (mm).');
    warnings.push({
      lineNumber: 1,
      code: 'MISSING_UNIT_COMMAND',
      severity: 'WARNING',
      message: 'Program omits explicit G20 (inch) or G21 (mm) unit selection.',
    });
  }
  if (!state.wcsExplicit) {
    dialectAssumptions.push('No explicit G54–G59 work coordinate system selected; assumed G54.');
    warnings.push({
      lineNumber: 1,
      code: 'MISSING_WCS_COMMAND',
      severity: 'WARNING',
      message: 'Program omits explicit work coordinate system (G54–G59); defaulting to G54.',
    });
  }
  if (!hasProgramEnd) {
    warnings.push({
      lineNumber: rawLines.length,
      code: 'MISSING_PROGRAM_END',
      severity: 'WARNING',
      message: 'Program does not end with M30 or M02.',
    });
  }

  return {
    parserVersion: '2.0.0',
    dialect,
    dialectAssumptions,
    totalSourceLines: rawLines.length,
    nonEmptyProgramLines,
    hasProgramEnd,
    units: state.units,
    unitsAssumed: state.unitsAssumed,
    toolsDetected: Array.from(toolsDetected),
    wcsUsed: Array.from(wcsUsed.size > 0 ? wcsUsed : ['G54']),
    parsedLines,
    motions,
    warnings,
    unsupportedInstructions,
    finalState: state,
  };
}
