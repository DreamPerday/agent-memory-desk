import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { stripTypeScriptTypes } from 'node:module';

const source = await readFile(new URL('../src/lib/dsh-api.ts', import.meta.url), 'utf8');
const compiled = stripTypeScriptTypes(source, { mode: 'strip' });
const { autoWikiStatus, identityMatches, pipelineState } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const catalog = { user: { id: 'official-user-1', name: 'Same display name' } };

test('connection identity requires the exact official ID, not a matching display name', () => {
  assert.equal(identityMatches('official-user-1', 'default', catalog), true);
  assert.equal(identityMatches('Same display name', 'default', catalog), false);
  assert.equal(identityMatches('official-user-2', 'default', catalog), false);
  assert.equal(identityMatches('', 'default', catalog), false);
  assert.equal(identityMatches('official-user-1', 'default', null), false);
});

test('local alias account cannot connect from a different official instance', () => {
  assert.equal(identityMatches('official-user-1', 'other-instance', catalog), false);
});

test('legacy raw archive counters never imply Memory or Skill success', () => {
  const binding = { enabled: true, status: { phase: 'idle', confirmed: 800, pending: false, lastSync: new Date().toISOString() } };
  assert.equal(pipelineState(binding, 'raw'), 'unknown');
  assert.equal(pipelineState(binding, 'memory'), 'unknown');
  assert.equal(pipelineState(binding, 'skill'), 'unknown');
});

test('explicit pipeline states remain independent', () => {
  const binding = { enabled: true, status: { pipelines: {
    raw: { state: 'succeeded' }, memory: { state: 'running' }, skill: { state: 'failed' },
  } } };
  assert.equal(pipelineState(binding, 'raw'), 'succeeded');
  assert.equal(pipelineState(binding, 'memory'), 'running');
  assert.equal(pipelineState(binding, 'skill'), 'failed');
  binding.status.pipelines.skill.state = 'not-enabled';
  assert.equal(pipelineState(binding, 'skill'), 'not-enabled');
  binding.status.pipelines.skill.state = 'queued';
  assert.equal(pipelineState(binding, 'skill'), 'queued');
});

test('revoked connections do not show stale active pipeline success', () => {
  assert.equal(pipelineState({ enabled: false, status: { pipelines: { skill: { state: 'succeeded' } } } }, 'skill'), 'not-enabled');
  assert.equal(pipelineState(undefined, 'raw'), 'not-enabled');
});

test('automatic Wiki status matches the enabled binding and safely maps errors', () => {
  const binding = { id: 'b1', enabled: true };
  const snapshot = { autoWiki: [{ bindingId: 'b2', state: 'ready', error: null }, { bindingId: 'b1', state: 'attention', error: 'TEAM_SHARED_UNSAFE' }] };
  assert.deepEqual(autoWikiStatus(snapshot, binding), { state: 'attention', error: 'team' });
  snapshot.autoWiki[1].error = 'RAW_CONFLICT';
  assert.equal(autoWikiStatus(snapshot, binding).error, 'conflict');
  snapshot.autoWiki[1].error = 'secret service detail';
  assert.equal(autoWikiStatus(snapshot, binding).error, 'other');
  snapshot.autoWiki[1].state = 'unexpected';
  assert.equal(autoWikiStatus(snapshot, binding).state, 'unknown');
  assert.equal(autoWikiStatus(snapshot, { id: 'missing', enabled: true }).state, 'unavailable');
  assert.equal(autoWikiStatus(snapshot, { ...binding, enabled: false }).state, 'unavailable');
  assert.equal(autoWikiStatus({}, binding).state, 'unavailable');
  for (const state of ['new', 'waiting', 'generating', 'ready', 'unknown', 'generation_failed', 'generation_unconfirmed', 'attention']) {
    snapshot.autoWiki[1].state = state;
    assert.equal(autoWikiStatus(snapshot, binding).state, state);
  }
});

test('unrecognized pipeline reports fail closed to not reported', () => {
  assert.equal(pipelineState({ enabled: true, status: { pipelines: { skill: { state: 'accepted' } } } }, 'skill'), 'unknown');
  assert.equal(pipelineState({ enabled: true, status: { pending: true } }, 'raw'), 'queued');
  assert.equal(pipelineState({ enabled: true, status: { error: 'rejected' } }, 'raw'), 'failed');
});
