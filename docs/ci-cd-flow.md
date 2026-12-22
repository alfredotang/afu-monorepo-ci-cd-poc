# CI/CD Flow (trunk-based + approved Release)

POC of the flow proposed in the research note
`zen-notes/GMI/Research/2026-12-15-github-migration-gitflow-and-release-strategy.md` (Part C).

- One long-lived branch: `main`. No `dev` / `staging` branches.
- Merge to `main` → affected apps build once → staging.
- Prod = an approved staging image, promoted **by digest**, never rebuilt.
- Each app has its own semver tags.

| Real setup (research note) | This POC |
| --- | --- |
| GAR (`us-central1-docker.pkg.dev/...`) | GHCR `ghcr.io/alfredotang/afu-monorepo-ci-cd-poc/<app>` |
| Separate staging / prod GCP SA via WIF | Same `GITHUB_TOKEN` for images; only the approval gate is real |
| GitOps bump in `k8s-fe-deployment` + ArgoCD | Simulated: printed in the job summary |
| 4 apps (portals + BFFs) | `user-portal`, `supervisor-portal` |

## Workspace

```mermaid
flowchart LR
  UP["apps/user-portal"] --> SU["packages/shared-utils"]
  UP --> UK["packages/ui-kit"]
  SP["apps/supervisor-portal"] --> SU
```

| Change in | Affected apps |
| --- | --- |
| `packages/ui-kit` | user-portal |
| `packages/shared-utils` | user-portal, supervisor-portal |
| `apps/<app>` | that app |
| `docker/app.dockerfile`, `docker-bake.hcl`, `.dockerignore`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.github/workflows/` | all apps (force paths, see below) |
| `nx.json` | all apps |
| `package.json`, `pnpm-lock.yaml`, `tsconfig.base.json` | only projects that use the changed dependency / path (Nx decides) |
| `docs/`, `*.md` | none |

Dependencies come from TS imports (`@poc/*` paths in `tsconfig.base.json`), detected by `@nx/js`.

### Force paths

Some files change an app's image but belong to no Nx project, so `nx affected` never reports
them: the Dockerfile, `docker-bake.hcl`, `.dockerignore`, and `pnpm-workspace.yaml` (Nx ignores
it). `.github/workflows/` is listed too, for a different reason: GitHub refuses to tag a commit whose
workflow files differ from `main` (see the finding below), so after a workflow change every app
needs a fresh staging build to stay releasable. `FORCE_PATHS` in `tools/ci/release-plan.mjs` lists them per app, the same idea as
`<PROJECT>_EXTRA_PATHS` in frontend-yorozuya. An app is built when **either** check is true:

1. `nx show projects --affected --base=<tag>` includes it, or
2. `git diff <tag> HEAD -- <its force paths>` is not empty.

Every app must have a `FORCE_PATHS` entry; a new app without one fails the plan instead of
silently ignoring Docker changes. Force paths also count toward the version bump.

## Images (`docker-bake.hcl`)

Image definitions live in `docker-bake.hcl`, one target per app (a `matrix` over the app names), built by `_build-image.yml`.
CI builds the app with Nx first, then runs:

```sh
VERSION=v1.3.0-staging2 REGISTRY=ghcr.io/<owner>/<repo> docker buildx bake user-portal --push
```

The digest comes from bake's `--metadata-file`. A new app is added to the `matrix` list.
`quality-check` runs `docker buildx bake --print` so a broken HCL fails on the PR.

## Overview

```mermaid
flowchart TD
  feat["feature branch"] -->|"PR (squash)<br/>required check: quality-check"| main["main"]
  main --> plan["deploy.yml: detect<br/>nx affected vs each project's own tag<br/>compute next version"]
  plan --> build["build-{project}<br/>nx build → docker push GHCR"]
  build --> stgtag["staging-deploy-{project}<br/>git tag app/vX.Y.Z-stagingN<br/>(only after push succeeded)"]
  stgtag -.->|QA verifies on staging| rel["release.yml (manual, app only)<br/>latest staging build"]
  rel --> prep["prepare (no prod access)<br/>lock tag + sha + digest<br/>draft GitHub Release"]
  prep --> gate{"environment: production<br/>required reviewer"}
  gate -->|approve| promote["promote<br/>imagetools create :vX.Y.Z from digest<br/>git tag app/vX.Y.Z<br/>publish Release"]
  gate -->|reject| cleanup["cleanup<br/>delete draft"]
  promote --> refresh["refresh-staging<br/>re-run deploy.yml"]
  refresh -.-> plan
```

## Workflows

| File | Trigger | Does |
| --- | --- | --- |
| `.github/workflows/ci.yml` | PR to `main` | `quality-check`: unit tests of `tools/ci`, actionlint, workflow rules (`check-workflows.mjs`), bake HCL check, `nx affected -t build` vs PR base |
| `.github/workflows/deploy.yml` | push `main`, `workflow_dispatch` | `detect` → `build-<project>` → `staging-deploy-<project>` |
| `.github/workflows/_build-image.yml` | `workflow_call` | nx build + bake + push to GHCR; outputs image + digest. No environment |
| `.github/workflows/_staging-deploy.yml` | `workflow_call` | `environment: staging`: push the staging tag with `TAG_PUSH_KEY`, GitOps (simulated) |
| `.github/workflows/release.yml` | `workflow_dispatch` (app) | latest staging build: `prepare` → `promote` (approval) → `refresh-staging`, or `cleanup` on reject/fail |

### Staging (`deploy.yml`)

Same shape as frontend-yorozuya's GitLab pipeline (`detect:affected` → `build:<p>` →
`tot-deploy:<p>`, tot = staging): one job decides for every project, then each project runs its
own jobs. A project that is not affected shows as skipped in the run graph.

```mermaid
flowchart LR
  subgraph detect["detect"]
    direction TB
    da["detect<br/>nx affected + FORCE_PATHS<br/>vs each project's own tag"]
  end
  subgraph build["build"]
    direction TB
    bup["build-user-portal<br/>_build-image.yml"]
    bsp["build-supervisor-portal<br/>_build-image.yml"]
    bx["build-{next project}<br/>its own way"]
  end
  subgraph deploy["staging deploy"]
    direction TB
    dup["staging-deploy-user-portal<br/>_staging-deploy.yml"]
    dsp["staging-deploy-supervisor-portal<br/>_staging-deploy.yml"]
    dx["deploy-{next project}<br/>may skip staging / version tags"]
  end
  da -->|"user-portal={tag}"| bup --> dup
  da -->|"supervisor-portal={tag}"| bsp --> dsp
  da -.->|future| bx -.-> dx
```

| Stage | Job | Permissions | Does |
| --- | --- | --- | --- |
| detect | `detect` | `contents: read` | `release-plan.mjs staging`; one output per project = tag to build, empty = skip |
| build | `build-<p>` → `_build-image.yml` | `packages: write` | `nx build <p>`, `docker buildx bake <p> --push`; outputs image + digest |
| staging deploy | `staging-deploy-<p>` → `_staging-deploy.yml` | `environment: staging` (holds `TAG_PUSH_KEY`) | `git tag <p>/vX.Y.Z-stagingN` + push, GitOps (simulated) |

Splitting build from deploy keeps the tag key out of the build: only the deploy job, after the
image push succeeded, can create a version tag.

```mermaid
sequenceDiagram
  participant M as main
  participant D as detect
  participant B as build-{p}
  participant R as GHCR
  participant S as staging-deploy-{p}
  M->>D: push
  D->>D: per project: ref = latest staging tag (open round) or prod tag (just released)
  D->>D: nx affected --base=ref, or FORCE_PATHS changed since ref
  D->>D: bump from commits in prod..HEAD touching project + deps
  D-->>B: output {p}={p}/vX.Y.Z-stagingN (empty → build and deploy skipped)
  B->>B: nx build {p}
  B->>R: docker buildx bake {p} --push
  R-->>B: digest
  B-->>S: image + digest
  S->>M: git tag {p}/vX.Y.Z-stagingN (deploy key)
  S->>S: GitOps bump (simulated)
```

Concurrency `deploy-staging`: one running + one pending; a newer push replaces the pending one.
Nothing is lost because `detect` diffs against each project's own **tag**, not `github.event.before`.

### Adding a project

```mermaid
flowchart TD
  new["new project"] --> force["FORCE_PATHS entry<br/>tools/ci/release-plan.mjs<br/>(plan fails without one)"]
  force --> out["detect output<br/>{p}: steps.detect.outputs.{p}"]
  out --> kind{"how is it shipped?"}
  kind -->|"container image,<br/>versioned"| img["bake target in docker-bake.hcl<br/>build-{p} uses _build-image.yml<br/>staging-deploy-{p} uses _staging-deploy.yml<br/>with secrets: inherit<br/>add {p} to the app options of release.yml"]
  kind -->|"anything else<br/>(storybook, library, ...)"| own["own build-{p} / deploy-{p} jobs<br/>gated on needs.detect.outputs.{p}<br/>own reusable workflow if shared"]
```

### Release (`release.yml`)

```mermaid
sequenceDiagram
  actor QA
  participant Prep as prepare
  participant Gate as env: production
  actor Rev as Reviewer
  participant Pro as promote
  participant GH as GitHub Release
  QA->>Prep: run (app) → latest staging build
  Prep->>Prep: lock staging tag, sha, image digest
  Prep->>GH: draft release with app-scoped notes (no git tag yet)
  Prep->>Gate: promote waits
  Gate->>Rev: notify
  alt approve
    Rev->>Gate: approve
    Gate->>Pro: start
    Pro->>Pro: imagetools create :vX.Y.Z from @digest
    Pro->>GH: create tag app/vX.Y.Z on locked sha
    Pro->>GH: publish release
  else reject
    Rev->>Gate: reject
    Gate-->>GH: cleanup deletes draft
  end
```

The candidate is locked **before** approval, so merges that land while waiting for a reviewer
never ride along to prod (research note C7).

#### After you start a release

| Situation | What happens |
| --- | --- |
| Who can approve | The `prepare` summary lists the `production` reviewers |
| Approved / rejected | GitHub notifies the person who started the run only when it **fails** (default). A reject fails the run, so you hear about it; an approval doesn't. Turn off "Only notify for failed workflows" under Settings → Notifications → Actions to hear about both |
| Latest build already in prod | `prepare` ends green with a `nothing to release` notice; `promote` and `cleanup` are skipped |
| Another Release of the same app is running | The new one queues (`release-<app>`, no cancel). `refresh-staging` waits for the Deploy staging it starts, so the queued one sees the new build |
| Newer build appeared while waiting for approval | The candidate stays locked. Reject, then run Release again |
| Rejected | Red X: GitHub marks rejected deployments as failed. `cleanup` deletes the draft. Skipped jobs show their name template unevaluated |
| Re-run a rejected run | **Re-run all jobs** (new `prepare`) or a new Release. **Re-run failed jobs** reuses the old outputs without a draft, so `promote` stops before tagging |
| Same version promoted twice | Can't: runs of one app are serialized and `prepare` refuses a version that is already prod. If the tag push fails after the image tag, the next Release overwrites `:vX.Y.Z`, then tags |

#### Someone merges while a release is running

Deploy staging and Release use different concurrency groups, so the merge's staging build runs
right away, in parallel. What it does to the release depends on the file it changes:

| Merge lands … | Effect on the running release |
| --- | --- |
| while `promote` waits for approval, app code | None. Prod gets the locked staging build. The merge's build gets the next staging number of the same version (e.g. `v1.0.1-staging2`), which becomes unreleasable once `v1.0.1` is prod. `refresh-staging` then builds HEAD as `v1.0.2-staging1` (or `v1.1.0`), the same as in [Releasing an older staging build](#releasing-an-older-staging-build) |
| while `promote` runs, app code | Same. `promote` only uses the locked tag, sha and digest. The two runs push different tag names, so they never collide |
| before `promote` starts, `.github/workflows/**` | `promote` stops before tagging anything with `built before a workflow change`, and `cleanup` deletes the draft. GitHub would refuse the tag anyway (GH013). The merge rebuilds every app, so release that new build |
| during `promote`'s few seconds, `.github/workflows/**` | Possible but unlikely: the GHCR `:vX.Y.Z` tag is created, then the git tag push fails. Run Release again on the new build; it overwrites `:vX.Y.Z` |

`promote` compares with `origin/main` (fetched when the job starts, after approval), not `HEAD`.
`HEAD` is `main` as it was at dispatch, so a workflow change merged during the wait would slip past
the check and fail later at the tag push.

### Release notes

The approval dialog itself cannot show custom content, so `prepare` writes the changelog to the
run summary, on the same page as **Review deployments**, and uses it as the draft Release body.

It lists only commits between the previous prod tag and the locked commit that touch the app,
its dependencies or the global files: the same scope as the version bump. Releasing
`supervisor-portal` does not list a PR that only changed `user-portal`. A **Full diff** link
compares the two tags.

### Who released what

The Actions run list cannot show it: the run title is fixed before the version is known, and it
names who started the run, not who approved it. So `promote` records it where it can be searched:

```mermaid
flowchart LR
  appr["reviewer approves<br/>Review deployments"] --> pro["promote starts"]
  pro -->|"GET /actions/runs/{id}/approvals"| rec["Approved by @reviewer (comment)<br/>requested by @user · release run link"]
  rec --> body["Release body, above the changelog<br/>Releases page: search the app name"]
  rec --> sum["promote job summary"]
  pro --> env["environment url<br/>Deployments → production entry<br/>links to the Release"]
```

| Want to know | Look at |
| --- | --- |
| Which versions of an app shipped, who approved and who asked | Releases page, search `user-portal` (or `gh release list`); each body starts with `Approved by … · requested by …` |
| Prod deploy history in order | Repo home → **Deployments → production**; each entry links to its Release |
| Whether a release run finished or is stuck | Actions → Release, titled `Release <app>` |

## Versioning

Tags: `<app>/vX.Y.Z-stagingN` (staging build), `<app>/vX.Y.Z` (prod).
Logic: `tools/ci/release-plan.mjs`, tests in `tools/ci/release-plan.test.mjs`.

Bump, from commit messages in `<app>/<prod>..HEAD` (or last 30 commits) touching the app, its deps, root config or its force paths:

| Commit | Bump |
| --- | --- |
| `type!:` or `BREAKING CHANGE` | major |
| `feat:` / `feat(scope):` | minor |
| anything else | patch |

Next staging tag, recomputed on **every** build (fixes known issue #1 in the note):

| State | Next |
| --- | --- |
| no prod tag | `v1.0.0-stagingN` |
| latest staging base == prod (just released) | `bump(prod)-staging1` |
| latest staging base > prod, `bump(prod)` not higher | same base, N+1 |
| latest staging base > prod, `bump(prod)` higher (a `feat` landed mid-round) | `bump(prod)-staging1` |

Whether an app needs a build at all is decided by `nx affected` (plus [force paths](#force-paths)) against a reference **tag** (`diffRef`), never against the previous commit:

| Round | HEAD is diffed against | Why |
| --- | --- | --- |
| open (latest staging base > prod) | latest staging tag | superseded pending runs never drop changes |
| closed (just released) | prod tag | builds newer than the released one still count as unreleased |

### Fix first, feat later

The base is recomputed on every build from **all** commits since the last prod tag, so the highest bump wins:

```mermaid
flowchart LR
  p["v1.0.0 (prod)"] --> a["fix → v1.0.1-staging1"] --> b["fix → v1.0.1-staging2"] --> c["feat → v1.1.0-staging1"] --> d["fix → v1.1.0-staging2"]
```

A later `fix` never lowers it again: the round stays `v1.1.0`. Seen for real in this repo: user-portal `v1.0.1-staging1` → `v1.1.0-staging1` (PR #6).

### Releasing an older staging build

Example: staging is at `v1.0.1-staging3`, but QA approved only `v1.0.1-staging1`.

```mermaid
gitGraph TB:
  commit id: "fix A" tag: "v1.0.1-staging1 + prod v1.0.1"
  commit id: "fix B" tag: "v1.0.1-staging2"
  commit id: "fix C (HEAD)" type: HIGHLIGHT tag: "v1.0.1-staging3, then v1.0.2-staging1 (B + C)"
```

1. Release staging1 (possible only while it was the latest build, or with the manual workflow restored from `.github-disabled/`). The prod tag `v1.0.1` goes on staging1's commit and image.
2. `staging2` / `staging3` can no longer be released, because their base `v1.0.1` is not newer than prod. Their names are misleading: the code in them is **not** in `v1.0.1`.
3. `refresh-staging` re-runs `deploy.yml`. The round is closed, so `detect` diffs HEAD against the prod tag, sees B + C, and builds `v1.0.2-staging1` (or `v1.1.0` if B/C has a `feat`) from HEAD.
4. QA verifies `v1.0.2-staging1` and releases it as usual.

`refresh-staging` adds no commit: it builds the same HEAD again, so the fix C commit carries both `v1.0.1-staging3` and `v1.0.2-staging1`. Before this fix, B + C stayed stuck until the next PR touched the app.

```mermaid
flowchart LR
  p["v1.2.0 (prod)"] --> a["fix → v1.2.1-staging1"] --> b["fix → v1.2.1-staging2"] --> c["feat → v1.3.0-staging1"] ==>|release| r["v1.3.0 (prod)"] --> d["fix → v1.3.1-staging1"]
```

The repo is squash-merge only with PR title as commit message, so one PR = one commit = one bump vote.

## Repo settings

| Setting | Value |
| --- | --- |
| Merge | squash only, PR title + body, delete branch on merge |
| Ruleset `main` | PR required, required check `quality-check`, no force push / deletion |
| Ruleset tags `*/v*` | create / update / delete only by deploy key `ci-tag-pusher` |
| Environment `staging` | branch `main` only, secret `TAG_PUSH_KEY` |
| Environment `production` | required reviewer (repo owner), branch `main` only, secret `TAG_PUSH_KEY` |

Details: [repo-settings.md](./repo-settings.md), [environment-and-tag-protection.md](./environment-and-tag-protection.md).

Playground mode: anyone with write access can merge and start a release, but promoting needs a `production` reviewer. `prevent_self_review` is off, so a reviewer may approve their own release.
For a real team, turn self-review prevention on (research note B6 #2).

## How to test

| Scenario | Do | Expect |
| --- | --- | --- |
| affected: one app | PR changing `packages/ui-kit` | CI builds user-portal + ui-kit only; staging tags only user-portal |
| affected: both apps | PR changing `packages/shared-utils` | both apps get staging tags |
| affected: none | PR changing `docs/` | `detect` outputs nothing, every build/deploy job skipped |
| bump | `fix:` then `feat:` PR after a release | `vX.Y.(Z+1)-staging1` then `vX.(Y+1).0-staging1` |
| superseded run | merge 3 PRs quickly | middle run cancelled while pending; next run still includes its changes |
| release race | start Release, merge a PR before approving | prod tag lands on the locked sha, not the new one |
| reject | reject the approval | draft release deleted, no prod tag |

Useful commands:

```sh
git fetch --tags
git tag -l 'user-portal/v*' --sort=-v:refname   # first without -staging = prod
pnpm exec nx show projects --affected --base=user-portal/v1.0.0-staging1
node tools/ci/release-plan.mjs staging          # what the next push would build
gh workflow run release.yml -f app=user-portal
```

## POC results (2026-12-16)

| Scenario | Run | Result |
| --- | --- | --- |
| first push, no tags | push `main` | both apps → `v1.0.0-staging1` |
| affected: none | PR #1 (`.github/`, package.json script) | `plan` = `[]`, build skipped |
| affected: one app | PR #2 `feat(ui-kit)` | CI built ui-kit + user-portal; only `user-portal/v1.0.0-staging2` |
| release race | Release `user-portal` `v1.0.0-staging2`, merged PR #3 (→ `staging3`) before approving | `user-portal/v1.0.0` on the staging2 commit, same digest; staging3 not shipped |
| affected: both apps, new round | PR #4 `fix(shared-utils)` | `user-portal/v1.0.1-staging1`, `supervisor-portal/v1.0.0-staging2` |
| reject | Release `supervisor-portal`, rejected | `promote` failed, `cleanup` deleted the draft, no prod tag |

Finding: `GITHUB_TOKEN` could not create a release on a commit whose `.github/workflows/*`
differ from `main` (HTTP 403). Releasing `supervisor-portal/v1.0.0-staging1`, built before
PR #1 changed the workflows, failed in `prepare`. It hit again on 2026-12-17: `user-portal/v1.5.0-staging1`
was built before PR #29 changed `release.yml`.

Fixed by creating the draft **without** `--target`. The draft needs no commit: `promote` pushes
`<app>/vX.Y.Z` on the locked SHA with the deploy key first, and publishing the draft then attaches
it to that existing tag. (Alternative: a GitHub App token with `workflows: write`, research note C12 #4.)

The same rule then blocked the **tag** push. Releasing `user-portal/v1.5.0-staging1` (built before
#30/#32/#33 changed workflows) failed in `promote` after the image was already tagged `:v1.5.0`:

```
remote: error: GH013: Repository rule violations found for refs/tags/user-portal/v1.5.0.
remote: - refusing to allow an OAuth App to create or update workflow `.github/workflows/deploy.yml` without `workflow` scope
```

The deploy key cannot create a ref on a commit whose workflow files differ from `main`. Fixed by:

1. `.github/workflows/` in every app's `FORCE_PATHS`: a workflow change rebuilds every app, so
   the latest staging build always carries `main`'s workflow files.
2. `prepare` fails early (`built before a workflow change`) if the locked commit's workflow
   files differ from `main`, before anything is pushed. That still happens if a workflow change
   merges while a release waits for approval, so `promote` repeats the check before tagging the
   image; it then fails cleanly: run Deploy staging and release the new build.

## Not in this POC

- Separate prod credentials (WIF attribute conditions) — research note C12 #1.
- A GitHub App instead of the deploy key for tagging ([environment-and-tag-protection.md](./environment-and-tag-protection.md#why-not-just-github_token)).
- Hotfix from a non-`main` commit (C11).
