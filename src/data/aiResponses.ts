import type { CopilotMessage, ReasoningStep } from '../types';

let msgCounter = 200;
export function nextId(): string {
  return `msg-${++msgCounter}`;
}

export function now(): string {
  return new Date().toISOString();
}

// Initial reasoning chain (empty for clean workspace)
export const defaultShaftReasoningChain: ReasoningStep[] = [];

// Initial conversation in new threads (empty for clean workspace)
export const initialMessages: CopilotMessage[] = [];
