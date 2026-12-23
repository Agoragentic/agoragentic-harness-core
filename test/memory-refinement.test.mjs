import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { reviewMemoryRefinement } from 'agoragentic-harness-core/memory-refinement';
import { stableHash } from '../src/kernel/events.mjs';

const require = createRequire(import.meta.url);
const schema = require('agoragentic-harness-core/schema/memory-refinement-review.v1.json');
const hash = (value) => stableHash(value).slice(7);
const bytesHash = (value) => createHash('sha256').update(value).digest('hex');
const denied = [
  'adoption_authorized', 'activation_authorized', 'skill_publication_authorized',
  'code_execution_authorized', 'network_authorized', 'credential_authorized',
  'payment_authorized', 'deployment_authorized', 'trust_mutation_authorized',
];
const deltas = ['capability_delta', 'authority_delta', 'budget_delta', 'persistence_delta'];

function seal(candidate) {
  const { candidate_digest, ...body } = candidate;
  return { ...body, candidate_digest: hash(body) };
}

// A synthetic reader keeps this test independent of SQLite and the host's ledger.
function example(count = 1, kind = 'procedure', scopeIds = {}) {
  const rollbackBytes = Buffer.from('Private original content');
  const proposedBytes = Buffer.from('Private proposed content');
  const scope = { project_id: 'local-project', repo_id: 'test/private-repository', ...scopeIds };
  const baseline = { ...scope, generation: 7, sha256: bytesHash(rollbackBytes) };
  const repository = {
    project_ref: 'project_' + hash({ project_id: scope.project_id }).slice(0, 32),
    repo_ref: 'repo_' + hash(scope).slice(0, 32),
  };
  const claims = Array.from({ length: count }, (_, index) => ({
    ...repository, claim_id: 'mem_' + String(index).padStart(32, '0'),
  }));
  const schema = 'agoragentic.refinement-proposal.v1';
  const input_digest = hash({ synthetic: true, count, kind });
  const candidate_id = 'candidate_' + hash({ schema, input_digest }).slice(0, 32);
  const proposal = seal({
    schema, operation: 'propose', kind, scope: 'project', plane: 'adaptive_overlay',
    baseline_generation: 7, baseline_hash: baseline.sha256, before_hash: baseline.sha256,
    after_hash: bytesHash(proposedBytes), created_at: new Date().toISOString(),
    candidate_id, proposal_id: candidate_id, input_digest, repository_refs: [repository],
    claim_refs: claims, evidence_refs: claims.map((claim, i) => ({
      ...claim, evidence_id: 'ev_' + String(i).padStart(32, '0'),
    })),
    evaluator_refs: [],
    ...Object.fromEntries(deltas.map((field) => [field, 'requires_review'])),
    rollback_requirement: 'restore_exact_baseline',
    rollback_ref: { generation: 7, sha256: baseline.sha256 },
    proposer: 'agoragentic-memory', reviewer: null, state: 'candidate_done', adoption_state: 'proposed',
    ...Object.fromEntries(denied.map((field) => [field, false])),
  });
  const host = {
    proposedBytes, rollbackBytes,
    readBaseline: () => baseline,
    regenerate: () => structuredClone(proposal),
  };
  return { proposal, host, baseline, json: JSON.stringify(proposal) };
}

function reject(json, host) {
  return assert.rejects(reviewMemoryRefinement(json, host), (error) => {
    assert.equal(error.message, 'Memory refinement unavailable. Recheck the baseline, bytes and current evidence.');
    assert.equal(error.cause, undefined);
    return true;
  });
}

test('all five proposal kinds require owner review without any new authority', async () => {
  for (const kind of ['procedure', 'memory', 'prompt', 'child_profile', 'skill_description']) {
    const { host, json, proposal, baseline } = example(8, kind);
    const calls = [];
    const review = await reviewMemoryRefinement(json, {
      ...host,
      readBaseline: async () => { calls.push('read'); return baseline; },
      regenerate: async (binding) => {
        calls.push('regenerate');
        assert.deepEqual(binding, baseline);
        assert.ok(Object.isFrozen(binding));
        return host.regenerate();
      },
    });
    assert.deepEqual(calls, ['read', 'regenerate', 'read']);
    assert.equal(review.status, 'requires_owner_review');
    assert.equal(review.proposal_id, proposal.proposal_id);
    assert.equal(review.candidate_digest, proposal.candidate_digest);
    assert.equal(review.kind, kind);
    assert.deepEqual(review.evidence_refs, proposal.evidence_refs);
    for (const key of denied) assert.equal(review[key], false);
    for (const key of deltas) assert.equal(review[key], 'requires_review');
    assert.equal(review.action_executed, false);
    assert.doesNotMatch(JSON.stringify(review), /Private|private-repository|local-project/);
    assert.deepEqual(await reviewMemoryRefinement(json, host), review);
  }
});

test('accepts the full Memory ID range and rejects noncanonical bindings', async () => {
  for (const field of ['project_id', 'repo_id']) {
    for (const length of [1, 256, 257, 512]) {
      const name = 'réf/'.repeat(128).slice(0, length);
      const { json, host } = example(1, 'procedure', { [field]: name });
      const review = await reviewMemoryRefinement(json, host);
      assert.equal(review.status, 'requires_owner_review');
      if (length > 1) assert.ok(!JSON.stringify(review).includes(name));
    }
    for (const name of ['', 'a'.repeat(513), ' leading', 'trailing ', 'cafe\u0301', 'a\\b', 'a\u0000b', 'a\u007fb']) {
      const { json, host } = example(1, 'procedure', { [field]: name });
      await reject(json, host);
    }
  }
});

test('review schema rejects broadened decisions, raw fields and authority', async () => {
  const Ajv = require('ajv');
  const validate = new Ajv({ strict: true }).compile(schema);
  const { host, json } = example();
  const review = await reviewMemoryRefinement(json, host);
  assert.equal(validate(review), true, JSON.stringify(validate.errors));
  for (const key of [...denied, 'action_executed']) assert.equal(validate({ ...review, [key]: true }), false);
  for (const key of deltas) assert.equal(validate({ ...review, [key]: 'approved' }), false);
  assert.equal(validate({ ...review, status: 'approved' }), false);
  assert.equal(validate({ ...review, raw: 'private' }), false);
  review.evidence_refs[0].raw = 'private';
  assert.equal(validate(review), false);
});

test('corrected, unavailable or nonidentical regeneration never reaches review', async () => {
  const { host, json, proposal } = example();
  for (const regenerate of [
    undefined, () => null, async () => { throw new Error('private source material'); },
    () => seal({ ...proposal, kind: 'prompt' }),
    () => ({ ...proposal, candidate_digest: '0'.repeat(64) }),
    () => ({ ...proposal, unknown: 'private field' }),
  ]) await reject(json, { ...host, regenerate });
  await reject(json, { ...host, readBaseline: () => { throw new Error('sensitive host path'); } });
});

test('even an identically regenerated, rehashed change cannot relax the input contract', async () => {
  const { proposal, host } = example(2);
  for (const patch of [
    { kind: 'code' }, { plane: 'governance' }, { plane: 'immutable' }, { scope: 'global' },
    { reviewer: 'owner' }, { adoption_state: 'adopted' }, { state: 'verified_done' },
    { evaluator_refs: ['private'] }, { operation: 'execute' }, { extra: true },
    { candidate_id: 'candidate_' + '0'.repeat(32) }, { input_digest: 'a'.repeat(64) },
    { before_hash: 'f'.repeat(64) }, { rollback_ref: { generation: 7, sha256: proposal.after_hash } },
    { created_at: '2025-02-30T00:00:00.000Z' }, { created_at: new Date(Date.now() + 86400000).toISOString() },
    { created_at: new Date(Date.now() - 31 * 86400000).toISOString() },
    ...denied.map((key) => ({ [key]: true })),
    ...deltas.map((key) => ({ [key]: 'unchanged' })),
  ]) {
    const next = seal({ ...proposal, ...patch });
    await reject(JSON.stringify(next), { ...host, regenerate: () => next });
  }
  const altered = { ...proposal, candidate_digest: 'a'.repeat(64) };
  await reject(JSON.stringify(altered), { ...host, regenerate: () => altered });
});

test('support is bounded, unique, ordered and bound to the trusted project and repository', async () => {
  for (const count of [0, 9]) {
    const { json, host } = example(count);
    await reject(json, host);
  }
  const { host, proposal } = example(2);
  for (const mutate of [
    (p) => { p.claim_refs.pop(); },
    (p) => { p.repository_refs[0].extra = 'private'; },
    (p) => { p.evidence_refs[0].repo_ref = 'repo_' + 'f'.repeat(32); },
    (p) => { p.evidence_refs[0].evidence_id = p.evidence_refs[1].evidence_id; },
    (p) => { p.claim_refs[1].claim_id = p.evidence_refs[1].claim_id = p.claim_refs[0].claim_id; },
    (p) => { p.evidence_refs.reverse(); p.claim_refs.reverse(); },
  ]) {
    const changed = structuredClone(proposal);
    mutate(changed);
    const next = seal(changed);
    await reject(JSON.stringify(next), { ...host, regenerate: () => next });
  }
});

test('baseline, rollback and proposed bytes are checked before and after the fresh read', async () => {
  for (const mutate of [
    (f) => { f.host.proposedBytes[0]++; },
    (f) => { f.host.rollbackBytes[0]++; },
    (f) => { f.baseline.generation++; },
    (f) => { f.baseline.sha256 = 'f'.repeat(64); },
    (f) => { f.baseline.project_id = 'other'; },
    (f) => { f.baseline.repo_id = 'test/other'; },
  ]) {
    const before = example();
    mutate(before);
    await reject(before.json, before.host);
    const during = example();
    during.host.regenerate = () => { mutate(during); return during.proposal; };
    await reject(during.json, during.host);
  }
});

test('malformed and oversized inputs are rejected before invoking host readers', async () => {
  const { host, json } = example();
  let reads = 0;
  host.readBaseline = () => { reads++; };
  for (const invalid of [null, {}, '[', 'private input', 'a'.repeat(16385), '{"scope":"global",' + json.slice(1)]) {
    await reject(invalid, host);
  }
  await reject(json, { ...host, proposedBytes: new Uint8Array(2 * 1024 * 1024 + 1) });
  assert.equal(reads, 0);
});
