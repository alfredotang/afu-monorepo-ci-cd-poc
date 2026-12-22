# afu-monorepo-ci-cd-poc

A proof of concept of a trunk-based CI/CD flow for an Nx monorepo on GitHub:

- **One long-lived branch:** `main`.
- **Merge to `main`:** only the apps that `nx affected` reports are built and deployed to staging.
- **Release:** pick a staging build, a reviewer approves it, and that same image goes to production. Nothing is rebuilt.
- **Versions:** each app has its own semver, created automatically from commit messages.

> [!NOTE]
> **Playground mode.** This is a POC for everyone to try:
>
> - **Merging PRs:** anyone with write access can merge. PRs need the `quality-check` CI to pass, but **no review**.
> - **Running a release:** anyone with write access can start one.
> - **Going to prod:** still needs **approval** from a reviewer of the `production` environment. That is currently the repo owner; ask to be added (up to 6 people).
> - **Write access:** ask the repo owner to add you as a collaborator.
>
> Tag protection stays on: only CI can create version tags.

The app code is intentionally trivial. What is under test is the pipeline. For the full design and the test results, see [docs/ci-cd-flow.md](./docs/ci-cd-flow.md).

## Contents

- [Workspace](#workspace)
- [Flow](#flow)
- [Versioning](#versioning)
  - [Real history of this repo](#real-history-of-this-repo)
  - [Version rounds](#version-rounds)
- [How to release](#how-to-release)
  - [From the GitHub UI](#from-the-github-ui)
  - [From the CLI](#from-the-cli)
- [Q&A](#qa)
- [Local development](#local-development)

## Workspace

```mermaid
flowchart LR
  UP["apps/user-portal"] --> SU["packages/shared-utils"]
  UP --> UK["packages/ui-kit"]
  SP["apps/supervisor-portal"] --> SU
```

| Change in | Apps rebuilt |
| --- | --- |
| `packages/ui-kit` | user-portal |
| `packages/shared-utils` | user-portal, supervisor-portal |
| `apps/<app>` | that app |
| `docker/`, `docker-bake.hcl`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `nx.json` | all apps |
| `.github/workflows/` | all apps (a release needs a build with main's workflow files) |
| `docs/`, `*.md` | none |

## Flow

```mermaid
flowchart TD
  feat["feature branch"] -->|"PR, squash merge<br/>required check: quality-check"| main["main"]
  main --> plan["Deploy staging: detect<br/>nx affected vs each project's own tag<br/>compute next version"]
  plan --> build["build-{project}<br/>nx build → push image to GHCR"]
  build --> stg["staging-deploy-{project}<br/>CI creates tag app/vX.Y.Z-stagingN<br/>(only after the image push succeeds)"]
  stg -.->|QA verifies on staging| rel["Release (manual)<br/>choose app only<br/>releases its latest staging build"]
  rel --> prep["prepare (no prod access)<br/>lock tag, commit, image digest<br/>create draft GitHub Release"]
  prep --> gate{"environment: production<br/>required reviewer"}
  gate -->|approve| promote["promote<br/>tag the locked digest as :vX.Y.Z<br/>CI creates tag app/vX.Y.Z<br/>publish the Release"]
  gate -->|reject| cleanup["cleanup<br/>delete the draft, no prod tag"]
  promote --> refresh["refresh-staging<br/>re-run Deploy staging so unreleased builds get a new version"]
```

| Workflow | Trigger | What it does |
| --- | --- | --- |
| [`ci.yml`](./.github/workflows/ci.yml) | PR to `main` | `quality-check`: version-logic tests, actionlint, workflow rules, `nx affected -t build` |
| [`deploy.yml`](./.github/workflows/deploy.yml) | push to `main`, manual, after a release | `detect` → `build-<project>` → `staging-deploy-<project>`: builds each affected project its own way, pushes the image, creates a staging tag |
| [`release.yml`](./.github/workflows/release.yml) | manual: pick the app | Releases the app's latest staging build: `prepare` → approval → `promote` → `refresh-staging`, or `cleanup` on reject |

All version tags are created by CI. A tag ruleset rejects anyone else, see [Q&A](#qa).

### Deploy staging: one detect, then per-project jobs

Modeled on frontend-yorozuya's GitLab pipeline (`detect:affected` → `build:<p>` → `tot-deploy:<p>`; tot = staging). One `detect` job decides for every project; each project then has its own build and deploy jobs, so a future project (a storybook, a library) can be built and shipped differently without touching the others.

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

Details: [ci-cd-flow.md](./docs/ci-cd-flow.md#staging-deployyml).

## Versioning

| Tag | Meaning |
| --- | --- |
| `user-portal/v1.2.0-staging3` | 3rd staging build of the upcoming `v1.2.0` |
| `user-portal/v1.2.0` | Released to production |

The bump is decided by the commit types merged since the app's last production tag. Only commits that touch the app or its dependencies count.

| Commit (= PR title, because merges are squashed) | Bump |
| --- | --- |
| `feat!: ...` or `BREAKING CHANGE` | major |
| `feat: ...` | minor |
| anything else (`fix`, `chore`, ...) | patch |

### Real history of this repo

`UP` = user-portal, `SP` = supervisor-portal. Each PR is squash-merged into a single commit on `main`, and the PR branch is deleted afterwards. A release adds no commit: the prod tag goes on the commit the staging build came from.

```mermaid
gitGraph TB:
  commit id: "initial setup" tag: "UP+SP v1.0.0-staging1"
  branch ci/bump-actions
  commit id: "bump actions"
  checkout main
  commit id: "#1 ci (no app affected)"
  branch feat/ui-kit-footer
  commit id: "footer helper"
  checkout main
  commit id: "#2 feat(ui-kit)" tag: "UP v1.0.0-staging2, prod UP v1.0.0"
  branch fix/user-portal-banner
  commit id: "banner title"
  checkout main
  commit id: "#3 fix(user-portal)" tag: "UP v1.0.0-staging3"
  branch fix/shared-utils-format
  commit id: "separator"
  checkout main
  commit id: "#4 fix(shared-utils)" tag: "UP v1.0.1-staging1, SP v1.0.0-staging2"
  commit id: "#5 docs"
  branch feat/app-uptime
  commit id: "start time"
  checkout main
  commit id: "#6 feat (both apps)" tag: "UP v1.1.0-staging1, SP v1.0.0-staging3, prod UP v1.1.0, prod SP v1.0.0"
  commit id: "#7 docs"
```

How to read it:

- **#2:** `feat(ui-kit)` rebuilt only user-portal. The release locked this commit while it waited for approval.
- **#3:** this build was merged during that wait. It was not shipped with `v1.0.0`.
- **#4:** `v1.0.0` had been released, so user-portal started a new round. A `fix` gives `v1.0.1`.
- **#6:** a `feat` landed mid-round, which raised user-portal from `v1.0.1` to `v1.1.0`. Both apps were then released from this commit.
- **#1, #5, #7:** these touch no app, so no build ran and no tag was created.

### Version rounds

```mermaid
flowchart LR
  p["v1.2.0 (prod)"] --> a["fix → v1.2.1-staging1"] --> b["fix → v1.2.1-staging2"] --> c["feat → v1.3.0-staging1"] ==>|release| r["v1.3.0 (prod)"] --> d["fix → v1.3.1-staging1"]
```

## How to release

![Release demo](./docs/assets/release-demo.gif)

The GIF plays at 2× speed. The full-speed recording is at [docs/assets/release-demo.mp4](./docs/assets/release-demo.mp4).

```mermaid
sequenceDiagram
  actor You
  participant R as Release
  actor Rev as Reviewer
  participant GH as GitHub
  You->>R: Run workflow (app)
  R->>GH: prepare: pick latest staging, lock digest, draft Release
  R->>Rev: promote waits for "production" approval
  alt Approve
    Rev->>R: Review deployments → Approve
    R->>GH: image :vX.Y.Z, tag app/vX.Y.Z, publish Release
  else Reject
    Rev->>R: Review deployments → Reject
    R->>GH: cleanup deletes the draft
  end
```

### From the GitHub UI

1. Go to **Actions → Release → Run workflow**.
2. Pick the **app**. There is nothing to type: it releases the app's latest staging build. If that build is already in prod, the run ends green with a `nothing to release` notice and skips `promote`.
3. Open the run, titled `Release <app>`. Once `prepare` finishes, the job waiting for approval is named `promote <app>/vX.Y.Z` with the actual version. The `prepare` summary shows the candidate: the staging tag, the commit, the image digest a link to the draft Release, and the app's changelog. Read it before approving.
4. A `production` reviewer clicks **Review deployments**, ticks **production**, then chooses **Approve and deploy** or **Reject**. Reviewers get an email or GitHub notification.
5. If approved, `promote` creates `app/vX.Y.Z` and publishes the Release, with `Approved by @reviewer · requested by @you` above the changelog. `refresh-staging` then re-runs Deploy staging and waits for it. If rejected, `cleanup` deletes the draft. GitHub only notifies you of failed runs by default, so watch the run, or see the Q&A below to be notified of approvals too.

### From the CLI

```sh
# see what is on staging / prod
git fetch --tags
git tag -l 'user-portal/v*' --sort=-v:refname        # first tag without -staging = prod

# start a release (latest staging build of the app)
gh workflow run release.yml -f app=user-portal

# approve (or state=rejected); you must be a production reviewer
RUN_ID=$(gh run list -w release.yml -L1 --json databaseId -q '.[0].databaseId')
ENV_ID=$(gh api repos/{owner}/{repo}/environments/production -q .id)
gh api -X POST repos/{owner}/{repo}/actions/runs/$RUN_ID/pending_deployments \
  -F "environment_ids[]=$ENV_ID" -f state=approved -f comment="LGTM"
```

The candidate is locked **before** approval. A merge that lands while the release waits for a reviewer is never shipped with it.

## Q&A

| Question | Short answer | Details |
| --- | --- | --- |
| Who creates the version tags? | CI only: `staging-deploy-<project>` creates staging tags, `promote` creates prod tags. Both push with a deploy key | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md) |
| Can someone trigger Deploy staging or Release through the API? | Only people with write access. On another branch every job is skipped; on `main` it runs the same plan as a merge, and prod still needs approval. Tags only ever point at code that reached `main` through a PR | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md#4-workflows-use-the-key) |
| If someone triggers Deploy staging by hand, does it create a tag? | Only for code already on `main`. On another branch nothing runs. On `main` it tags nothing unless an app has unbuilt changes, and those came in through a merged PR. Note that a PR needs no review right now (playground mode), so "through a PR" is not "reviewed" | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md#4-workflows-use-the-key) |
| Can someone push a tag by hand and break versioning? | No. The `*/v*` tag ruleset rejects create, update and delete from everyone, admins included, except the CI deploy key | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md#3-tag-ruleset) |
| Who can merge and release right now? | Playground mode: anyone with write access can merge (only `quality-check` required) and start a release. Promoting to prod still needs a `production` reviewer to approve | [repo-settings.md](./docs/repo-settings.md#playground-mode) |
| How do I become a release approver? | The owner adds you under Settings → Environments → production → Required reviewers. It takes up to 6 people, and any one approval is enough | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md#2-environments) |
| How are the `staging` / `production` environments set up? | Both allow `main` only and hold the tag key. `production` also needs a reviewer | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md#2-environments) |
| Why can I merge my own PR without a review? | Playground mode: `main` requires a PR and `quality-check`, but 0 approvals | [repo-settings.md](./docs/repo-settings.md#why-can-the-author-merge-their-own-pr) |
| Where do I allow merge commits or rebase instead of squash? | Both in Settings → General and in the `main-protect` ruleset. It changes how versions are computed | [repo-settings.md](./docs/repo-settings.md#merge-methods) |
| Can the approval screen show a changelog? | The dialog itself can't. The `prepare` summary on the same run page lists the commits that touch this app since its last prod tag, and the draft Release uses the same notes | [ci-cd-flow.md](./docs/ci-cd-flow.md#release-notes) |
| What if someone merges while a release waits for approval, or while `promote` runs? | Nothing ships with it: the candidate (tag, commit, digest) is locked before approval, and staging builds the merge in parallel. After the release, `refresh-staging` builds it as the next version. Only exception: a merge that changes `.github/workflows/**` stops `promote` before it tags anything; release the new build | [ci-cd-flow.md](./docs/ci-cd-flow.md#someone-merges-while-a-release-is-running) |
| I released `v1.0.1-staging1`, but `staging2` / `staging3` already exist. What happens to them? | They can't be released, because `v1.0.1` is now prod. After the release, `refresh-staging` rebuilds HEAD as a new round (`v1.0.2-staging1`, or `v1.1.0` if they contain a `feat`) that includes their changes. Release that one next | [ci-cd-flow.md](./docs/ci-cd-flow.md#releasing-an-older-staging-build) |
| The first PR after a release was a `fix`, a later one a `feat`. Is the round stuck on patch? | No. Every build recomputes the bump from all commits since the last prod tag, so `v1.0.1-staging2` is followed by `v1.1.0-staging1`. A later `fix` keeps `v1.1.0` | [ci-cd-flow.md](./docs/ci-cd-flow.md#fix-first-feat-later) |
| Which files rebuild an app even when `nx affected` says no? | The Dockerfile, `docker-bake.hcl`, `.dockerignore`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.github/workflows/`: `FORCE_PATHS` per app in `release-plan.mjs` | [ci-cd-flow.md](./docs/ci-cd-flow.md#force-paths) |
| Where is the Docker image defined? | `docker-bake.hcl`, one target per app. CI runs `docker buildx bake <app> --push` | [ci-cd-flow.md](./docs/ci-cd-flow.md#images-docker-bakehcl) |
| What does `nx affected` compare against? | Each app's own latest tag (staging tag in an open round, prod tag right after a release), not the previous commit. So a cancelled or skipped run never drops a change | [ci-cd-flow.md](./docs/ci-cd-flow.md#versioning) |
| Why one `detect` job and separate jobs per project instead of a matrix? | Projects will not all build and ship the same way (images, storybook, libraries). Each gets its own `build-<p>` / deploy jobs gated on its `detect` output; image apps share `_build-image.yml` and `_staging-deploy.yml` | [ci-cd-flow.md](./docs/ci-cd-flow.md#staging-deployyml) |
| How do I add a new project to the pipeline? | A `detect` output, a `FORCE_PATHS` entry, and its jobs. An image app also needs a `docker-bake.hcl` target and an app option in `release.yml` | [ci-cd-flow.md](./docs/ci-cd-flow.md#adding-a-project) |
| How is the next version decided? | From commit types since the app's last prod tag: `feat` gives minor, `!` gives major, anything else gives patch | [ci-cd-flow.md](./docs/ci-cd-flow.md#versioning) |
| Release says `nothing to release`. Why? | That app's latest staging build is already in prod. The run ends green with a notice and `promote` is skipped. Merge a change to the app first, or wait for a running Deploy staging | [Releasing an older staging build](./docs/ci-cd-flow.md#releasing-an-older-staging-build) |
| How do I know my release was approved or rejected? Who can approve it? | The `prepare` summary lists who can approve (the `production` reviewers). GitHub's default only notifies you about **failed** runs you started: a reject shows up (the run fails), an approval does not. To also get approvals: GitHub → Settings → Notifications → Actions → turn off "Only notify for failed workflows". A Slack message needs a webhook secret, not in this POC | [ci-cd-flow.md](./docs/ci-cd-flow.md#after-you-start-a-release) |
| I started a Release right after another one of the same app and got `nothing to release`. Why? | It queued behind the first one, which then released the latest build. Fixed: `refresh-staging` now waits for its Deploy staging run, so the queued Release plans against the new build | [ci-cd-flow.md](./docs/ci-cd-flow.md#after-you-start-a-release) |
| A Release waits for approval and a newer staging build exists. Can I switch it to the newer build? | No, the candidate is locked. Reject it, then run Release again: it picks the latest build. A second Release started while the first waits only queues behind it | [ci-cd-flow.md](./docs/ci-cd-flow.md#after-you-start-a-release) |
| A rejected Release shows a red X. Is something broken? | No. GitHub always marks a rejected deployment as failed; `cleanup` deleted the draft. Skipped jobs also show their name unevaluated (`promote ${{ inputs.app }}/…`), a GitHub limitation | [ci-cd-flow.md](./docs/ci-cd-flow.md#after-you-start-a-release) |
| Can I re-run a rejected Release? | Use **Re-run all jobs** or start a new Release. **Re-run failed jobs** reuses the old candidate after `cleanup` deleted its draft, so `promote` stops before tagging anything | [ci-cd-flow.md](./docs/ci-cd-flow.md#after-you-start-a-release) |
| Can `promote` run twice for the same version and swap the image under an existing tag? | No. Release runs of one app are serialized (`release-<app>`), and once `app/vX.Y.Z` exists, `prepare` refuses that version. The only gap: if the git tag push fails after the image was tagged, `:vX.Y.Z` exists without a git tag or Release; the next Release overwrites it, then tags | [ci-cd-flow.md](./docs/ci-cd-flow.md#after-you-start-a-release) |
| Why doesn't the Release run title show the version? | A run's title is fixed when it starts, before `prepare` looks up the latest staging build. The version is in the job waiting for approval (`promote <app>/vX.Y.Z`) and the `prepare` summary. A two-workflow setup that put it in the title is kept in `.github-disabled/` | [.github-disabled/README.md](./.github-disabled/README.md) |
| Can I type a version, or release an older staging build? | Not for now: typing it by hand picks the wrong build too easily, so Release always takes the latest staging build. The manual-input workflow is kept in `.github-disabled/release-manual.yml` for rollback | [.github-disabled/README.md](./.github-disabled/README.md) |
| Release failed with `built before a workflow change` (or GH013 `without workflow scope`). Why? | GitHub refuses to tag a commit whose workflow files differ from `main`. A workflow change now rebuilds every app, so release the newer staging build; run Deploy staging if there is none yet | [ci-cd-flow.md](./docs/ci-cd-flow.md#poc-results-2026-12-16) |
| Where do I see who approved a release, and which app and version it was? | The Releases page: search the app name; each Release starts with `Approved by … · requested by …` and links to its run. **Deployments → production** on the repo home lists prod deploys in order, each linking to its Release. The Actions run list can't show it (title is fixed before the version is known) | [ci-cd-flow.md](./docs/ci-cd-flow.md#who-released-what) |
| Staging deploy failed with `Permission … denied to github-actions[bot]` (403). Why? | The tag key was empty in `_staging-deploy.yml`: environment secrets reach a reusable workflow only with `secrets: inherit` on the caller job. Fixed; a missing key now fails with a clear message | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md#4-workflows-use-the-key) |
| Is `secrets: inherit` a security risk? | It hands the callee every secret the caller can read. Here it is only used for a workflow in this repo, CI rejects it for third-party workflows (`check-workflows.mjs`), and the only secret is the environment-scoped tag key. Not enforced yet: no repo/org secrets, and review on `.github/**` (playground mode) | [environment-and-tag-protection.md](./docs/environment-and-tag-protection.md#4-workflows-use-the-key) |
| Which version is in prod right now? | The newest `<app>/vX.Y.Z` tag without `-staging`, or the Releases page | [How to release](#from-the-cli) |
| Why did a release fail with HTTP 403? | `GITHUB_TOKEN` cannot create a release targeting a commit whose workflow files differ from `main`. Fixed: the draft is created without a target, and publishing attaches it to the tag `promote` pushed on the locked commit | [ci-cd-flow.md](./docs/ci-cd-flow.md#poc-results-2026-12-16) |

## Local development

```sh
pnpm install
pnpm exec nx run-many -t build
pnpm exec nx affected -t build --base=main
node --test tools/ci/*.test.mjs            # version logic tests
node tools/ci/release-plan.mjs staging     # what the next push to main would build
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/). Agent instructions are in [AGENTS.md](./AGENTS.md).
