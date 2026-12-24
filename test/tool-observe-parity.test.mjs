import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { observeToolProposal, summarizeToolObservations } from 'agoragentic-harness-core/adapters/tool-observe';

const fixture = JSON.parse(fs.readFileSync(new URL('../examples/frameworks/tool-observe/fixtures.json', import.meta.url), 'utf8'));

test('JavaScript and Python evaluate identical shadow evidence and golden hashes', async () => {
  const command = process.platform === 'win32' ? 'python' : 'python3';
  const python = execFileSync(command, ['-I', '-B', fileURLToPath(new URL('./tool-observe-python.py', import.meta.url))],
    { encoding: 'utf8', timeout: 10_000 });
  const js = [];
  for (const outcome of ['allow', 'ask', 'modify', 'deny']) {
    js.push(await observeToolProposal({
      mode: 'observe', context: fixture.context, arguments: fixture.vectors.unicode.value,
      assess(request, request_hash) {
        const decision = { outcome, request_hash };
        if (outcome === 'modify') decision.transformed_arguments = { label: 'suggested change' };
        return decision;
      },
    }));
  }
  const decoded = JSON.parse(python);
  assert.deepEqual(decoded, js);
  const names = [fixture.context.consequence];
  const report = summarizeToolObservations(decoded, names);
  assert.deepEqual(report, summarizeToolObservations(js, names));
  assert.deepEqual(report.consequences[0].shadow, { allow: 1, ask: 1, modify: 1, deny: 1, unavailable: 0 });
  assert.ok(js.every(record => record.status === 'observed'));
});

test('CrewAI Python source observer stays separate from the declarative mapping', async () => {
  const { adapterCatalog } = await import('agoragentic-harness-core/adapters');
  const entries = adapterCatalog();
  const entry = entries.find(item => item.id === 'crewai_tool_observe');
  assert.equal(entry.status, 'observer');
  assert.equal(entry.authority, 'local_no_spend_observation_only');
  assert.equal(entry.entrypoint, 'examples/frameworks/tool-observe/tool_observe.py#capture_crewai_tool_call');
  assert.equal(entries.find(item => item.id === 'crewai').status, 'stub');
});
