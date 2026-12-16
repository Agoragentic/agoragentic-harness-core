import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

// Check a local context snapshot, never a provider, URL, or supplied absolute root.
const REQUIRED = {
  'micro-ecf': ['context-packet', 'source-map', 'policy-summary', 'deployment-preview'],
  'ecf-core': ['context-packet', 'source-map', 'policy-summary', 'evidence-units',
    'context-evidence-units', 'retrieval-plan', 'agent-os-import'],
};
const digestOf = value => typeof value === 'string' ? value.replace(/^sha256:/, '') : '';
const MAX_SOURCES = 500;
const MAX_BYTES = 32 * 1024 * 1024;

async function localFile(root, name, budget) {
  const parts = name.split('/');
  if (parts.some(p => !p || p.startsWith('.') || /[:\\\0]/.test(p))) return 'unknown';
  let file = root;
  try {
    for (const part of parts) {
      file = path.join(file, part);
      if ((await fs.lstat(file)).isSymbolicLink()) return 'unknown';
    }
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || stat.size > budget.left) return 'unknown';
    budget.left -= stat.size;
    return createHash('sha256').update(await fs.readFile(file)).digest('hex');
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'unknown';
  }
}

export async function validateSnapshot(root, source, documents) {
  const core = source === 'ecf-core';
  let checked = 0;
  const verdict = (status, reason) => ({
    scope: 'local_context_sources', status, ready: status === 'verified',
    reason, checked_sources: checked, checked_at: new Date().toISOString(),
  });
  for (const [name, doc] of documents) {
    const expected = name === 'harness-export' ? 'agoragentic.agent-os.harness.v1'
      : (core ? 'ecf-core.' : 'agoragentic.micro-ecf.') + name + '.v1';
    if (doc?.[core ? 'schema_version' : 'schema'] !== expected) return verdict('invalid', 'schema_mismatch');
  }
  if (REQUIRED[source].some(k => !documents.has(k))) return verdict('incomplete', 'missing_artifacts');
  const packet = documents.get('context-packet');
  const map = documents.get('source-map');
  if (!packet.packet_id || !Array.isArray(packet.sources) || !Array.isArray(map.sources)) {
    return verdict('invalid', 'invalid_context_shape');
  }
  if (!packet.sources.length) return verdict('incomplete', 'no_sources');
  if (packet.sources.length > MAX_SOURCES) return verdict('unknown', 'source_limit');
  if (core) {
    const handoff = documents.get('agent-os-import');
    if (handoff.import_mode !== 'preview_only' || handoff.live_deploy_allowed !== false) {
      return verdict('invalid', 'invalid_preview');
    }
    for (const name of ['evidence-units', 'context-evidence-units']) {
      const evidence = documents.get(name);
      if (!Array.isArray(evidence.units) || evidence.units.length !== evidence.unit_count) {
        return verdict('invalid', 'invalid_evidence');
      }
    }
  } else if (!Array.isArray(documents.get('policy-summary').allowed_context) ||
             !documents.get('deployment-preview').target?.runtime_lane) {
    return verdict('invalid', 'invalid_preview');
  }

  const byId = new Map();
  for (const entry of map.sources) {
    if (core && entry?.classification === 'blocked') continue;
    if (typeof entry?.id !== 'string' || !entry.id || byId.has(entry.id) ||
        typeof entry.path !== 'string' || !entry.path || !/^[a-f0-9]{64}$/.test(digestOf(entry.hash))) {
      return verdict('invalid', 'invalid_source_map');
    }
    byId.set(entry.id, entry);
  }
  const seen = new Set();
  const physical = new Map();
  const sections = [];
  for (const item of packet.sources) {
    const ref = byId.get(item?.id);
    if (!ref || seen.has(item.id) || ref.path !== item.path || ref.hash !== item.hash ||
        (core && ref.classification !== 'allowed')) return verdict('invalid', 'packet_map_mismatch');
    seen.add(item.id);
    if (core && ref.type === 'markdown_section') {
      sections.push(ref);
    } else {
      if (physical.has(ref.path)) return verdict('invalid', 'duplicate_source_path');
      physical.set(ref.path, digestOf(ref.hash));
    }
  }
  if (seen.size !== byId.size) return verdict('incomplete', 'partial_source_map');
  // Section hashes describe extracted text. Verify the underlying whole document.
  for (const ref of sections) {
    const parent = ref.provenance?.parent_path;
    if (!physical.has(parent) || !ref.path.startsWith(parent + '#')) return verdict('unknown', 'unbound_section');
  }
  const budget = { left: MAX_BYTES };
  for (const [name, expected] of physical) {
    const current = await localFile(root, name, budget);
    if (current === 'unknown') return verdict('unknown', 'source_unavailable');
    if (current === 'missing') return verdict('stale', 'source_missing');
    checked++;
    if (current !== expected) return verdict('stale', 'source_changed');
  }
  return verdict('verified', 'local_source_hashes_match');
}
