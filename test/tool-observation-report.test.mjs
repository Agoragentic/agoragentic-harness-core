import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  controlValueHash, observeToolProposal, summarizeToolObservations,
} from 'agoragentic-harness-core/adapters/tool-observe';

const { context } = JSON.parse(fs.readFileSync(new URL('../examples/frameworks/tool-observe/fixtures.json', import.meta.url), 'utf8'));
const visible = ['local-read'];
const summarize = rows => summarizeToolObservations(rows, visible);

function observe(outcome, overrides = {}) {
  return observeToolProposal({
    mode: 'observe', context: { ...context, ...overrides }, arguments: { note: 'private-input' },
    assess(request, request_hash) {
      if (!outcome) throw new Error('private-error');
      const response = { outcome, request_hash };
      if (outcome === 'modify') response.transformed_arguments = { note: 'private-proposal' };
      return response;
    },
  });
}

test('reports inventory and review steps without changing the host or granting authority', async () => {
  const rows = await Promise.all([
    observe('deny'), observe('modify'), observe('ask'), observe('allow'),
    observe(), observeToolProposal({ mode: 'observe' }),
  ]);
  const before = structuredClone(rows);
  const report = summarize(rows);
  assert.deepEqual(report, {
    schema: 'agoragentic.tool-observation-report.v1', mode: 'observe',
    authoritative: false, execution_observed: false, policy_applied: false,
    records: 6, invalid_proposals: 1,
    consequences: [{
      consequence: 'local-read',
      shadow: { allow: 1, ask: 1, modify: 1, deny: 1, unavailable: 1 },
      review: ['restore_assessment', 'inspect_denials', 'check_approval_scope', 'review_transformations', 'verify_allowed_scope'],
    }],
  });
  assert.deepEqual(rows, before);
  assert.deepEqual(summarize([...rows].reverse()), report);
});

test('only named classes appear, with unknown classes pooled and no payloads or references', async () => {
  const rows = await Promise.all([
    observe('ask', { consequence: 'private-class' }), observe('deny', { consequence: 'other-private' }),
    observe('modify', { operation: 'private-operation' }), observe(), observe('allow', { consequence: 'change' }),
  ]);
  const report = summarizeToolObservations(rows, ['local-read', 'change', 'unused']);
  assert.deepEqual(report.consequences.map(r => r.consequence), ['change', 'local-read', null]);
  assert.deepEqual(report.consequences[2].shadow, { allow: 0, ask: 1, modify: 0, deny: 1, unavailable: 0 });
  assert.deepEqual(report.consequences[0].review, ['verify_allowed_scope']);
  assert.deepEqual(report.consequences[1].review, ['restore_assessment', 'review_transformations']);
  assert.doesNotMatch(JSON.stringify(report), /private|sha256:|generic-tool/);
  const pooled = summarizeToolObservations(rows);
  assert.equal(pooled.consequences.length, 1);
  assert.equal(pooled.consequences[0].consequence, null);
  assert.doesNotMatch(JSON.stringify(pooled), /local-read|change/);
});

test('repeated evidence counts records and unavailable inputs cannot become an allow', async () => {
  const missing = await observe();
  const invalid = await observeToolProposal({ mode: 'observe' });
  const report = summarize([missing, missing, invalid]);
  assert.equal(report.records, 3);
  assert.equal(report.invalid_proposals, 1);
  assert.deepEqual(report.consequences[0].shadow, { allow: 0, ask: 0, modify: 0, deny: 0, unavailable: 2 });
  assert.deepEqual(report.consequences[0].review, ['restore_assessment']);
  assert.deepEqual(summarize([]).consequences, []);
  assert.throws(() => summarize([null]), /Invalid control observation data/);
});

test('rejects the entire batch on inconsistent request, decision, mode or unavailable evidence', async () => {
  const original = await observe('deny');
  for (const change of [
    row => { row.mode = 'enforce'; },
    row => { row.authoritative = true; },
    row => { row.execution_observed = true; },
    row => { row.extra = 'hidden'; },
    row => { row.status = 'unavailable'; },
    row => { row.request.consequence = 'change'; },
    row => { row.request_hash = context.trace; },
    row => { row.decision.outcome = 'allow'; },
    row => { row.decision.decision_hash = context.agent; },
    row => { row.decision = null; },
  ]) {
    const changed = structuredClone(original);
    change(changed);
    assert.throws(() => summarize([original, changed]), /Invalid control observation data/);
  }
  for (const row of [await observe(), await observeToolProposal({ mode: 'observe' })]) {
    row.reason = null;
    assert.throws(() => summarize([row]), /Invalid control observation data/);
  }
});

test('consistent hashes alone cannot attach another policy or action or assert execution', async () => {
  for (const change of [
    row => { row.request.action_hash = context.trace; },
    row => { row.request.expires_at = context.proposed_at; },
    row => { row.decision.authority = context.agent; },
    row => { row.decision.policy = context.session; },
    row => { row.decision.execution_observed = true; },
    row => { row.decision.authoritative = true; },
    row => { row.decision.approval_proposal_ref = context.policy; },
    row => { row.decision.transformation_hash = context.session; },
    row => { row.decision.outcome = 'modify'; },
    row => { row.decision.outcome = 'unknown'; },
  ]) {
    const row = await observe('ask');
    change(row);
    row.request_hash = controlValueHash(row.request);
    row.decision.request_hash = row.request_hash;
    delete row.decision.decision_hash;
    row.decision.decision_hash = controlValueHash(row.decision);
    assert.throws(() => summarize([row]), /Invalid control observation data/);
  }
});

test('limits the batch and label list without invoking accessors or walking a proxy', async () => {
  const record = await observe('allow');
  let reads = 0;
  const read = () => { reads += 1; return record; };
  const accessor = { ...record, get request() { return read(); } };
  const proxy = new Proxy(record, { ownKeys: read });
  const sparse = [record, , record];
  const active = Object.defineProperty([], 0, { get: read, enumerable: true });
  for (const rows of [undefined, {}, [proxy], [accessor], active, sparse, Array(257).fill(record)]) {
    assert.throws(() => summarize(rows), /Invalid control observation data/);
  }
  for (const names of ['local-read', ['local-read', 'local-read'], ['bad label'], Array.from({ length: 17 }, (_, i) => String(i))]) {
    assert.throws(() => summarizeToolObservations([record], names), /Invalid control observation data/);
  }
  assert.equal(reads, 0);
  assert.equal(summarize(Array(256).fill(record)).consequences[0].shadow.allow, 256);
});
