#!/usr/bin/env node
// Workflow rules actionlint does not know about. Run in quality-check:
//   node tools/ci/check-workflows.mjs
// Rule: `secrets: inherit` only for a reusable workflow in this repo (`uses: ./...`). It hands every
// secret the caller can read to the callee, so never to third-party code.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Line-based on purpose (no YAML dependency): a job starts at a 2-space-indented key, and its
// `uses:` / `secrets: inherit` are 4-space-indented keys under it.
export const checkInherit = (text, file = 'workflow') => {
  const errors = [];
  let job = null;
  let uses = null;
  let inheritLine = 0;
  const close = () => {
    if (job && inheritLine && !uses?.startsWith('./'))
      errors.push(`${file}:${inheritLine}: job "${job}" passes secrets: inherit to ${uses ?? 'no reusable workflow'}; only local ./ workflows may inherit secrets`);
  };
  text.split('\n').forEach((line, i) => {
    const jobStart = /^ {2}([\w-]+):\s*$/.exec(line);
    if (jobStart || /^\S/.test(line)) {
      close();
      job = jobStart?.[1] ?? null;
      uses = null;
      inheritLine = 0;
      return;
    }
    const u = /^ {4}uses:\s*['"]?([^'"\s#]+)/.exec(line);
    if (u) uses = u[1];
    if (/^ {4}secrets:\s*inherit\b/.test(line)) inheritLine = i + 1;
  });
  close();
  return errors;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = '.github/workflows';
  const errors = readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) => checkInherit(readFileSync(join(dir, f), 'utf8'), join(dir, f)));
  errors.forEach((e) => console.error(e));
  if (errors.length) process.exit(1);
  console.log('workflow rules ok');
}
