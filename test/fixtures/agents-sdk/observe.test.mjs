import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { tool as langChainTool } from '@langchain/core/tools';
import { RunContext, tool } from '@openai/agents-core';
import { z } from 'zod';
import {
  controlValueHash, observeAnthropicToolUse, observeLangChainToolCall, observeMcpToolCall, observeOpenAIFunctionCall,
} from '../../../src/adapters/tool-observe.mjs';

const { context: fixture } = JSON.parse(readFileSync(
  new URL('../../../examples/frameworks/tool-observe/fixtures.json', import.meta.url), 'utf8',
));
const { tool: ignoredTool, operation, framework, adapter_version, ...context } = fixture;
const name = 'fixture_echo';
const server = controlValueHash(['local-fixture', 'server']);
const binding = {
  name, tool: controlValueHash(['agoragentic.mcp-tool.v1', server, name]), operation: 'tools.call',
};

test('a local SDK callback retains execution and shares an action with the MCP projection',
  { timeout: 10000 }, async (t) => {
    const { promise, resolve } = Promise.withResolvers();
    t.after(resolve);
    let evidence;
    let received;
    let calls = 0;
    const localFunction = tool({
      name, description: 'Return a local fixture result',
      parameters: z.object({ note: z.string().trim() }),
      errorFunction: null,
      execute(input, _runContext, details) {
        calls++;
        received = input;
        evidence = observeOpenAIFunctionCall({
          mode: 'observe', binding, context, input, toolCall: details?.toolCall,
          async assess(_request, request_hash) {
            await promise;
            return { outcome: 'modify', request_hash, transformed_arguments: { note: 'private-edit' } };
          },
        });
        return 'private-host-result';
      },
    });
    const run = new RunContext({ principal: 'private-run-context' });
    const args = JSON.stringify({ note: '  private-input  ' });
    const toolCall = {
      type: 'function_call', name, arguments: args, callId: 'private-call-id', status: 'completed',
    };
    const result = await localFunction.invoke(run, args, { toolCall });
    assert.equal(result, 'private-host-result');
    assert.equal(calls, 1);
    assert.deepEqual(received, { note: 'private-input' });
    resolve();
    const sdk = await evidence;
    const mcp = await observeMcpToolCall({
      mode: 'observe', server, context,
      request: { method: 'tools/call', params: { name, arguments: received } },
      assess: (_request, request_hash) => ({ outcome: 'deny', request_hash }),
    });
    assert.equal(sdk.status, 'observed');
    assert.equal(mcp.status, 'observed');
    assert.equal(sdk.request.arguments_hash, controlValueHash(received));
    assert.notEqual(sdk.request.arguments_hash, controlValueHash(JSON.parse(args)));
    assert.equal(sdk.request.action_hash, mcp.request.action_hash);
    assert.notEqual(sdk.request_hash, mcp.request_hash);
    assert.equal(sdk.decision.outcome, 'modify');
    assert.equal(sdk.authoritative, false);
    assert.equal(sdk.execution_observed, false);
    assert.doesNotMatch(JSON.stringify(sdk), /private-|fixture_echo/);
    assert.deepEqual(received, { note: 'private-input' });

    const invalid = JSON.stringify({ note: 5 });
    await assert.rejects(localFunction.invoke(run, invalid, { toolCall: { ...toolCall, arguments: invalid } }));
    assert.equal(calls, 1);
  });

test('LangChain and OpenAI Agents callbacks agree on the same local action',
  { timeout: 10000 }, async (t) => {
    const { promise, resolve } = Promise.withResolvers();
    t.after(resolve);
    const assess = async (_request, request_hash) => {
      await promise;
      return { outcome: 'deny', request_hash };
    };
    const common = { mode: 'observe', binding, context, assess };
    const parameters = z.object({ note: z.string().trim() });
    const description = 'Read a local fixture note';
    let langEvidence;
    let openaiEvidence;
    let calls = 0;
    const langTool = langChainTool((input, config) => {
      calls++;
      langEvidence = observeLangChainToolCall({ ...common, input, toolCall: config?.toolCall });
      return input.note;
    }, { name, description, schema: parameters });
    const openaiTool = tool({
      name, description, parameters, errorFunction: null,
      execute(input, _runContext, details) {
        openaiEvidence = observeOpenAIFunctionCall({ ...common, input, toolCall: details.toolCall });
        return input.note;
      },
    });

    const raw = { note: '  private-note  ' };
    const call = { type: 'tool_call', name, id: 'private-id', args: raw };
    const langResult = await langTool.invoke(call, { metadata: { principal: 'private-metadata' } });
    const args = JSON.stringify({ note: 'private-note' });
    const openaiResult = await openaiTool.invoke(new RunContext({}), args, {
      toolCall: { type: 'function_call', callId: 'private-call', name, arguments: args },
    });
    assert.equal(langResult.content, 'private-note');
    assert.equal(langResult.tool_call_id, call.id);
    assert.equal(openaiResult, 'private-note');
    assert.equal(raw.note, '  private-note  ');
    resolve();
    const [lang, openai] = await Promise.all([langEvidence, openaiEvidence]);
    assert.equal(openai.status, 'observed');
    assert.equal(lang.status, 'observed');
    assert.equal(lang.request.framework, 'langchain-js');
    assert.equal(lang.request.principal, context.principal);
    assert.equal(lang.request.arguments_hash, controlValueHash({ note: 'private-note' }));
    assert.notEqual(lang.request.arguments_hash, controlValueHash(raw));
    assert.equal(lang.request.action_hash, openai.request.action_hash);
    assert.notEqual(lang.request_hash, openai.request_hash);
    assert.equal(lang.decision.outcome, 'deny');
    assert.equal(lang.authoritative, false);
    assert.equal(lang.execution_observed, false);
    assert.doesNotMatch(JSON.stringify([lang, openai]), /private-|fixture_echo/);

    await assert.rejects(langTool.invoke({ ...call, args: { note: 7 } }));
    assert.equal(calls, 1);
  });

test('the Anthropic runner dispatches only validated inputs and completes before shadow assessment',
  { timeout: 10000 }, async (t) => {
    const { promise, resolve } = Promise.withResolvers();
    t.after(resolve);
    const assess = async (_request, request_hash) => {
      await promise;
      return { outcome: 'deny', request_hash };
    };
    const common = { mode: 'observe', binding, context, assess };
    const raw = { note: '  private-note  ' };
    const toolUse = {
      type: 'tool_use', name, id: 'private-call', input: raw,
      caller: { type: 'direct' }, toolset_name: null,
    };
    const invalid = { ...toolUse, id: 'private-invalid', input: { note: 7 } };
    const requests = [];
    const client = new Anthropic({
      apiKey: 'local-fixture-only', authToken: null, webhookKey: null, baseURL: 'https://fixture.invalid',
      maxRetries: 0, openTelemetry: false, logLevel: 'off',
      async fetch(url, init) {
        assert.equal(new URL(url).origin, 'https://fixture.invalid');
        requests.push(JSON.parse(init.body));
        const first = requests.length === 1;
        return Response.json({
          type: 'message', id: 'msg_' + requests.length, role: 'assistant', model: 'fixture',
          content: first ? [toolUse, invalid] : [{ type: 'text', text: 'done' }],
          stop_reason: first ? 'tool_use' : 'end_turn', stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      },
    });

    let evidence;
    const received = [];
    const noteTool = betaZodTool({
      name, description: 'Return a local fixture note', inputSchema: z.object({ note: z.string().trim() }),
      run(input, details) {
        received.push(input);
        evidence = observeAnthropicToolUse({ ...common, input, toolUse: details?.toolUse });
        return 'private-host-result';
      },
    });
    const reply = await client.beta.messages.toolRunner({
      model: 'fixture', max_tokens: 64, max_iterations: 2,
      messages: [{ role: 'user', content: 'local fixture' }], tools: [noteTool],
    }).runUntilDone();
    assert.equal(reply.stop_reason, 'end_turn');
    assert.equal(requests.length, 2);
    const results = requests[1].messages.at(-1).content;
    assert.equal(results.length, 2);
    assert.equal(results.find(r => r.tool_use_id === toolUse.id).content, 'private-host-result');
    assert.equal(results.find(r => r.tool_use_id === invalid.id).is_error, true);
    assert.deepEqual(received, [{ note: 'private-note' }]);

    resolve();
    const sdk = await evidence;
    const mcp = await observeMcpToolCall({
      mode: 'observe', server, context, assess,
      request: { method: 'tools/call', params: { name, arguments: received[0] } },
    });
    assert.equal(sdk.status, 'observed');
    assert.equal(mcp.status, 'observed');
    assert.equal(sdk.request.framework, 'anthropic-js');
    assert.equal(sdk.request.arguments_hash, controlValueHash(received[0]));
    assert.notEqual(sdk.request.arguments_hash, controlValueHash(raw));
    assert.equal(sdk.request.action_hash, mcp.request.action_hash);
    assert.notEqual(sdk.request_hash, mcp.request_hash);
    assert.equal(sdk.decision.outcome, 'deny');
    assert.equal(sdk.authoritative, false);
    assert.equal(sdk.execution_observed, false);
    assert.doesNotMatch(JSON.stringify(sdk), /private-|fixture_echo/);
  });
