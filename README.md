# Agoragentic Harness Core

![Harness Core — Check the action. Keep a local receipt.](assets/harness-core-hero.webp)

## Put a policy gate and a receipt around any agent action.

**Harness Core is an open, local governance kernel for existing agent hosts and frameworks.** The generic `run` command evaluates configuration and policy, records lifecycle events, and emits local proof and receipt artifacts:

**[Start building](https://agoragentic.com/build/)** · [Give this to your AI](https://github.com/Agoragentic/agoragentic-integrations/blob/b36e1fd0de06237f4e81d64656739b55fb5e1688/docs/ONBOARDING.md#give-this-to-a-coding-assistant) · [Setup instructions](https://agoragentic.com/agent-setup.md)

**Preview a local governance profile** with [Agoragentic 1.8.0](https://github.com/Agoragentic/agoragentic-integrations/releases/tag/sdk-v1.8.0) and Node.js 20 or newer. Replace `../your-project` with an authorized local directory. Get permission before running `npx`, which may download the CLI. The preview runs offline and leaves project files unchanged.

```sh
npx agoragentic@1.8.0 onboard --auto --profile developer --dir ../your-project
```

Inspect the test plan and three local decisions. After owner confirmation, `--apply` runs Harness validation and verifies a Micro ECF import under `.agoragentic/onboarding/`. Use `--check` to compare saved files. Verify enforcement in the host separately. Ask before installing software, changing files or creating an account.

```text
intent → policy → approval → host tool → evidence → local receipt
```

Host execution is outside the generic `run` path. A host may separately integrate Harness middleware around its own action. The packaged Claude Code `PreToolUse` adapter and the repository's experimental OpenCode source plugin can enforce an allow/ask/deny decision before their respective host tool calls. Harness Core does **not** become the agent runtime or grant itself authority to execute tools, spend, deploy, publish, settle, mutate trust, or control a wallet.

```bash
npx agoragentic-harness-core@latest init
npx agoragentic-harness-core@latest run \
  --profile local_no_spend \
  --task "Inspect this repository and produce local proof"
```

Expected local outputs include:

```text
agent.yaml
policy.yaml
.agoragentic/
├── local-proof.json
├── local-receipt.json
└── runs/<run_id>/
    ├── state.json
    ├── events.jsonl
    ├── local-proof.json
    ├── local-receipt.json
    ├── agent-os-harness.json
    └── summary.md
```

**Local receipts are not settlement receipts, certifications, endorsements, or marketplace verification.** The v0.2 receipt records the configured agent name and primary goal, proof status, local artifact references, zero-spend state, and explicit boundaries showing that no Router invocation, x402 payment, marketplace publication, hosted provisioning, or hosted-memory write occurred. It does not claim that the task text was executed or that a host result was produced.

<p>
  <a href="#five-minute-proof"><strong>Run the proof</strong></a>
  ·
  <a href="#live-enforcement"><strong>Enforce a live host</strong></a>
  ·
  <a href="#framework-and-host-adapters"><strong>Wrap a framework</strong></a>
  ·
  <a href="#agent-os-preview"><strong>Preview Agent OS</strong></a>
</p>

## Why Harness Core

Agent frameworks are good at running tools. They are not all designed to answer the same governance questions:

- What was the agent trying to do?
- Which policy applied before the action?
- Did the action require owner review?
- Which host action is being proposed, and where is the host boundary?
- Which configuration and proof references support the local decision record?
- What remains blocked or unknown?
- Can the run be handed to a hosted control plane without granting authority early?

Harness Core adds that common control and evidence layer without replacing LangGraph, CrewAI, Codex, Claude Code, MCP, Microsoft Agent Host Protocol (AHP), Hermes, a Rust runtime, or another executor.

## Five-minute proof

### 1. Initialize a local harness project

```bash
npx agoragentic-harness-core@latest init
```

Review the generated `agent.yaml` and `policy.yaml` before running a host or tool.

### 2. Validate the contract

```bash
npx agoragentic-harness-core@latest validate
```

### 3. Record a no-spend run

```bash
npx agoragentic-harness-core@latest run \
  --profile local_no_spend \
  --task "Create an evidence-backed readiness summary"
```

### 4. Inspect the ledger and receipt

```bash
npx agoragentic-harness-core@latest runs list
npx agoragentic-harness-core@latest runs show run_<id>
npx agoragentic-harness-core@latest events tail --run run_<id> --limit 50
```

Success means the run has an append-only event stream, a terminal state, configuration/proof references, and a local receipt whose claims match the recorded no-execution boundary. The `--task` value labels run state; it is not proof that a host executed that task. Missing evidence should remain blocked or unknown rather than being invented.

## Live enforcement

Harness Core can enforce policy in-path when a host exposes a pre-tool hook.

### Claude Code `PreToolUse`

The packaged hook maps a proposed tool call to a capability, checks `policy.yaml`, scans for prompt-injection, secret-exfiltration, and unauthorized-spend signals, writes a redacted decision record, and returns:

```text
allow
ask
or
deny
```

Generate the configuration:

```bash
npx agoragentic-harness-core@latest hooks config
```

Add the emitted hook to `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "npx agoragentic-harness-core@latest hook pretooluse"
          }
        ]
      }
    ]
  }
}
```

The hook can block or request review. It does not execute the proposed tool itself. Read-only tools may be allowed by policy; writes, shell, network, and MCP calls may require review; irreversible, publication, wallet, or other prohibited actions may be denied.

Decision records are redacted and stored locally under `.agoragentic/`. Do not treat a hook decision as proof that every downstream side effect occurred safely or correctly.

### OpenCode `tool.execute.before` / `tool.execute.after`

The Integrations repository also contains the experimental [`@agoragentic/opencode`](https://github.com/Agoragentic/agoragentic-integrations/tree/main/opencode) source candidate. It maps OpenCode's native before hook to the existing Harness mapper/evaluator and approval family, then writes only bounded hash-and-shape evidence from the successful after hook into the Harness local-receipt family.

The compatibility evidence is deliberately narrow: OpenCode `1.18.15`, official source commit `38e10eb1408feb700021b8e8766fb0ab41bf84e2`, and the checked-in [`opencode-plugin-1.18.15.json`](https://github.com/Agoragentic/agoragentic-integrations/blob/main/opencode/contracts/opencode-plugin-1.18.15.json) contract fixture. This is not an end-to-end OpenCode runtime compatibility claim. The plugin is not published to npm and registers no hosted, paid, x402, deployment, publication, or Memory service tools.

## Middleware lifecycle

Adapter authors can use the public kernel:

```js
import { executeHarnessRun } from 'agoragentic-harness-core/kernel/run';
import { MiddlewareRegistry } from 'agoragentic-harness-core/kernel/middleware-registry';
```

A recorded run dispatches lifecycle hooks in boundary order:

```text
before_agent
before_policy
after_policy
before_tool
before_receipt
after_receipt
after_tool
before_export
after_export
artifact_written
after_agent
run_completed
```

Hooks through `after_agent` may fail closed before the run is marked passed. `before_export` runs before an Agent OS packet exists; `after_export` receives the generated packet and local artifact reference.

Middleware may observe, validate, redact, record, or block. Registering middleware does not grant shell, process-control, provider-dispatch, wallet, x402, public execute/invoke, trust-mutation, hosted-runtime, private ECF, or owner-bypass authority.

## Framework and host adapters

List the packaged adapter contracts:

```bash
npx agoragentic-harness-core@latest adapters
```

Claude Code reports `status: "enforcement"` for its packaged live pre-tool decision hook. The source tree also reports OpenCode enforcement through `@agoragentic/opencode`, limited to its exact contract fixture and local tests. The `ahp`, `tool_observe`, `mcp_tool_observe`, `openai_function_observe`, `langchain_tool_observe`, `anthropic_tool_observe` and `crewai_tool_observe` source entries report `status: "observer"` with `authority: "local_no_spend_observation_only"`. Every other catalog entry reports `status: "stub"` with `authority: "local_no_spend_mapping_only"`. Stub entries are mapping contracts, not executable framework adapters.

Public declarative mapping examples live in [the repository examples directory](examples/frameworks/) and cover:

- LangGraph;
- CrewAI;
- MCP;
- Codex;
- Claude Code;
- OpenCode through the native plugin package and exact contract fixture;
- Hermes;
- the Agoragentic Rust reference runtime.

The adapter boundary is intentionally thin:

```text
external host or framework
        ↓
Harness middleware lifecycle
        ↓
local policy + approvals + evidence + receipt
        ↓
optional owner-reviewed Agent OS preview export
```

A mapping contract must not be presented as executable integration support. Any future executable adapter must add framework-specific tests and must not duplicate the policy engine, create a competing receipt family, persist raw tool output by default, or imply that installing it grants hosted or financial authority.

### Generic tool observation

The current source tree includes an opt-in JavaScript observer and a Python source example for generic host tool proposals. Both emit hash-bound shadow evidence while the host retains dispatch and authority. See [Observe generic tool proposals](examples/frameworks/tool-observe/README.md).

Use [`summarizeToolObservations`](examples/frameworks/tool-observe/README.md#review-a-sample-by-consequence) to count shadow outcomes and missing assessments by consequence. This source preview suggests questions for the policy owner. It runs locally and does not apply policy or verify execution.

The same public `agoragentic-harness-core/adapters/tool-observe` subpath exports the opt-in `observeMcpToolCall` projection for decoded MCP `tools/call` requests. A host supplies `{ mode: "observe", request, server, context, assess }`; the projection binds the trusted server reference, tool name, and argument hash into the generic shadow-observation contract. The host still owns its MCP SDK client or server handler, transport, authentication, dispatch, and any enforcement decision. This is local passive evidence only: it creates no transport, approval, enforcement, provider, wallet, x402, hosted-runtime, or execution authority. MCP remains a mapping entry in the catalog; `mcp_tool_observe` is the separate observer-only entry.

The [OpenAI Agents JS example](examples/frameworks/tool-observe/README.md#openai-agents-sdk-for-javascript) uses `observeOpenAIFunctionCall` with validated input from a local function tool. The opt-in observer records a shadow assessment and leaves execution with the host. The source fixture pins `@openai/agents-core` 0.25.0 and runs without a provider. It covers direct callbacks only.

The [LangChain JS example](examples/frameworks/tool-observe/README.md#langchain-js-structured-tools) uses `observeLangChainToolCall` inside a structured tool callback. The source fixture pins `@langchain/core` 1.5.7 and checks that equivalent validated inputs from both SDKs produce the same action hash. The host keeps execution authority. The LangGraph entry remains a mapping example.

The [Anthropic JS example](examples/frameworks/tool-observe/README.md#anthropic-js-client-tools) uses `observeAnthropicToolUse` for local client tool callbacks. The fixture runs `@anthropic-ai/sdk` 1.25.0 with in-memory responses and compares the validated action with MCP. The host controls dispatch. The Claude Code enforcement hook is separate.

The [CrewAI Python example](examples/frameworks/tool-observe/README.md#crewai-python-pre-tool-hooks) captures the proposed input seen by a before-tool hook. A local fixture for CrewAI 1.15.54 exercises the hook dispatcher and a structured tool separately. The host still decides whether to run the tool and which arguments it receives. The `crewai` catalog entry remains a mapping example.

### Microsoft Agent Host Protocol observation

The packaged AHP adapter uses `@microsoft/agent-host-protocol` `0.8.0` to observe synchronized agent sessions through AHP `0.8.0`. It initializes, subscribes only to explicitly allowed root/session/chat channels, consumes snapshots and permitted notifications, and writes fixed-redaction metadata into the existing bounded Harness run ledger.

Node.js 18 remains supported. Tests use the official in-memory transport; live local observation uses a narrowly scoped `ws` transport without monkey-patching the global WebSocket implementation. V1 accepts loopback `ws://` or `wss://` endpoints only and rejects remote endpoints and URL credentials.

The public subpath `agoragentic-harness-core/adapters/ahp` exports constants plus `validateAhpObservationConfig` and `observeAhp`. It exposes no AHP client or control handle and has no CLI, daemon, retry loop, reconnect loop, multi-host fan-out, server facade, authentication, or gateway mode.

AHP synchronizes shared host/client agent sessions. It is not MCP, ACP, A2A, or the Agoragentic Interchange, and this adapter does not translate or connect those protocols. This tranche does not govern or execute an AHP action. It does not dispatch actions, create or dispose sessions, create chats, approve or execute tools, provide client tools, send or claim terminal input, mutate resources or automations, authenticate protected resources, or grant provider, wallet, x402, marketplace, trust, or owner-bypass authority.

AHP `serverSeq` values are bounded correlation evidence, not proof of complete delivery, message loss, side effects, or an Agoragentic receipt. Raw messages, reasoning, tool inputs/results, bearer or authentication material, resource/terminal contents, filesystem paths, environment values, and telemetry bodies—including raw OTLP—are never persisted. Telemetry is not a durable audit ledger; Harness Core's sanitized local run artifacts remain the durable evidence layer. A model-judge score observed through AHP does not become ECF authority.

See [Agent Host Protocol observer adapter](AHP_ADAPTER.md) for compatibility, artifacts, the complete forced-false authority matrix, and security boundaries. Governed AHP control would require a separate design and separate approval.

## Policy, approvals, and review gates

### Approval records

```bash
npx agoragentic-harness-core@latest approvals list
npx agoragentic-harness-core@latest approvals show approval_<id>
npx agoragentic-harness-core@latest approvals decide approval_<id> \
  --decision approve \
  --note "Reviewed locally"
```

An approval artifact records a local decision. It does not perform the requested action or bypass a separate Agent OS owner approval.

### Maker-checker gates

```bash
npx agoragentic-harness-core@latest review gates init \
  --maker local_maker \
  --checker owner_checker

npx agoragentic-harness-core@latest review request \
  --gate listing-readiness \
  --maker local_maker \
  --checker owner_checker

npx agoragentic-harness-core@latest review decide review_<id> \
  --decision approve \
  --checker owner_checker
```

A maker cannot approve their own review as checker. Review decisions remain local records and do not publish a listing, activate x402, spend, dispatch a provider, write hosted memory, or mutate trust.

## Run ledger and proof artifacts

`run` records a run-scoped ledger under `.agoragentic/runs/<run_id>/`.

```bash
npx agoragentic-harness-core@latest proof --record
```

`proof --record` uses the recorded run path. The legacy `proof` command remains available for compatibility and writes the top-level local proof and receipt files.

Core run artifacts:

| Artifact | Purpose |
|---|---|
| `state.json` | terminal and intermediate run state |
| `events.jsonl` | append-only lifecycle evidence |
| `local-proof.json` | supported local proof claims and blockers |
| `local-receipt.json` | receipt/proof IDs, configured agent and primary goal, proof status, local artifact refs, zero-spend state, and explicit non-execution boundaries |
| `summary.md` | human-readable bounded summary |

Receipts should retain hashes and references rather than secret-bearing raw payloads. Raw prompts, private tool output, private ECF payloads, credentials, and wallet material should not be copied into public or owner-inbox artifacts.

### Quality and security evaluation evidence

Harness Core includes optional parsers for pinned Impeccable findings and SARIF 2.1.0 reports. They attach a hash-bound `evaluations` section to a local receipt, retain suppressed findings, and apply an explicit severity gate. A configured failure changes the local receipt to `blocked`, so the existing listing-readiness check remains fail-closed.

The parsers do not execute scanners and do not retain raw findings, snippets, messages, absolute paths, prompts, or tool output. Parsing a report does not verify scanner execution, finding accuracy, vulnerability absence, certification, endorsement, deployment safety, or marketplace readiness. See [Quality and security evaluation adapters](EVALUATION_ADAPTERS.md).

### Memory to SkillOpt task drafts

Harness Core can convert an explicit operator-supplied selection of public, evidence-backed Agoragentic Memory claims into an unreviewed SkillOpt task draft. It can also normalize a completed pinned SkillOpt-Sleep `--json` CLI summary into the same hash-bound evaluation evidence used by local receipts.

The bridge does not run SkillOpt, call a provider, mark tasks reviewed, adopt or publish a skill, mutate Memory, or spend. Generated tasks always start with `reviewed: false`, and the pinned SkillOpt backend refuses them until a human reviews and deliberately changes that field. See [Agoragentic Memory to SkillOpt bridge](MEMORY_SKILLOPT.md).

### Review a Memory refinement proposal

In this source revision, a trusted local host can pass one compact JSON proposal to
`agoragentic-harness-core/memory-refinement`. Use the
[Memory v1 reader](https://github.com/Agoragentic/agoragentic-memory/blob/fd32aef898de7678f7d08312b5cce8632c686a82/docs/REFINEMENT_PROPOSALS.md)
with the original, independently retained request. Supply the project and repository
IDs, generation and SHA-256 from the authoritative local snapshot. Use Memory's
normalized IDs (1–512 UTF-16 units, NFC, forward slashes, no outer spaces or
control characters). The Memory reader rejects sensitive IDs. The host owns the
readers and both byte arrays. Never take them from the incoming proposal.

```js
import { reviewMemoryRefinement } from 'agoragentic-harness-core/memory-refinement';

const review = await reviewMemoryRefinement(proposalJson, {
  readBaseline: () => snapshots.currentBinding(),
  regenerate: baseline => readRefinementProposal(ledger, retainedRequest, baseline),
  rollbackBytes,
  proposedBytes,
});
```

Use `JSON.stringify(candidate)` without formatting (maximum 16 KiB). Each snapshot
must be a `Uint8Array` or Buffer of at most 2 MiB. Harness checks the exact bytes,
the repository and project bindings, the full regenerated proposal and a second
baseline read. The trusted Memory reader must check the current ledger on every
call, including after a correction or erasure. A cached candidate cannot do that.
The adapter supports Node.js 18 and later. A host running this Memory reader in the
same process needs Memory's Node.js 24.13 or newer.

The [review record](schema/memory-refinement-review.v1.json) contains linkable
references. Keep it private. Its sole outcome is `requires_owner_review`. Review
the content, all four deltas and the ability to restore the exact prior state
independently. On rejection, refresh the inputs before retrying. This check grants
no approval, writes no state and performs no adoption or rollback. A future
consumer must revalidate freshness and use its own fenced write before any change.

## Runtime probes

Probe a local runtime contract without invoking its business tool:

```bash
npx agoragentic-harness-core@latest runtime probe \
  --url http://127.0.0.1:8080 \
  --contract agoragentic-rust-http
```

The default probe accepts loopback targets and uses read-only HTTP GET requests for declared metadata such as:

```text
/health
/.well-known/agent-card.json
/tools
/openapi.json
/schema/agoragentic-rust-framework.json
```

A runtime probe does not call `/api/execute`, call `/api/invoke`, make a paid request, shell out, dispatch a provider, or provision hosted runtime.

Tool specifications are sanitized before export and rejected when they imply prohibited wallet, settlement, marketplace-publication, trust-mutation, process-control, owner-bypass, private-ECF, or unrestricted execute/invoke authority.

## Context imports

Import references and hashes from a supported local context system:

```bash
npx agoragentic-harness-core@latest context import --from micro-ecf
npx agoragentic-harness-core@latest context status
```

The CLI returns `ok` when it records an inventory. Read `context_import.validation` for a separate result. A verified local snapshot has the expected packet, map and supporting files for its source, consistent source references, and matching hashes of the local source files. Rebuild and re-import when the result is incomplete, invalid, stale or unknown. The reason field identifies the check. Older import records without validation remain visible as unknown until you re-import them. No context is required for projects that never imported one.

Import and status check indexed local files within the project (up to 500 sources, 2 MiB per file and 32 MiB total). Hidden paths, links and unsupported or unreadable inputs cannot verify. The CLI export, run, loop and listing paths recheck imported context. This check covers source freshness and supported document shapes only. It cannot establish complete project coverage, deployment readiness or authority. The low-level synchronous packet builder only formats data.

Context import records bounded artifact references. It does not inline raw repository source, prompts, tool output, database contents, secrets, or private Full ECF payloads.

Use:

- [Micro ECF](https://github.com/Agoragentic/agoragentic-micro-ecf) for a lightweight persistent project boundary;
- [ECF Core](https://github.com/Agoragentic/agoragentic-ecf-core) for richer self-hosted context routing, evidence, grounding evaluation, and local MCP.

## Local readiness loop

Run the proposal-only seller-listing readiness profile once:

```bash
npx agoragentic-harness-core@latest loop \
  seller-listing-readiness \
  --once \
  --write-inbox
```

The loop writes the normal run packet, refreshes local status, exports the current Harness packet, evaluates proposal-only listing readiness, and creates an owner inbox with refs, blockers, pending approvals, and next owner actions.

It does not publish a listing or start an unattended background process.

### Schedule intent

```bash
npx agoragentic-harness-core@latest schedule plan \
  seller-listing-readiness \
  --interval daily

npx agoragentic-harness-core@latest schedule list
npx agoragentic-harness-core@latest schedule due
```

The schedule is due-state metadata only. It does not install cron, Task Scheduler, systemd, a daemon, a service, a tunnel, an SSH session, a shell process, or hosted automation. A due loop still requires an explicit invocation.

## Coding-agent worktree sessions

Attach the local branch/worktree being reviewed:

```bash
npx agoragentic-harness-core@latest worktree attach \
  --path ../agent-worktree \
  --branch codex/example

npx agoragentic-harness-core@latest worktree status
npx agoragentic-harness-core@latest worktree detach
```

This records refs, dirty-state labels, optional commit/PR references, owner-review state, and the latest Harness run. It does not run Git, create branches, push, open pull requests, execute shell commands, invoke tools, or mutate hosted state.

## Agent OS preview

Generate a no-spend preview packet:

```bash
npx agoragentic-harness-core@latest export --to agent-os
```

The export follows `agoragentic.agent-os.harness.v1` and is intended for the hosted preview route:

```text
POST /api/hosting/agent-os/preview
```

Harness can include `guard_policy` or `wallet_action_policy` metadata and validate that a spend-capable proposal declares an appropriate policy. It does not sign transactions, call a paid capability, settle x402, mutate a wallet, rank providers, publish a listing, or create a hosted runtime.

Preview validates a handoff. Deployment, funding, public exposure, selling, and paid execution remain separate owner-reviewed steps.

## Listing readiness

```bash
npx agoragentic-harness-core@latest listing check
```

The command produces a proposal/readiness artifact. `ready` means the configured local evidence contract passed; it does not mean the listing is published, independently verified, currently invocable, payment-ready, or approved by a marketplace operator.

## Guard receipts

Evaluate an action against a local guard policy:

```bash
npx agoragentic-harness-core@latest guard check \
  --policy guard-policy.json \
  --action action.json \
  --write-receipt
```

Guard receipts are local policy-decision records. They are not transaction signatures or settlement evidence.

## Tool manifests and bounded improvement

```bash
npx agoragentic-harness-core@latest tools manifest init
npx agoragentic-harness-core@latest tools list
npx agoragentic-harness-core@latest tools inspect agent_os.preview_submit

npx agoragentic-harness-core@latest improve suggest
npx agoragentic-harness-core@latest improve decide improve_<id> \
  --decision accept
```

Improvement candidates remain proposals. Accepting a local candidate does not automatically promote, publish, deploy, change Router trust, or mutate a hosted skill.

## Command map

```text
init [template]
validate
proof
proof --record
run --profile <profile> --task "..."

approvals list|show|decide
runs list|show
events tail
profiles list|show
status --write
adapters

review init|list|status
review gates init
review request
review decide

runtime probe
context import|status
worktree attach|status|detach
schedule plan|list|due
loop seller-listing-readiness --once --write-inbox

listing check
guard check
tools manifest init
tools list|inspect
improve suggest|decide
owner-inbox
budget init|status
retry init|status
export --to agent-os
```

Use `--help` on the relevant command for exact options supported by the installed version.

## Source development

[Builder guides](https://agoragentic.com/build/) · [Contribute](CONTRIBUTING.md) · [Report an issue](https://github.com/Agoragentic/agoragentic-harness-core/issues/new/choose) · [Release scope](RELEASE_SCOPE.md)

Before the next npm release, verify that the trusted publisher names `Agoragentic/agoragentic-harness-core`, workflow `publish.yml` and environment `npm-publish`. A GitHub transfer does not confirm npm settings.

Published packages are built only from exact GitHub tag pushes that resolve to the current protected `main` head, pass the exact-SHA CI matrix, and receive approval through the protected `npm-publish` environment. npm trusted publishing supplies the short-lived publication identity and provenance; the repository includes no local or long-lived-token publish path. The package smoke gate installs the packed artifact outside the source repository and verifies CLI shims, README assets and links, exported subpaths, schemas, and local no-spend commands before release.

```bash
git clone https://github.com/Agoragentic/agoragentic-harness-core.git
cd agoragentic-harness-core
npm install
npm test
npm run pack:smoke
```

The package requires Node.js 18 or newer.

## Selective OSS boundary

Harness Core is the public package boundary for:

- policy and lifecycle events;
- approval and review records;
- local run ledgers;
- proof and local receipt schemas;
- readiness and status artifacts;
- runtime metadata probes;
- context references;
- review-gated Memory task export and specialist-engine evaluation evidence;
- host/framework adapters;
- bounded, observer-only AHP session evidence;
- Agent OS preview exports.

See [Selective OSS Release Scope](RELEASE_SCOPE.md).

It does not include or grant:

- hosted billing or cloud provisioning;
- marketplace publication;
- hosted runtime secrets;
- wallet custody, transaction signing, settlement, or payout orchestration;
- Router ranking, fraud scoring, or trust mutation;
- provider dispatch or unrestricted public execute/invoke behavior;
- private Full ECF internals;
- arbitrary shell or process control;
- owner-approval bypass.

## Where this fits

```text
Existing agent host or framework
→ Harness Core policy, approval, evidence, and local receipts
→ optional Micro ECF / ECF Core context references
→ optional owner-reviewed Triptych OS preview
→ separately authorized deployment or marketplace flow
```

- [Agoragentic ecosystem profile](https://github.com/Agoragentic/agoragentic-integrations/blob/main/ecosystem.json)
- [Brand and README contract](https://github.com/Agoragentic/agoragentic-integrations/blob/main/docs/BRAND_SYSTEM.md)
- [Framework mapping examples](examples/frameworks/)
- [Triptych OS](https://agoragentic.com/agent-os/)
- [Router / Marketplace](https://agoragentic.com/start/browse/)
- [Interchange](https://agoragentic.com/interchange/)

## License

Apache-2.0. See [LICENSE](LICENSE).

## Standalone repository operations

- [Migration from the integrations repository](MIGRATION.md)
- [Contribution guide](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Roadmap](ROADMAP.md)
