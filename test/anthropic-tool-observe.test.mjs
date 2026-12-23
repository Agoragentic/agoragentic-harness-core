import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { adapterCatalog } from 'agoragentic-harness-core/adapters';
import * as observer from 'agoragentic-harness-core/adapters/tool-observe';

const { controlValueHash, observeAnthropicToolUse: observe } = observer;
const { context: fixture } = JSON.parse(readFileSync(
  new URL('../examples/frameworks/tool-observe/fixtures.json', import.meta.url), 'utf8',
));
const { tool, operation, framework, adapter_version, ...context } = fixture;
const binding = { name: 'read_note', tool, operation };
const toolUse = {
  type: 'tool_use', id: 'private-id', name: binding.name, input: { note: 'private-wire' },
};
const options = { mode: 'observe', binding, context, toolUse, input: { note: 'private-validated' } };

test('Anthropic callbacks opt into observation separately from Claude Code enforcement', async () => {
  const entry = adapterCatalog().find(item => item.id === 'anthropic_tool_observe');
  assert.equal(entry?.status, 'observer');
  assert.equal(entry.authority, 'local_no_spend_observation_only');
  assert.equal(entry.entrypoint, 'agoragentic-harness-core/adapters/tool-observe#observeAnthropicToolUse');
  assert.equal(adapterCatalog().find(item => item.id === 'claude_code').status, 'enforcement');
  let reads = 0;
  const off = { get input() { reads++; }, get toolUse() { reads++; }, get assess() { reads++; } };
  assert.equal(await observe(off), null);
  await assert.rejects(observe({ mode: 'enforce', get input() { reads++; } }), RangeError);
  assert.equal(reads, 0);
});

test('direct tool use snapshots the validated input and preserves host identity', async () => {
  const input = { ...options.input, principal: 'private-untrusted' };
  const expected = controlValueHash(input);
  let seen;
  const evidence = observe({
    ...options, input,
    assess(request, request_hash) {
      seen = request;
      return { outcome: 'deny', request_hash };
    },
  });
  assert.equal(seen, undefined);
  input.note = 'private-later';
  const result = await evidence;
  assert.equal(result.status, 'observed');
  assert.equal(result.decision.outcome, 'deny');
  assert.equal(result.request.framework, 'anthropic-js');
  assert.equal(result.request.adapter_version, '1');
  assert.equal(result.request.tool, tool);
  assert.equal(result.request.operation, operation);
  assert.equal(result.request.principal, context.principal);
  assert.equal(result.request.authority, context.authority);
  assert.equal(result.request.arguments_hash, expected);
  assert.equal(result.authoritative, false);
  assert.equal(result.execution_observed, false);
  assert.doesNotMatch(JSON.stringify([seen, result]), /private-|read_note/);
});

test('the direct caller and null toolset preserve the action while an assessor failure stays local', async () => {
  const result = await observe({
    ...options, toolUse: { ...toolUse, caller: { type: 'direct' }, toolset_name: null },
    assess(request) {
      request.principal = 'private-change';
      throw new Error('private-error');
    },
  });
  assert.equal(result.reason, 'assessment_unavailable');
  assert.equal(result.request.principal, context.principal);
  assert.equal(result.decision, null);
  assert.equal(result.authoritative, false);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  assert.equal(result.request.action_hash, (await observe(options)).request.action_hash);
  assert.equal(options.input.note, 'private-validated');
});

test('server, indirect, toolset and malformed calls yield no assessment or request', async () => {
  let reads = 0;
  let assessments = 0;
  const proxy = new Proxy({}, { ownKeys() { reads++; return []; } });
  for (const change of [
    { toolUse: null }, { toolUse: proxy }, { toolUse: { ...toolUse, get caller() { reads++; } } },
    ...[
      { type: 'server_tool_use' }, { type: 'mcp_tool_use' }, { name: 'other' }, { id: '  ' }, { id: 5 },
      { caller: { type: 'code_execution_20250825', tool_id: 'private-id' } },
      { caller: { type: 'direct', tool_id: 'unexpected' } }, { caller: null }, { caller: proxy },
      { caller: { get type() { reads++; } } }, { toolset_name: 'family' }, { toolset_name: '' },
      { input: null }, { input: [] }, { input: proxy }, { input: 'private-wire' },
    ].map(fields => ({ toolUse: { ...toolUse, ...fields } })),
    { binding: { ...binding, name: 'bad\n' }, toolUse: { ...toolUse, name: 'bad\n' } },
    { binding: { ...binding, tool: 'invalid' } }, { binding: { ...binding, operation: 'bad value' } },
    { context: { ...context, tool } }, { context: { ...context, framework } },
    { context: { ...context, operation } }, { context: { ...context, adapter_version } },
    { input: null }, { input: [] }, { input: proxy }, { input: { get note() { reads++; } } },
    { input: { note: 'x'.repeat(65537) } },
  ]) {
    const result = await observe({ ...options, ...change, assess() { assessments++; } });
    assert.equal(result.reason, 'invalid_proposal');
    assert.equal(result.request, null);
    assert.equal(result.decision, null);
  }
  assert.equal(assessments, 0);
  assert.equal(reads, 0);
});
