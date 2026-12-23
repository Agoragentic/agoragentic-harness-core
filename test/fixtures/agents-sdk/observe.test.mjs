import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { RunContext, tool } from '@openai/agents-core';
import { z } from 'zod';
import {
  controlValueHash, observeMcpToolCall, observeOpenAIFunctionCall,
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
