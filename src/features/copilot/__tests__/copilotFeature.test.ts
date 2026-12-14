import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapStateMessagesToTranscript } from '../hooks/useCopilot.tsx';
import {
  readStoredProjectConversationId,
  resolveProjectMvpConversationId,
  writeStoredProjectConversationId,
} from '../services/copilotApi.ts';

describe('Copilot Feature — Shared Transcript Hydration & Project Conversation Binding', () => {
  it('hydrates persisted messages, tool execution badges, and latest engineeringResult', () => {
    const raw = [
      {
        role: 'user',
        content: 'Size a 500 Nm shaft with AISI 4140',
      },
      {
        role: 'assistant',
        content: 'Calculated minimum diameter.',
        tool_execution_logs: JSON.stringify([{ tool: 'size_solid_shaft', ok: true }]),
        engineeringResult: JSON.stringify({
          status: 'UNVERIFIED',
          theoreticalMinDiameterMm: 43.21,
        }),
      },
    ];

    const hydrated = mapStateMessagesToTranscript(raw);
    assert.strictEqual(hydrated.messages.length, 2);
    assert.strictEqual(hydrated.messages[1].tools?.[0].tool, 'size_solid_shaft');
    assert.strictEqual(hydrated.messages[1].tools?.[0].ok, true);
    assert.strictEqual(hydrated.lastCalcResult?.status, 'UNVERIFIED');
    assert.strictEqual(hydrated.lastCalcResult?.theoreticalMinDiameterMm, 43.21);
  });

  it('ignores malformed tool_execution_logs or engineeringResult JSON safely', () => {
    const hydrated = mapStateMessagesToTranscript([
      {
        role: 'assistant',
        content: 'Response',
        tool_execution_logs: '{bad-json',
        engineeringResult: '{bad-json',
      },
    ]);
    assert.strictEqual(hydrated.messages.length, 1);
    assert.strictEqual(hydrated.messages[0].tools, undefined);
    assert.strictEqual(hydrated.lastCalcResult, null);
  });

  it('resolves project MVP conversation ID from server conversations when storage is unavailable', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify([
            { id: 'thread-other', title: 'Other' },
            { id: 'conv-proj-42-abc123', title: 'MVP Shaft' },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

      assert.strictEqual(readStoredProjectConversationId('proj-42'), '');
      writeStoredProjectConversationId('proj-42', 'conv-proj-42-abc123');
      const resolved = await resolveProjectMvpConversationId('proj-42');
      assert.strictEqual(resolved, 'conv-proj-42-abc123');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
