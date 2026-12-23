import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { adapterCatalog } from 'agoragentic-harness-core/adapters';
import * as observer from 'agoragentic-harness-core/adapters/tool-observe';

const { controlValueHash, observeOpenAIFunctionCall: observe } = observer;
const { context: fixture } = JSON.parse(readFileSync(
  new URL('../examples/frameworks/tool-observe/fixtures.json', import.meta.url), 'utf8',
));
const { tool, operation, framework, adapter_version, ...context } = fixture;
const binding = { name: 'read_note', tool, operation };
const toolCall = {
  type: 'function_call', callId: 'fixture-call-id', name: binding.name, status: 'completed',
  arguments: '{"note":"wire-value"}', providerData: { principal: 'private-provider-value' },
};
const options = { mode: 'observe', context, binding, toolCall, input: { note: 'validated-value' } };

test('the OpenAI function observer is opt-in and has no enforcement authority', async () => {
  const entry = adapterCatalog().find(item => item.id === 'openai_function_observe');
  assert.equal(entry?.status, 'observer');
  assert.equal(entry.authority, 'local_no_spend_observation_only');
  assert.equal(entry.entrypoint, 'agoragentic-harness-core/adapters/tool-observe#observeOpenAIFunctionCall');
  let reads = 0;
  const off = { get input() { reads++; }, get toolCall() { reads++; }, get assess() { reads++; } };
  assert.equal(await observe(off), null);
  await assert.rejects(observe({ mode: 'enforce', get input() { reads++; } }), RangeError);
  assert.equal(reads, 0);
});

test('the host binds the action and the SDK supplies validated input, never authority', async () => {
  const input = { ...options.input, authority: 'untrusted-argument' };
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
  input.note = 'host changed after handoff';
  const result = await evidence;
  assert.equal(result.status, 'observed');
  assert.equal(result.decision.outcome, 'deny');
  assert.equal(result.request.framework, 'openai-agents-js');
  assert.equal(result.request.adapter_version, '1');
  assert.equal(result.request.authority, context.authority);
  assert.equal(result.request.tool, tool);
  assert.equal(result.request.operation, operation);
  assert.equal(result.request.arguments_hash, expected);
  assert.equal(result.authoritative, false);
  assert.equal(result.execution_observed, false);
  assert.doesNotMatch(JSON.stringify([seen, result]), /validated-value|wire-value|untrusted-argument|fixture-call-id|private-provider-value|read_note/);
  const other = await observe({ ...options, binding: { ...binding, tool: controlValueHash('other') } });
  assert.notEqual(other.request.action_hash, (await observe(options)).request.action_hash);
});

test('ambiguous, malformed and mismatched calls cannot reach the assessor', async () => {
  let reads = 0;
  let assessments = 0;
  const assess = () => { assessments++; };
  const accessor = { ...toolCall, get arguments() { reads++; } };
  const proxy = new Proxy(toolCall, { ownKeys() { reads++; return []; } });
  for (const change of [
    { toolCall: accessor }, { toolCall: proxy }, { toolCall: null },
    ...[
      { type: 'function_call_result' }, { name: 'other' }, { namespace: 'other' },
      { callId: '' }, { arguments: {} }, { status: 'incomplete' },
      { caller: { type: 'program', callerId: 'other' } },
    ].map(fields => ({ toolCall: { ...toolCall, ...fields } })),
    { binding: { ...binding, tool: 'invalid' } },
    { binding: { ...binding, name: 'bad\n' }, toolCall: { ...toolCall, name: 'bad\n' } },
    { context: { ...context, tool } }, { context: { ...context, framework } },
    { context: { ...context, adapter_version } }, { context: { ...context, operation } },
    { input: [] }, { input: null }, { input: { note: 'x'.repeat(65537) } },
    { input: { get secret() { reads++; } } },
  ]) {
    const result = await observe({ ...options, ...change, assess });
    assert.equal(result.reason, 'invalid_proposal');
    assert.equal(result.request, null);
    assert.equal(result.decision, null);
  }
  assert.equal(reads, 0);
  assert.equal(assessments, 0);
});

test('missing or failing assessments preserve only the detached local proposal', async () => {
  for (const assess of [undefined, async request => {
    request.principal = 'changed';
    throw new Error('private error');
  }, () => ({ outcome: 'allow', request_hash: controlValueHash('wrong') })]) {
    const result = await observe({ ...options, assess });
    assert.equal(result.reason, 'assessment_unavailable');
    assert.equal(result.request.principal, context.principal);
    assert.equal(result.decision, null);
    assert.doesNotMatch(JSON.stringify(result), /private error|changed/);
  }
});
