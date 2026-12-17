import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInherit } from './check-workflows.mjs';

const wf = (job) => `name: x\non: push\njobs:\n${job}`;

test('checkInherit', () => {
  // local reusable workflow: allowed
  assert.deepEqual(checkInherit(wf('  a:\n    uses: ./.github/workflows/_x.yml\n    secrets: inherit\n')), []);
  // order does not matter
  assert.deepEqual(checkInherit(wf('  a:\n    secrets: inherit\n    uses: ./.github/workflows/_x.yml\n')), []);
  // third-party reusable workflow: rejected
  assert.equal(checkInherit(wf('  a:\n    uses: some-org/repo/.github/workflows/x.yml@v1\n    secrets: inherit\n')).length, 1);
  // explicit secrets to third party: not this rule's business
  assert.deepEqual(checkInherit(wf('  a:\n    uses: some-org/r/.github/workflows/x.yml@v1\n    secrets:\n      K: ${{ secrets.K }}\n')), []);
  // one bad job among good ones is reported with its name
  const two = wf('  ok:\n    uses: ./a.yml\n    secrets: inherit\n  bad:\n    uses: o/r/.github/workflows/b.yml@main\n    secrets: inherit\n');
  assert.match(checkInherit(two).join(), /job "bad"/);
});
