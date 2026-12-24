# Observe generic tool proposals

The JavaScript adapter and Python source example emit hash-bound shadow evidence for a host-owned tool proposal. Observe is opt-in. The default off mode returns no evidence and never calls the assessor.

The host runs its tool independently of observation. Attach the observer to a local evidence path and keep its promise or result outside the dispatch decision. A shadow allow, ask, modify, or deny has no execution or approval authority. Enforce is unavailable in this source preview. A missing or invalid assessment produces an unavailable result without saving error details.

Use `agoragentic-harness-core/adapters/tool-observe` from a checkout containing this change. The Python counterpart is `tool_observe.py` alongside this file. Both accept the same field names. See the [observation schema](../../../schema/control-observation.v1.json) and [shared examples](fixtures.json).

Provide `mode="observe"`, the host-owned context, and the original decoded JSON arguments. The adapter sends a detached request and its hash to the host-supplied assessor. It shares the argument hash and omits the argument values. Return an `outcome` and the exact `request_hash` from that assessment. Only a modify assessment accepts `transformed_arguments`. The evidence retains their hash and leaves the original tool arguments untouched. No approvals are created.

Context references use `sha256:` identifiers. Supply principal, agent, session, authority, policy, delegation, model, resource, and similar references from the host and its local registry. Keep identity and policy inputs separate from model output. Never put secrets in labels or treat an unkeyed hash as anonymization. Keep evidence local by default and omit secret-bearing actions from observation.

The action hash binds the tool, operation, resource, and original arguments hash. The request hash additionally binds the framework, adapter, and other current context. Equivalent actions can therefore match across frameworks while request hashes retain the framework identity. The decision hash binds the exact request and its shadow outcome.

The hash format `agoragentic.control-json-binary64.v1` uses tagged JSON. The request, decision, and observation identify the format explicitly. Object entries are sorted by the UTF-8 bytes of each key. The format preserves valid Unicode strings and encodes finite numbers as their big-endian binary64 bytes. It rejects negative zero, unsafe integers, unpaired surrogates, sparse arrays, non-data properties, and out-of-bounds values. It is intended for decoded data. Reject duplicate keys in any untrusted JSON transport before handing decoded values to the adapter. This encoding is distinct from RFC 8785 and leaves existing receipt formats unchanged.

For a local preview, load the example context and attach observation after the host's own decision to run the tool.

```js
import { readFile } from 'node:fs/promises';
import { observeToolProposal } from 'agoragentic-harness-core/adapters/tool-observe';

const { context } = JSON.parse(await readFile('examples/frameworks/tool-observe/fixtures.json', 'utf8'));
const args = { directory: 'example' };
const evidence = observeToolProposal({
  mode: 'observe', context, arguments: args,
  assess: (request, request_hash) => ({ outcome: 'ask', request_hash }),
});
// The independent host call still receives args. Await evidence only in the evidence path.
console.log(await evidence);
```

Run the shared fixture check from the repository root with `npm run test:observe-parity`. The fixtures cover generic tool proposals in JavaScript and Python. Framework-specific compatibility, production policy, and host execution have separate evidence requirements.

## Review a sample by consequence

In a checkout containing this change, run the following from the repository
root with `node --input-type=module` on standard input. It uses synthetic data
and makes no network requests.

```js
import { readFile } from 'node:fs/promises';
import { observeToolProposal, summarizeToolObservations } from 'agoragentic-harness-core/adapters/tool-observe';

const { context } = JSON.parse(await readFile('examples/frameworks/tool-observe/fixtures.json', 'utf8'));
const records = await Promise.all(['ask', 'deny'].map(outcome => observeToolProposal({
  mode: 'observe', context, arguments: { directory: 'example' },
  assess: (_request, request_hash) => ({ outcome, request_hash }),
})));
const report = summarizeToolObservations(records, ['local-read']);
console.log(JSON.stringify(report, null, 2));
```

The `local-read` row has one shadow ask and one shadow deny for the same
proposal. Review why the assessor denied it and which approvals would be
necessary. Each record counts once, including repeats. A count cannot establish
the number of distinct requests, tool executions or external effects.

Use up to 256 complete observations from a trusted local evidence path. Omit
the nulls returned by off mode. Pass at most 16 distinct, non-sensitive host
labels in the second argument. Only those names can appear in the
[report](../../../schema/tool-observation-report.v1.json). Other consequences
share one row with a null name. By default all names are hidden. Keep even
aggregate counts private. Choose samples locally and keep report generation
outside tool dispatch. The function neither writes the inputs nor saves a report.

| Review step | Question for the policy owner |
| --- | --- |
| `restore_assessment` | Why was the assessor unavailable for a valid proposal? |
| `inspect_denials` | Which proposed operations fell outside the intended scope? |
| `check_approval_scope` | Who must review the exact action before it could be allowed? |
| `review_transformations` | Do proposed changes retain the intended target and limits? |
| `verify_allowed_scope` | Does each shadow allow fit the intended authority? |

Investigate `invalid_proposals` separately. Those records lack a usable
request and stay out of the per-class counts. A malformed observation or an
inconsistent binding rejects the entire batch. The checks establish internal
consistency only. They cannot authenticate the producer, recover original
arguments, evaluate current policy or establish freshness. The review steps
do not apply policy, enforce a decision or create an approval.

## MCP tools/call projection

The JavaScript subpath also exports `observeMcpToolCall` for a host that already owns an MCP SDK client or server handler:

```js
import { observeMcpToolCall } from 'agoragentic-harness-core/adapters/tool-observe';

const evidence = observeMcpToolCall({
  mode: 'observe',
  request: decodedToolsCallRequest,
  server: trustedServerReference,
  context: hostContext,
  assess: (request, requestHash) => ({ outcome: 'ask', request_hash: requestHash }),
});
// The host dispatches through its SDK independently. Consume evidence on a separate path.
```

The request must be a decoded MCP `tools/call` message. `hostContext` supplies the generic context fields, except `tool`, `operation`, `framework`, and `adapter_version`, which the adapter derives and rejects when supplied by the caller. The adapter binds the trusted server reference, tool name, and decoded arguments hash into the generic shadow request. Keep the returned observation promise on the evidence path rather than awaiting it in the host dispatch path; the host must call its own SDK client or server handler independently. This projection creates no client, server, transport, authentication, approval, enforcement, or execution path. The resulting evidence is local, non-authoritative, and does not prove that the host dispatched the call or that an external effect occurred.

The official MCP SDK round-trip fixture is isolated under `test/fixtures/mcp-sdk` and is not a main-package dependency. Validate it with Node 20, 22, and 24 using `npm ci --prefix test/fixtures/mcp-sdk --ignore-scripts --engine-strict --strict-peer-deps` followed by `npm test --prefix test/fixtures/mcp-sdk`; Node 18 retains the dependency-free projection coverage.

## OpenAI Agents SDK for JavaScript

Use `observeOpenAIFunctionCall` inside a local function tool's `execute` callback.
The host supplies a binding for the registered function and its canonical action.
Pass the SDK's validated input, which can include defaults. Do not spread model
arguments into the binding or the context. The observer ignores the raw argument
string and the SDK's run context.

```js
import { observeOpenAIFunctionCall } from 'agoragentic-harness-core/adapters/tool-observe';

// Define this binding in the trusted tool registry.
const binding = { name: 'read_note', tool: localNoteToolRef, operation: 'read' };

function execute(input, _runContext, details) {
  const evidence = observeOpenAIFunctionCall({
    mode: 'observe', binding, context: hostContext, input,
    toolCall: details?.toolCall, assess: localAssessor,
  });
  void evidence.then(recordLocalObservation).catch(reportObservationFailure);
  return readNote(input);
}
```

Supply the same host context as for MCP, omitting `tool`, `operation`, `framework`
and `adapter_version`. The tool reference and operation come from the binding.
Use a common reference only when the actions really are equivalent. The SDK
function name must match the registration. This preview accepts direct,
unnamespaced local function calls with decoded JSON object input. Missing,
unsupported or malformed calls produce an unavailable observation. An unavailable
assessor cannot grant authority. The host handles its own approvals, deadlines,
cancellation, results and local evidence retention.

The isolated fixture uses `@openai/agents-core` 0.25.0 and Zod 4.6.7 on Node 22
or newer. It invokes a local function without a model, credentials or provider.
It compares the action hash with an equivalent decoded MCP request and keeps
the request hashes distinct. Run it from the source checkout.

```sh
npm ci --prefix test/fixtures/agents-sdk --ignore-scripts --engine-strict --strict-peer-deps
npm test --prefix test/fixtures/agents-sdk
```

Harness itself keeps Node 18 support and has no runtime dependency on the SDK.
This fixture covers the callback boundary only. Hosted execution, enforcement
and other SDK versions have separate qualification requirements.

## LangChain JS structured tools

Attach `observeLangChainToolCall` inside a local [LangChain tool callback](https://docs.langchain.com/oss/javascript/langchain/tools).
Keep the name, canonical tool reference and operation in the host registry.
The observation uses the validated callback input, including schema defaults
and transformations. Supply only the tool call from the callback configuration.
Keep credentials, metadata and the rest of the configuration outside the observer.

```js
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { observeLangChainToolCall } from 'agoragentic-harness-core/adapters/tool-observe';

const binding = { name: 'read_note', tool: localNoteToolRef, operation: 'read' };
const noteTool = tool((input, config) => {
  const evidence = observeLangChainToolCall({
    mode: 'observe', binding, context: hostContext, input,
    toolCall: config?.toolCall, assess: localAssessor,
  });
  void evidence.then(recordLocalObservation).catch(reportObservationFailure);
  return readNote(input);
}, {
  name: binding.name,
  description: 'Read a local note',
  schema: z.object({ note: z.string().trim() }),
});

await noteTool.invoke({
  type: 'tool_call', name: binding.name, id: 'example', args: { note: 'sample' },
});
```

Use the same host context and binding rules as the OpenAI example. This
preview requires an object input and a structured `tool_call` with a matching
registered name, a nonempty string ID and an arguments object. Calling a tool
with just the arguments omits the call envelope and yields an unavailable
observation. The host still owns execution and any authorization checks.

The two local callbacks in `test/fixtures/agents-sdk` use `@langchain/core`
1.5.7 and `@openai/agents-core` 0.25.0 with Zod 4.6.7. The commands above
run both on Node 22 or newer. The fixture compares action hashes after input
validation, keeps framework-specific request hashes distinct and lets both
hosts return while assessment is pending. It covers local callbacks only.
LangGraph execution, remote tracing, hosted models and enforcement remain
outside this test.

## CrewAI Python pre-tool hooks

Use `capture_crewai_tool_call` from `tool_observe.py` in a local
[CrewAI before-tool hook](https://docs.crewai.com/v1.15.52/en/learn/tool-hooks).
The hook snapshots the proposed arguments at that point in the hook chain.
Later hooks may edit them or block the tool. Validation, defaults and final
dispatch belong to the host. Compare action hashes only for equivalent inputs
at the same stage.

```python
from collections import deque
from tool_observe import capture_crewai_tool_call

# Keep the exact registered CrewStructuredTool and its binding in the host.
binding = {"name": "read_note", "tool": local_note_tool_ref, "operation": "read"}
pending = deque(maxlen=16)

def before_read(call):
    if call.tool is note_tool:
        pending.append(capture_crewai_tool_call(
            mode="observe", binding=binding, registered_tool=note_tool,
            context=fresh_host_context(), call=call,
        ))
    return None
```

Install the hook in the host's scope only when observing. Produce a fresh
trusted context for each proposal, omitting `framework`, `adapter_version`,
`tool` and `operation`. The binding name must match the registered tool and
the hook name exactly, using 1–64 ASCII letters, digits, underscores or hyphens.
Keep model arguments out of this context. Use plain decoded JSON objects as
inputs. Missing or mismatched bindings produce unavailable evidence.

On a separate local evidence path, call `pending.popleft()(local_assessor)`
for each retained proposal. This sample discards the oldest entry when full.
The deferred function retains hashes and approved context fields. It omits
raw inputs, the tool, the crew and the callback. Off mode returns `None`.
An invalid or unavailable assessment has no decision. The host manages time
limits, sampling and retention. Never return the shadow assessment as the
hook verdict or use it as proof of execution.

Run `npm run test:observe-parity` to exercise the Python boundary without
CrewAI. For the optional SDK test, use a clean Python 3.12 environment with
`crewai==1.15.54` and `crewai-core==1.15.54`. From the source checkout, run
`python -I -B test/fixtures/crewai/observe.py`. The test explicitly runs
the SDK hook dispatcher followed by local structured tool invocation when
permitted. It compares normal, edited and blocked proposals with observation
off and on. It uses no model, provider or live crew. Other versions, agent
execution and enforcement require separate checks.

## Anthropic JS client tools

Use `observeAnthropicToolUse` in the `run` callback of a local
[Anthropic tool runner](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-runner)
tool. Supply the validated callback input and the SDK's tool-use block separately.
Keep the binding and host context in the trusted registry, as in the OpenAI example.

```js
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { observeAnthropicToolUse } from 'agoragentic-harness-core/adapters/tool-observe';

const binding = { name: 'read_note', tool: localNoteToolRef, operation: 'read' };
const noteTool = betaZodTool({
  name: binding.name,
  description: 'Read a local note',
  inputSchema: z.object({ note: z.string().trim() }),
  run(input, details) {
    const evidence = observeAnthropicToolUse({
      mode: 'observe', binding, context: hostContext, input,
      toolUse: details?.toolUse, assess: localAssessor,
    });
    void evidence.then(recordLocalObservation).catch(reportObservationFailure);
    return readNote(input);
  },
});
```

The host owns registration, validation, execution and authorization. The observer
accepts a direct `tool_use` block with a matching name, nonblank ID and object
input. The caller may be absent or `{ type: 'direct' }`. The toolset name must be
absent or null. Server tools, toolset members and programmatic callers produce
an unavailable observation. Pass only a validated JSON object as `input`.
The observer hashes that object and leaves the raw block out of the evidence.

The same Node 22+ fixture commands above run the `@anthropic-ai/sdk` 1.25.0 beta
tool runner with in-memory responses. The test checks a valid callback, a rejected
input, and agreement with an equivalent MCP action while the host controls
dispatch. The test makes no provider requests. This observer is independent of
the Claude Code pre-tool hook.
