import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bumpOf, nextStaging, parseTag } from './release-plan.mjs';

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
