#!/usr/bin/env node
// Version + affected planning for the trunk-based release flow (see docs/ci-cd-flow.md).
//   node tools/ci/release-plan.mjs staging                 -> JSON [{ app, base, tag }] for affected apps
//   node tools/ci/release-plan.mjs latest <app>                -> JSON { version, staging, stagingTag } to release
//   node tools/ci/release-plan.mjs prepare <app> [version] [n] -> JSON { base, stagingTag, sha, prev, notes }
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Root files that affect every app's build output.
const GLOBAL_PATHS = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'nx.json', 'tsconfig.base.json'];
// Paths no nx project owns that still change an app's image, so nx affected can't see them.
// A diff on any of them since the app's last tag forces a build. pnpm-workspace.yaml is listed
// because nx ignores it; the lockfile so the rule holds even if nx stops treating it as global.
// .github/workflows is listed because GitHub refuses to create a tag (deploy key) or a release
// target (GITHUB_TOKEN) on a commit whose workflow files differ from main: a workflow change must
// produce a fresh staging build, or the latest one can no longer be released.
// Every app must have an entry: a new app without one fails the plan instead of silently
// skipping docker changes.
const WORKFLOWS = '.github/workflows';
const IMAGE_PATHS = ['docker/app.dockerfile', 'docker-bake.hcl', '.dockerignore'];
const FORCE_PATHS = {
  'user-portal': [...IMAGE_PATHS, 'pnpm-lock.yaml', 'pnpm-workspace.yaml', WORKFLOWS],
  'supervisor-portal': [...IMAGE_PATHS, 'pnpm-lock.yaml', 'pnpm-workspace.yaml', WORKFLOWS],
};

export const forcePathsOf = (app) => {
  const paths = FORCE_PATHS[app];
  if (!paths) throw new Error(`no FORCE_PATHS entry for app ${app} in tools/ci/release-plan.mjs`);
  return paths;
};

const TAG_RE = /^(.+)\/v(\d+)\.(\d+)\.(\d+)(?:-staging(\d+))?$/;

export const parseTag = (tag) => {
  const m = TAG_RE.exec(tag);
  if (!m) return null;
  return { tag, app: m[1], base: [+m[2], +m[3], +m[4]], n: m[5] ? +m[5] : null };
};

const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const fmt = (v) => `v${v.join('.')}`;

export const bumpOf = (messages) => {
  if (messages.some((m) => /BREAKING CHANGE/.test(m) || /^\w+(\(.*\))?!:/.test(m))) return 'major';
  if (messages.some((m) => /^feat(\(.*\))?:/.test(m))) return 'minor';
  return 'patch';
};

const bump = ([x, y, z], kind) =>
  kind === 'major' ? [x + 1, 0, 0] : kind === 'minor' ? [x, y + 1, 0] : [x, y, z + 1];

// Base is recomputed on every build so a feat merged mid-round still raises the version.
export const nextStaging = ({ prod, stg, kind }) => {
  const candidate = prod ? bump(prod.base, kind) : [1, 0, 0];
  if (stg && (!prod || cmp(stg.base, prod.base) > 0)) {
    const base = cmp(candidate, stg.base) > 0 ? candidate : stg.base;
    return { base, n: cmp(base, stg.base) === 0 ? stg.n + 1 : 1 };
  }
  return { base: candidate, n: 1 };
};

// What HEAD is diffed against to decide whether an app needs a new staging build.
// Open round: the latest staging build, so superseded runs never drop changes.
// Closed round (released): the prod tag, so staging builds newer than what was released
// (e.g. staging2/3 after releasing staging1) still get a new round.
export const diffRef = ({ prod, stg }) =>
  stg && (!prod || cmp(stg.base, prod.base) > 0) ? stg : prod;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const nx = (...args) => execFileSync('pnpm', ['exec', 'nx', ...args], { encoding: 'utf8' }).trim();

const appTags = (app) =>
  git('tag', '-l', `${app}/v*`).split('\n').filter(Boolean).map(parseTag).filter((t) => t && t.app === app);

const latest = (tags) =>
  tags.sort((a, b) => cmp(b.base, a.base) || (b.n ?? 0) - (a.n ?? 0))[0] ?? null;

const latestProd = (app) => latest(appTags(app).filter((t) => t.n === null));
const latestStagingAll = (app) => appTags(app).filter((t) => t.n !== null);
const latestStaging = (app) => latest(latestStagingAll(app));

const readGraph = () => {
  const file = join(mkdtempSync(join(tmpdir(), 'nx-graph-')), 'graph.json');
  nx('graph', `--file=${file}`);
  return JSON.parse(readFileSync(file, 'utf8')).graph;
};

// App root + roots of every project it depends on (transitively) + global files + force paths.
const pathsOf = (graph, app) => {
  const seen = new Set([app]);
  const queue = [app];
  while (queue.length) {
    for (const d of graph.dependencies[queue.shift()] ?? []) {
      if (graph.nodes[d.target] && !seen.has(d.target)) {
        seen.add(d.target);
        queue.push(d.target);
      }
    }
  }
  return [...new Set([...[...seen].map((p) => graph.nodes[p].data.root), ...GLOBAL_PATHS, ...forcePathsOf(app)])];
};

const commitMessages = (range, paths) =>
  git('log', '--no-merges', '--format=%B%x00', ...(range ? [range] : ['-n', '30']), '--', ...paths)
    .split('\0').map((s) => s.trim()).filter(Boolean);

const changed = (base, paths) => {
  try {
    execFileSync('git', ['diff', '--quiet', base, 'HEAD', '--', ...paths]);
    return false;
  } catch (e) {
    if (e.status === 1) return true;
    throw e;
  }
};

// nx affected since the tag, or any force path changed since the tag.
const isAffected = (app, base) =>
  JSON.parse(nx('show', 'projects', '--affected', `--base=${base}`, '--head=HEAD', '--type=app', '--json')).includes(app) ||
  changed(base, forcePathsOf(app));

const planStaging = () => {
  const graph = readGraph();
  const apps = Object.values(graph.nodes).filter((n) => n.type === 'app').map((n) => n.name).sort();
  const out = [];
  for (const app of apps) {
    forcePathsOf(app);
    const prod = latestProd(app);
    const stg = latestStaging(app);
    const ref = diffRef({ prod, stg });
    if (ref && !isAffected(app, ref.tag)) continue;
    const kind = bumpOf(commitMessages(prod ? `${prod.tag}..HEAD` : null, pathsOf(graph, app)));
    const { base, n } = nextStaging({ prod, stg, kind });
    out.push({ app, base: fmt(base), tag: `${app}/${fmt(base)}-staging${n}` });
  }
  return out;
};

// Which staging build to release. version = 'v1.4.0' (or a full 'v1.4.0-staging2'), n = staging
// number; both empty = the latest staging build, version alone = its latest staging build.
export const pickStaging = (stagingTags, version, n) => {
  const v = version ? parseTag(`x/${version.startsWith('v') ? version : `v${version}`}`) : null;
  if (version && !v) throw new Error(`bad version: ${version}`);
  if (n && !v) throw new Error('staging number needs a version');
  const want = n ? +n : v?.n;
  return latest(stagingTags.filter((t) => (!v || cmp(t.base, v.base) === 0) && (!want || t.n === want)));
};

// The latest staging build, if it is newer than prod. Used by .github-disabled/release-latest.yml (kept for rollback).
const planLatest = (app) => {
  const stg = latestStaging(app);
  const prod = latestProd(app);
  if (!stg) throw new Error(`no staging build for ${app}`);
  if (prod && cmp(stg.base, prod.base) <= 0) throw new Error(`nothing to release: ${app} latest staging ${stg.tag} is already prod ${prod.tag}`);
  return { version: fmt(stg.base), staging: stg.n, stagingTag: stg.tag };
};

const planPrepare = (app, version, n) => {
  const stg = pickStaging(latestStagingAll(app), version, n);
  if (!stg) throw new Error(`no staging tag for ${app}: ${version || '(latest)'}${n ? `-staging${n}` : ''}`);
  const sha = git('rev-list', '-n', '1', stg.tag); // fails if the tag does not exist
  const prod = latestProd(app);
  // Not an error: the run ends green with a notice instead of a red X that looks broken.
  if (prod && cmp(stg.base, prod.base) <= 0) return { nothing: `nothing to release: ${stg.tag} is not newer than prod ${prod.tag}` };
  // Fail before anything is pushed: promote could tag the image but not the commit.
  if (changed(sha, [WORKFLOWS]))
    throw new Error(`${stg.tag} was built before a workflow change, so GitHub refuses to tag it. Run Deploy staging to get a new build, then release that`);
  // Changelog = only commits that touch this app, its deps or global files (same scope as the bump).
  const range = prod ? `${prod.tag}..${sha}` : sha;
  const notes = git('log', '--no-merges', '--format=- %s (%h)', range, '--', ...pathsOf(readGraph(), app));
  return { base: fmt(stg.base), stagingTag: stg.tag, sha, prev: prod?.tag ?? '', notes };
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, app, version, n] = process.argv.slice(2);
  const plans = { staging: () => planStaging(), latest: () => planLatest(app), prepare: () => planPrepare(app, version, n) };
  const result = plans[cmd]?.();
  if (!result) {
    console.error('usage: release-plan.mjs staging | latest <app> | prepare <app> [version] [n]');
    process.exit(2);
  }
  console.log(JSON.stringify(result));
}
