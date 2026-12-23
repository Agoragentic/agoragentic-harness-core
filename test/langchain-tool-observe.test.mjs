import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { adapterCatalog } from 'agoragentic-harness-core/adapters';
import * as observer from 'agoragentic-harness-core/adapters/tool-observe';

const { controlValueHash, observeLangChainToolCall: observe } = observer;
const { context: fixture } = JSON.parse(readFileSync(
  new URL('../examples/frameworks/tool-observe/fixtures.json', import.meta.url), 'utf8',
));
const { tool, operation, framework, adapter_version, ...context } = fixture;
const binding = { name: 'read_note', tool, operation };
const toolCall = {
  type: 'tool_call', id: 'private-call-id', name: binding.name,
  args: { note: 'private-wire-value' },
};
const options = { mode: 'observe', context, binding, toolCall, input: { note: 'private-validated' } };

test('LangChain observation requires opt-in and refuses enforcement before reading input', async () => {
  const entry = adapterCatalog().find(item => item.id === 'langchain_tool_observe');
  assert.equal(entry?.status, 'observer');
  assert.equal(entry.authority, 'local_no_spend_observation_only');
  assert.equal(entry.entrypoint, 'agoragentic-harness-core/adapters/tool-observe#observeLangChainToolCall');
  assert.equal(adapterCatalog().find(item => item.id === 'langgraph').status, 'stub');
  let reads = 0;
  const off = { get input() { reads++; }, get toolCall() { reads++; }, get assess() { reads++; } };
  assert.equal(await observe(off), null);
  await assert.rejects(observe({ mode: 'enforce', get input() { reads++; } }), RangeError);
  assert.equal(reads, 0);
});

test('LangChain uses the validated input and registered action without forwarding raw fields', async () => {
  const input = { ...options.input, principal: 'private-model-principal' };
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
  input.note = 'changed after callback';
  const result = await evidence;
  assert.equal(result.status, 'observed');
  assert.equal(result.decision.outcome, 'deny');
  assert.equal(result.request.framework, 'langchain-js');
  assert.equal(result.request.adapter_version, '1');
  assert.equal(result.request.principal, context.principal);
  assert.equal(result.request.authority, context.authority);
  assert.equal(result.request.tool, tool);
  assert.equal(result.request.operation, operation);
  assert.equal(result.request.arguments_hash, expected);
  assert.equal(result.authoritative, false);
  assert.equal(result.execution_observed, false);
  assert.doesNotMatch(JSON.stringify([seen, result]), /private-|read_note|changed after/);
  const other = await observe({ ...options, binding: { ...binding, tool: controlValueHash('other') } });
  assert.notEqual(other.request.action_hash, (await observe(options)).request.action_hash);
});

test('ambiguous LangChain calls and reserved context fields never reach the assessor', async () => {
  let reads = 0;
  let assessments = 0;
  const assess = () => { assessments++; };
  const proxy = new Proxy({}, { ownKeys() { reads++; return []; } });
  for (const change of [
    { toolCall: null }, { toolCall: proxy }, { toolCall: { ...toolCall, get name() { reads++; } } },
    ...[
      { type: 'tool_call_chunk' }, { name: 'other' }, { id: '' }, { id: 2 },
      { args: [] }, { args: null }, { args: proxy }, { args: 'private-wire' },
    ].map(fields => ({ toolCall: { ...toolCall, ...fields } })),
    { binding: { ...binding, name: 'bad\n' }, toolCall: { ...toolCall, name: 'bad\n' } },
    { binding: { ...binding, tool: 'invalid' } }, { binding: { ...binding, operation: 'bad value' } },
    { context: { ...context, tool } }, { context: { ...context, framework } },
    { context: { ...context, adapter_version } }, { context: { ...context, operation } },
    { input: [] }, { input: null }, { input: { note: 'x'.repeat(65537) } },
    { input: { get secret() { reads++; } } }, { input: proxy },
  ]) {
    const result = await observe({ ...options, ...change, assess });
    assert.equal(result.reason, 'invalid_proposal');
    assert.equal(result.request, null);
    assert.equal(result.decision, null);
  }
  assert.equal(assessments, 0);
  assert.equal(reads, 0);
});

test('an unavailable LangChain assessment neither grants authority nor changes the input', async () => {
  for (const assess of [undefined, async request => {
    request.principal = 'changed';
    throw new Error('private-error');
  }, () => ({ outcome: 'allow', request_hash: controlValueHash('wrong') })]) {
    const result = await observe({ ...options, assess });
    assert.equal(result.reason, 'assessment_unavailable');
    assert.equal(result.request.principal, context.principal);
    assert.equal(result.decision, null);
    assert.equal(result.authoritative, false);
    assert.doesNotMatch(JSON.stringify(result), /private-|changed/);
    assert.equal(options.input.note, 'private-validated');
  }
});
