import { createHash } from 'node:crypto';
import { types } from 'node:util';

const HASH_FORMAT = 'agoragentic.control-json-binary64.v1';
const OBSERVATION_SCHEMA = 'agoragentic.control-observation.v1';
const MAX_BYTES = 65_536;
const REF = /^sha256:[a-f0-9]{64}(?![\s\S])/;
const LABEL = /^[a-z0-9][a-z0-9._:-]{0,63}(?![\s\S])/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REQUIRED_REFS = [
  'request_id', 'principal', 'agent', 'session', 'tool', 'resource', 'authority',
  'policy', 'idempotency_key_hash', 'trace',
];
const OPTIONAL_REFS = ['delegation', 'model', 'economic_context'];
const LABELS = ['framework', 'adapter_version', 'operation', 'consequence', 'policy_version'];
const LISTS = ['data_classes', 'external_side_effect_classes'];
const CONTEXT_KEYS = [...REQUIRED_REFS, ...OPTIONAL_REFS, ...LABELS, ...LISTS, 'proposed_at', 'expires_at'];
const OUTCOMES = new Set(['allow', 'ask', 'modify', 'deny']);

function invalid() {
  throw new TypeError('Invalid control observation data');
}

function dataFields(value, array = false) {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value) !== array) invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== (array ? Array.prototype : Object.prototype)) invalid();
  const fields = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(fields);
  if (keys.length > 4097) invalid();
  for (const key of keys) {
    const entry = fields[key];
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || !entry.enumerable || !Object.hasOwn(entry, 'value')) invalid();
  }
  return fields;
}

function stringValue(value, state) {
  if (/[\ud800-\udfff]/u.test(value)) invalid();
  state.bytes += Buffer.byteLength(value);
  if (state.bytes > MAX_BYTES) invalid();
  return value;
}

function encode(value, state, depth) {
  if (depth > 16 || ++state.nodes > 4096) invalid();
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return stringValue(value, state);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value))) invalid();
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleBE(value);
    return ['number', bytes.toString('hex')];
  }

  const array = Array.isArray(value);
  const fields = dataFields(value, array);
  if (array) {
    const length = fields.length.value;
    if (length > 4096 || Object.keys(fields).length !== length + 1) invalid();
    const items = [];
    for (let index = 0; index < length; index += 1) {
      if (!Object.hasOwn(fields, index)) invalid();
      items.push(encode(fields[index].value, state, depth + 1));
    }
    return ['array', items];
  }
  const keys = Object.keys(fields);
  const ordered = keys.map(key => [stringValue(key, state), Buffer.from(key)]);
  ordered.sort((left, right) => Buffer.compare(left[1], right[1]));
  return ['object', ordered.map(([key]) => [key, encode(fields[key].value, state, depth + 1)])];
}

/** Hash decoded JSON values with the versioned cross-language control encoding. */
export function controlValueHash(value) {
  const encoded = JSON.stringify([HASH_FORMAT, encode(value, { bytes: 0, nodes: 0 }, 0)]);
  if (Buffer.byteLength(encoded) > MAX_BYTES) invalid();
  return 'sha256:' + createHash('sha256').update(encoded).digest('hex');
}

function ref(value) {
  if (typeof value !== 'string' || !REF.test(value)) invalid();
  return value;
}

function label(value) {
  if (typeof value !== 'string' || !LABEL.test(value)) invalid();
  return value;
}

function labels(value) {
  const fields = dataFields(value, true);
  const length = fields.length.value;
  if (length > 16 || Object.keys(fields).length !== length + 1) invalid();
  const result = [];
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(fields, index)) invalid();
    result.push(label(fields[index].value));
  }
  if (new Set(result).size !== result.length) invalid();
  return result.sort();
}

function timestamp(value) {
  if (typeof value !== 'string' || !TIMESTAMP.test(value) || value.startsWith('0000') ||
      new Date(value).toISOString() !== value) invalid();
  return value;
}

function requestContext(context) {
  const fields = dataFields(context);
  if (Object.keys(fields).some(key => !CONTEXT_KEYS.includes(key))) invalid();
  const request = { schema: 'agoragentic.control-request.v1', hash_format: HASH_FORMAT, mode: 'observe' };
  for (const key of REQUIRED_REFS) request[key] = ref(fields[key]?.value);
  for (const key of OPTIONAL_REFS) {
    const field = fields[key];
    request[key] = !field || field.value === null ? null : ref(field.value);
  }
  for (const key of LABELS) request[key] = label(fields[key]?.value);
  for (const key of LISTS) request[key] = labels(fields[key]?.value);
  request.proposed_at = timestamp(fields.proposed_at?.value);
  request.expires_at = timestamp(fields.expires_at?.value);
  if (request.expires_at <= request.proposed_at) invalid();
  return request;
}

function bindAction(request, argumentsHash) {
  request.arguments_hash = ref(argumentsHash);
  request.action_hash = controlValueHash({
    tool: request.tool,
    operation: request.operation,
    resource: request.resource,
    arguments_hash: request.arguments_hash,
  });
  return request;
}

function buildDecision(request, requestHash, assessment) {
  const fields = dataFields(assessment);
  const outcome = fields.outcome?.value;
  if (!OUTCOMES.has(outcome) || fields.request_hash?.value !== requestHash) invalid();
  const allowed = outcome === 'modify' ? ['outcome', 'request_hash', 'transformed_arguments'] : ['outcome', 'request_hash'];
  if (Object.keys(fields).length !== allowed.length || allowed.some(key => !Object.hasOwn(fields, key))) invalid();
  const transformed = outcome === 'modify' ? controlValueHash(fields.transformed_arguments.value) : null;
  return shadowDecision(request, requestHash, outcome, transformed);
}

function shadowDecision(request, requestHash, outcome, transformed) {
  if (!OUTCOMES.has(outcome)) invalid();
  const decision = {
    schema: 'agoragentic.control-decision.v1',
    hash_format: HASH_FORMAT,
    mode: 'observe',
    request_hash: requestHash,
    outcome,
    policy: request.policy,
    policy_version: request.policy_version,
    authority: request.authority,
    delegation: request.delegation,
    expires_at: request.expires_at,
    transformation_hash: outcome === 'modify' ? ref(transformed) : null,
    approval_proposal_ref: null,
    authoritative: false,
    execution_observed: false,
  };
  return { ...decision, decision_hash: controlValueHash(decision) };
}

function emptyObservation() {
  return {
    schema: OBSERVATION_SCHEMA,
    hash_format: HASH_FORMAT,
    mode: 'observe',
    authoritative: false,
    execution_observed: false,
    status: 'unavailable',
    reason: 'invalid_proposal',
    request: null,
    request_hash: null,
    decision: null,
  };
}

/**
 * Observe a host-owned proposal. The host alone chooses when to dispatch the original tool.
 * The assessor receives a detached request containing references and hashes.
 */
export async function observeToolProposal({ mode = 'off', context, arguments: args, assess } = {}) {
  if (mode === 'off') return null;
  if (mode !== 'observe') throw new RangeError('Unsupported tool observation mode');
  const result = emptyObservation();
  try {
    const request = bindAction(requestContext(context), controlValueHash(args));
    result.request_hash = controlValueHash(request);
    result.request = request;
  } catch {
    return result;
  }
  result.reason = 'assessment_unavailable';
  try {
    const assessment = await assess(structuredClone(result.request), result.request_hash);
    result.decision = buildDecision(result.request, result.request_hash, assessment);
    result.status = 'observed';
    result.reason = null;
  } catch {
    // A missing or invalid shadow assessment remains unavailable.
  }
  return result;
}

// Rebuild only from valid context fields and the retained argument digests.
// Equality checks internal consistency. The host must supply its own records.
function checkedObservation(value) {
  const digest = controlValueHash(value); // Reject accessors and proxies before reading fields.
  const expected = emptyObservation();
  if (value.request !== null) {
    const { request, decision } = value;
    const context = Object.fromEntries(CONTEXT_KEYS.map(key => [key, request[key]]));
    expected.request = bindAction(requestContext(context), request.arguments_hash);
    expected.request_hash = controlValueHash(expected.request);
    expected.reason = 'assessment_unavailable';
    if (decision !== null) {
      expected.decision = shadowDecision(expected.request, expected.request_hash, decision.outcome, decision.transformation_hash);
      expected.status = 'observed';
      expected.reason = null;
    }
  }
  if (digest !== controlValueHash(expected)) invalid();
  return expected;
}

const REVIEW_STEPS = [
  ['unavailable', 'restore_assessment'],
  ['deny', 'inspect_denials'],
  ['ask', 'check_approval_scope'],
  ['modify', 'review_transformations'],
  ['allow', 'verify_allowed_scope'],
];

/**
 * Summarize a local sample. Each supplied record counts once.
 * Only host-selected consequence names may appear in the review.
 */
export function summarizeToolObservations(records, visibleConsequences = []) {
  const fields = dataFields(records, true);
  const length = fields.length.value;
  if (length > 256 || Object.keys(fields).length !== length + 1) invalid();
  const names = labels(visibleConsequences);
  const groups = new Map();
  let invalidProposals = 0;
  for (let i = 0; i < length; i += 1) {
    if (!Object.hasOwn(fields, i)) invalid();
    let observation;
    try {
      observation = checkedObservation(fields[i].value);
    } catch {
      invalid();
    }
    const { request, decision } = observation;
    if (!request) {
      invalidProposals += 1;
      continue;
    }
    const key = names.includes(request.consequence) ? request.consequence : null;
    if (!groups.has(key)) groups.set(key, { allow: 0, ask: 0, modify: 0, deny: 0, unavailable: 0 });
    groups.get(key)[decision?.outcome ?? 'unavailable'] += 1;
  }

  const consequences = [];
  for (const consequence of [...names, null]) {
    const shadow = groups.get(consequence);
    if (!shadow) continue;
    const review = REVIEW_STEPS.filter(([outcome]) => shadow[outcome] > 0).map(([, step]) => step);
    consequences.push({ consequence, shadow, review });
  }
  return {
    schema: 'agoragentic.tool-observation-report.v1',
    mode: 'observe',
    authoritative: false,
    execution_observed: false,
    policy_applied: false,
    records: length,
    invalid_proposals: invalidProposals,
    consequences,
  };
}

/**
 * Project a decoded MCP tools/call request into shadow evidence. The caller
 * supplies the trusted server reference and owns the transport and dispatch.
 */
export async function observeMcpToolCall({ mode = 'off', request, server, context, assess } = {}) {
  if (mode === 'off') return null;
  if (mode !== 'observe') throw new RangeError('Unsupported tool observation mode');

  let proposal;
  let args;
  try {
    const message = dataFields(request);
    if (message.method?.value !== 'tools/call') invalid();
    const params = dataFields(message.params?.value);
    const name = params.name?.value;
    if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}(?![\s\S])/.test(name)) invalid();
    args = params.arguments ? params.arguments.value : {};
    dataFields(args);

    const fields = dataFields(context);
    for (const key of ['tool', 'operation', 'framework', 'adapter_version']) {
      if (Object.hasOwn(fields, key)) invalid();
    }
    proposal = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
    Object.assign(proposal, {
      tool: controlValueHash(['agoragentic.mcp-tool.v1', ref(server), name]),
      operation: 'tools.call',
      framework: 'mcp',
      adapter_version: '1',
    });
  } catch {
    return observeToolProposal({ mode });
  }

  return observeToolProposal({ mode, context: proposal, arguments: args, assess });
}

/**
 * Observe the validated input of a direct OpenAI Agents JS function callback.
 * The host registers the name, canonical tool reference and operation together.
 * Never parse the wire arguments or forward the SDK's runtime context.
 */
export async function observeOpenAIFunctionCall(options = {}) {
  const { mode = 'off' } = options;
  if (mode === 'off') return null;
  if (mode !== 'observe') throw new RangeError('Unsupported tool observation mode');

  try {
    const { binding, toolCall, input, context, assess } = options;
    const { registered, call } = registeredToolCall(binding, toolCall);
    if (call.type?.value !== 'function_call' ||
        call.namespace?.value !== undefined || typeof call.arguments?.value !== 'string' ||
        typeof call.callId?.value !== 'string' || !call.callId.value ||
        (call.status?.value !== undefined && call.status.value !== 'completed')) invalid();
    if (call.caller?.value !== undefined && dataFields(call.caller.value).type?.value !== 'direct') invalid();
    return observeBoundInput(mode, registered, 'openai-agents-js', input, context, assess);
  } catch {
    return observeToolProposal({ mode });
  }
}

/**
 * Observe a structured LangChain JS tool callback after schema validation.
 * The call identifies the registration. Only the validated input is hashed.
 */
export async function observeLangChainToolCall(options = {}) {
  const { mode = 'off' } = options;
  if (mode === 'off') return null;
  if (mode !== 'observe') throw new RangeError('Unsupported tool observation mode');

  try {
    const { binding, toolCall, input, context, assess } = options;
    const { registered, call } = registeredToolCall(binding, toolCall);
    if (call.type?.value !== 'tool_call' ||
        typeof call.id?.value !== 'string' || !call.id.value.trim()) invalid();
    dataFields(call.args?.value);
    return observeBoundInput(mode, registered, 'langchain-js', input, context, assess);
  } catch {
    return observeToolProposal({ mode });
  }
}

/**
 * Observe the validated input of a direct Anthropic JS client tool.
 * The block identifies the registration. The host owns the tool runner.
 */
export async function observeAnthropicToolUse(options = {}) {
  const { mode = 'off' } = options;
  if (mode === 'off') return null;
  if (mode !== 'observe') throw new RangeError('Unsupported tool observation mode');

  try {
    const { binding, toolUse, input, context, assess } = options;
    const { registered, call } = registeredToolCall(binding, toolUse);
    if (call.type?.value !== 'tool_use' ||
        typeof call.id?.value !== 'string' || !call.id.value.trim() ||
        (call.toolset_name?.value !== undefined && call.toolset_name.value !== null)) invalid();
    if (call.caller?.value !== undefined) {
      const caller = dataFields(call.caller.value);
      if (caller.type?.value !== 'direct' || Object.keys(caller).length !== 1) invalid();
    }
    dataFields(call.input?.value);
    return observeBoundInput(mode, registered, 'anthropic-js', input, context, assess);
  } catch {
    return observeToolProposal({ mode });
  }
}

function registeredToolCall(binding, toolCall) {
  const registered = dataFields(binding);
  const name = registered.name?.value;
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}(?![\s\S])/.test(name)) invalid();
  const call = dataFields(toolCall);
  if (call.name?.value !== name) invalid();
  return { registered, call };
}

function observeBoundInput(mode, registered, framework, input, context, assess) {
  dataFields(input);

  const fields = dataFields(context);
  for (const key of ['tool', 'operation', 'framework', 'adapter_version']) {
    if (Object.hasOwn(fields, key)) invalid();
  }
  const proposal = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
  return observeToolProposal({
    mode,
    context: {
      ...proposal,
      tool: ref(registered.tool?.value),
      operation: label(registered.operation?.value),
      framework,
      adapter_version: '1',
    },
    arguments: input,
    // Snapshot the action now, then let the callback continue before assessment.
    assess: (request, hash) => Promise.resolve().then(() => assess(request, hash)),
  });
}
