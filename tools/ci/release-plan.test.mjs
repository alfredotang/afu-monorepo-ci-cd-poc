import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bumpOf, diffRef, forcePathsOf, nextStaging, parseTag, pickStaging } from './release-plan.mjs';

const t = parseTag;

test('bumpOf', () => {
  assert.equal(bumpOf(['fix: a', 'chore: b']), 'patch');
  assert.equal(bumpOf(['fix: a', 'feat(ui): b']), 'minor');
  assert.equal(bumpOf(['feat!: drop api']), 'major');
  assert.equal(bumpOf(['fix: a\n\nBREAKING CHANGE: x']), 'major');
});

test('nextStaging', () => {
  // first ever build
  assert.deepEqual(nextStaging({ prod: null, stg: null, kind: 'minor' }), { base: [1, 0, 0], n: 1 });
  assert.deepEqual(nextStaging({ prod: null, stg: t('a/v1.0.0-staging2'), kind: 'minor' }), { base: [1, 0, 0], n: 3 });
  // just released -> new round
  assert.deepEqual(nextStaging({ prod: t('a/v1.2.0'), stg: t('a/v1.2.0-staging3'), kind: 'patch' }), { base: [1, 2, 1], n: 1 });
  // same round
  assert.deepEqual(nextStaging({ prod: t('a/v1.2.0'), stg: t('a/v1.2.1-staging1'), kind: 'patch' }), { base: [1, 2, 1], n: 2 });
  // feat merged mid-round raises the base and restarts N (known issue #1 in the research doc)
  assert.deepEqual(nextStaging({ prod: t('a/v1.2.0'), stg: t('a/v1.2.1-staging1'), kind: 'minor' }), { base: [1, 3, 0], n: 1 });
  // never lowers an existing round
  assert.deepEqual(nextStaging({ prod: t('a/v1.2.0'), stg: t('a/v1.3.0-staging2'), kind: 'patch' }), { base: [1, 3, 0], n: 3 });
});

test('diffRef', () => {
  assert.equal(diffRef({ prod: null, stg: null }), null);
  assert.equal(diffRef({ prod: null, stg: t('a/v1.0.0-staging2') }).tag, 'a/v1.0.0-staging2');
  // open round: diff against the latest staging build
  assert.equal(diffRef({ prod: t('a/v1.0.0'), stg: t('a/v1.0.1-staging3') }).tag, 'a/v1.0.1-staging3');
  // released staging1 while staging2/3 exist: diff against prod so staging2/3 changes get a new round
  assert.equal(diffRef({ prod: t('a/v1.0.1'), stg: t('a/v1.0.1-staging3') }).tag, 'a/v1.0.1');
});

test('forcePathsOf', () => {
  assert.ok(forcePathsOf('user-portal').includes('docker-bake.hcl'));
  assert.throws(() => forcePathsOf('new-app'), /no FORCE_PATHS entry/);
});

test('pickStaging', () => {
  const tags = ['a/v1.4.0-staging1', 'a/v1.4.0-staging3', 'a/v1.4.0-staging2', 'a/v1.5.0-staging1'].map(t);
  const pick = (v, n) => pickStaging([...tags], v, n)?.tag ?? null;
  assert.equal(pick('', ''), 'a/v1.5.0-staging1'); // latest overall
  assert.equal(pick('v1.4.0', ''), 'a/v1.4.0-staging3'); // latest of that version
  assert.equal(pick('1.4.0', '1'), 'a/v1.4.0-staging1'); // exact build, v optional
  assert.equal(pick('v1.4.0-staging2', ''), 'a/v1.4.0-staging2'); // full tag still works
  assert.equal(pick('v1.6.0', ''), null);
  assert.throws(() => pickStaging(tags, '', '2'), /needs a version/);
  assert.throws(() => pickStaging(tags, 'nope', ''), /bad version/);
});
