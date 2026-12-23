import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { stableHash } from './kernel/events.mjs';

const PROPOSAL = 'agoragentic.refinement-proposal.v1';
const KINDS = new Set(['procedure', 'prompt', 'memory', 'skill_description', 'child_profile']);
const DELTAS = Object.freeze({
  capability_delta: 'requires_review',
  authority_delta: 'requires_review',
  budget_delta: 'requires_review',
  persistence_delta: 'requires_review',
});
const DENIED = Object.freeze({
  adoption_authorized: false,
  activation_authorized: false,
  skill_publication_authorized: false,
  code_execution_authorized: false,
  network_authorized: false,
  credential_authorized: false,
  payment_authorized: false,
  deployment_authorized: false,
  trust_mutation_authorized: false,
});

function requireMatch(condition) {
  if (!condition) throw new Error('Invalid refinement');
}

function digest(value) {
  // Memory uses the same sorted JSON encoding, with bare hex digests.
  return stableHash(value).slice('sha256:'.length);
}

function bytesDigest(bytes) {
  requireMatch(bytes instanceof Uint8Array && bytes.byteLength <= 2 * 1024 * 1024);
  return createHash('sha256').update(bytes).digest('hex');
}

function binding({ project_id, repo_id, generation, sha256 }) {
  // Memory accepts only already-normalized IDs for a proposal. Do not rewrite a binding.
  for (const id of [project_id, repo_id]) {
    requireMatch(typeof id === 'string' && id.length >= 1 && id.length <= 512);
    requireMatch(id === id.trim().normalize('NFC') && !/[\\\u0000-\u001f\u007f]/u.test(id));
  }
  requireMatch(Number.isSafeInteger(generation) && generation >= 0);
  requireMatch(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256));
  return Object.freeze({ project_id, repo_id, generation, sha256 });
}

function readProposal(text) {
  requireMatch(typeof text === 'string' && text.length <= 16384 && Buffer.byteLength(text) <= 16384);
  const value = JSON.parse(text);
  // Require the compact JSON wire form. Reject duplicate keys and ambiguous numbers.
  requireMatch(JSON.stringify(value) === text);
  return value;
}

function checkProposal(p, baseline, after) {
  const { project_id, repo_id, generation, sha256 } = baseline;
  const repository = {
    project_ref: 'project_' + digest({ project_id }).slice(0, 32),
    repo_ref: 'repo_' + digest({ project_id, repo_id }).slice(0, 32),
  };
  requireMatch(KINDS.has(p.kind) && after !== sha256);
  requireMatch(typeof p.created_at === 'string' && p.created_at.length === 24 && new Date(p.created_at).toISOString() === p.created_at);
  const age = Date.now() - Date.parse(p.created_at);
  requireMatch(age >= 0 && age <= 30 * 24 * 60 * 60 * 1000);
  requireMatch(typeof p.input_digest === 'string' && /^[a-f0-9]{64}$/.test(p.input_digest));
  const id = 'candidate_' + digest({ schema: PROPOSAL, input_digest: p.input_digest }).slice(0, 32);

  requireMatch(Array.isArray(p.evidence_refs) && p.evidence_refs.length >= 1 && p.evidence_refs.length <= 8);
  const claims = [];
  const evidence = [];
  const seen = new Set();
  for (const { claim_id, evidence_id } of p.evidence_refs) {
    requireMatch(typeof claim_id === 'string' && /^mem_[a-f0-9]{32}$/.test(claim_id));
    requireMatch(typeof evidence_id === 'string' && /^ev_[a-f0-9]{32}$/.test(evidence_id));
    requireMatch(!seen.has(evidence_id) && (!claims.length || claims.at(-1).claim_id < claim_id));
    seen.add(evidence_id);
    claims.push({ ...repository, claim_id });
    evidence.push({ ...repository, claim_id, evidence_id });
  }

  // Reconstruct the closed contract so an upstream shape or authority change fails closed.
  const expected = {
    schema: PROPOSAL, operation: 'propose', kind: p.kind, scope: 'project', plane: 'adaptive_overlay',
    baseline_generation: generation, baseline_hash: sha256, before_hash: sha256,
    after_hash: after, created_at: p.created_at,
    candidate_id: id, proposal_id: id, input_digest: p.input_digest,
    repository_refs: [repository], claim_refs: claims, evidence_refs: evidence, evaluator_refs: [],
    ...DELTAS,
    rollback_requirement: 'restore_exact_baseline', rollback_ref: { generation, sha256 },
    proposer: 'agoragentic-memory', reviewer: null, state: 'candidate_done', adoption_state: 'proposed',
    ...DENIED,
  };
  requireMatch(isDeepStrictEqual(p, { ...expected, candidate_digest: digest(expected) }));
}

/**
 * Prepare a private owner review. Only the serialized proposal comes from the sender.
 * The trusted local host supplies both byte arrays and both independent readers.
 * No state is persisted or adopted. Never treat the result as an execution permit.
 */
export async function reviewMemoryRefinement(proposalJson, host) {
  try {
    const p = readProposal(proposalJson);
    const after = bytesDigest(host.proposedBytes);
    const rollback = bytesDigest(host.rollbackBytes);
    const baseline = binding(await host.readBaseline());
    requireMatch(rollback === baseline.sha256);
    checkProposal(p, baseline, after);

    // Only the Memory reader can check a live claim revision, correction or erasure.
    // Never seed that read with evidence or scope taken from the incoming proposal.
    const fresh = await host.regenerate(baseline);
    requireMatch(isDeepStrictEqual(p, fresh));
    requireMatch(isDeepStrictEqual(baseline, binding(await host.readBaseline())));
    requireMatch(rollback === bytesDigest(host.rollbackBytes) && after === bytesDigest(host.proposedBytes));

    return {
      schema: 'agoragentic.harness.memory-refinement-review.v1',
      status: 'requires_owner_review',
      proposal_id: p.proposal_id,
      candidate_digest: p.candidate_digest,
      kind: p.kind,
      scope: 'project',
      plane: 'adaptive_overlay',
      baseline_generation: baseline.generation,
      baseline_hash: rollback,
      after_hash: after,
      evidence_refs: p.evidence_refs,
      ...DELTAS,
      ...DENIED,
      action_executed: false,
    };
  } catch {
    // Never echo private reader errors, input contents, identifiers or file paths.
    throw new Error('Memory refinement unavailable. Recheck the baseline, bytes and current evidence.');
  }
}
