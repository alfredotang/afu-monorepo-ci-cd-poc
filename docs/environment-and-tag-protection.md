# Environments and tag protection

Goals:

1. Nobody can create, move or delete a version tag (`<app>/v*`) by hand.
2. Version tags are created only by CI: `deploy.yml` for staging tags, `release.yml` for prod tags.

## Why not just `GITHUB_TOKEN`

The natural setup is a tag ruleset with "GitHub Actions" as the only bypass actor. GitHub refuses it on this repo:

```text
422 Actor GitHub Actions integration must be part of the ruleset source or owner organization
```

Even where it is allowed, `GITHUB_TOKEN` is shared by **every** workflow and job. Any workflow could create tags, not only the ones that should.
CI therefore gets a dedicated identity whose credential only the tagging jobs can read:

| | This POC | Recommended for production |
| --- | --- | --- |
| Identity | Deploy key `ci-tag-pusher` (write) | GitHub App, e.g. `deploy-bumper` |
| Credential in CI | Secret `TAG_PUSH_KEY` (SSH private key) | `APP_ID` + private key → `actions/create-github-app-token` |
| Ruleset bypass actor | `DeployKey` | that App (`Integration`) |
| Extra | — | Grant `workflows: write` too. Without it, creating a ref or release on a commit whose `.github/workflows` differ from `main` returns 403 (see [ci-cd-flow.md](./ci-cd-flow.md#poc-results-2026-12-16)) |

## Chain of trust

```mermaid
flowchart LR
  pr["PR"] -->|"main-protect ruleset<br/>PR + quality-check (+ review)"| main["main"]
  main -->|"only main may deploy"| envS["environment: staging<br/>secret TAG_PUSH_KEY"]
  main -->|"only main may deploy<br/>+ required reviewer"| envP["environment: production<br/>secret TAG_PUSH_KEY"]
  envS --> jobS["staging-deploy-{project} job"]
  envP --> jobP["promote job"]
  jobS -->|deploy key| tags["tag ruleset (*/v*)<br/>create / update / delete:<br/>bypass = deploy key only"]
  jobP -->|deploy key| tags
  human["person: git push / web UI / API"] -.->|"GH013 rejected"| tags
```

Each link closes a gap:

- **Tag ruleset:** only the deploy key may create, update or delete `*/v*` tags. Admins are not exempt.
- **Environment secret, not repo secret:** only jobs that declare `environment: staging` or `environment: production` can read the key.
- **Environments allow `main` only:** a workflow on a PR or feature branch cannot use those environments, so it never sees the key.
- **`main` requires a PR and CI:** the workflows that use the key can only change through review.

## Setup

### 1. Deploy key

```sh
ssh-keygen -t ed25519 -N '' -C ci-tag-pusher -f tagkey
gh api repos/{owner}/{repo}/keys -f title=ci-tag-pusher -f key="$(cat tagkey.pub)" -F read_only=false
for env in staging production; do gh secret set TAG_PUSH_KEY --env "$env" < tagkey; done
rm tagkey tagkey.pub            # the only copy now lives in the environment secrets
```

UI: **Settings → Deploy keys → Add deploy key**. Tick *Allow write access*.

### 2. Environments

**Settings → Environments.**

| Setting | `staging` | `production` |
| --- | --- | --- |
| Required reviewers | — | lead + 1 senior engineer / QA (this POC: `@alfredotang`, `@fred-gmi`; add players as needed) |
| Prevent self-review | — | **on** with a team (off in this POC) |
| Wait timer | — | 0 |
| Allow administrators to bypass | either | **off**, so admins also go through Review deployments (this POC: on, see note) |
| Deployment branches and tags | Selected branches: `main` | Selected branches: `main` |
| Environment secrets | `TAG_PUSH_KEY` | `TAG_PUSH_KEY` (real setup: also prod cloud credentials, GitOps token) |

```sh
# production
gh api -X PUT repos/{owner}/{repo}/environments/production --input - <<'EOF'
{"wait_timer":0,"prevent_self_review":true,"can_admins_bypass":false,
 "reviewers":[{"type":"User","id":<USER_ID>},{"type":"Team","id":<TEAM_ID>}],
 "deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
EOF
gh api -X POST repos/{owner}/{repo}/environments/production/deployment-branch-policies -f name=main -f type=branch

# staging
gh api -X PUT repos/{owner}/{repo}/environments/staging --input - <<'EOF'
{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
EOF
gh api -X POST repos/{owner}/{repo}/environments/staging/deployment-branch-policies -f name=main -f type=branch
```

Notes:

- Up to 6 reviewers (people or teams). Any **one** approval is enough. A personal-account repo has no teams, so list people.
- Playground mode (this POC): anyone with write access can start a release, but only the listed reviewers can approve `promote`. Self-review is allowed, so a reviewer can approve their own release.
- *Allow administrators to bypass configured protection rules* is on by default. While it is on, an admin can skip the approval on a waiting run. Turn it off so even admins need a reviewer's approval (UI: untick it on the environment page; API: `"can_admins_bypass": false`).
- Private repos need GitHub Enterprise for required reviewers. Public repos get them on every plan.

### 3. Tag ruleset

**Settings → Rules → Rulesets → New tag ruleset.**

| Field | Value |
| --- | --- |
| Name | `release-tags-ci-only` |
| Enforcement | Active |
| Target tags | Include by pattern `*/v*` |
| Bypass list | Deploy keys → Always allow. No roles, not even Admin |
| Rules | Restrict creations, Restrict updates, Restrict deletions |

```sh
gh api -X POST repos/{owner}/{repo}/rulesets --input - <<'EOF'
{"name":"release-tags-ci-only","target":"tag","enforcement":"active",
 "conditions":{"ref_name":{"include":["refs/tags/*/v*"],"exclude":[]}},
 "bypass_actors":[{"actor_type":"DeployKey","bypass_mode":"always"}],
 "rules":[{"type":"creation"},{"type":"update"},{"type":"deletion"}]}
EOF
```

### 4. Workflows use the key

Both tagging jobs check out with the key, so `git push` goes over SSH as the deploy key:

```yaml
- uses: actions/checkout@<sha>
  with:
    ssh-key: ${{ secrets.TAG_PUSH_KEY }}
```

| Job | Environment | Pushes |
| --- | --- | --- |
| `deploy.yml` → `staging-deploy-<project>` (`_staging-deploy.yml`) | `staging` | `<app>/vX.Y.Z-stagingN` after `build-<project>` pushed the image |
| `release.yml` → `promote` | `production` | `<app>/vX.Y.Z` after approval |

`detect` (deploy) and `prepare` (release) also check `github.ref == 'refs/heads/main'`, so a
manual or API dispatch on another branch skips every job and runs no branch code. The
environments' `main`-only policy already blocked the key there; the guard also stops `prepare`
from running branch code with `contents: write`.

So every version tag points at code that reached `main` through a PR. Triggering a workflow by
hand only re-runs the plan on `main`: it tags nothing unless an app has unbuilt changes, and those
changes are already on `main`.

The staging tag is pushed from the reusable `_staging-deploy.yml`. An environment secret reaches a
reusable workflow only when the caller passes `secrets: inherit`; without it the key is empty,
checkout falls back to `GITHUB_TOKEN`, and the push fails with
`Permission … denied to github-actions[bot]` (403). `_staging-deploy.yml` checks for the key first
and fails with a clear message instead.

`secrets: inherit` hands the callee **every** secret the caller can read, so it is limited:

| Guard | Enforced by |
| --- | --- |
| Only for workflows in this repo (`uses: ./...`), never third-party | `tools/ci/check-workflows.mjs` in `quality-check` |
| Only `staging-deploy-<p>` uses it; `build-<p>` gets no secrets | review of `deploy.yml` |
| No repo- or org-level secrets; the only secret is `TAG_PUSH_KEY` in the environments | convention (AGENTS.md); `GITHUB_TOKEN` cannot list secrets to check it |
| Environment secrets only on `main`, only in jobs that declare the environment | environment deployment branch policy |

Draft and published releases still use `GITHUB_TOKEN`. A draft creates no tag, and the release is published only after the tag exists.

## Verify

Tested on 2026-12-16:

```sh
git push origin main:refs/tags/probe/v0.0.0
# remote: - Cannot create ref due to creations being restricted.
# ! [remote rejected] main -> probe/v0.0.0 (push declined due to repository rule violations)

GIT_SSH_COMMAND="ssh -i tagkey -o IdentitiesOnly=yes" git push origin main:refs/tags/probe/v0.0.0
# * [new tag]         main -> probe/v0.0.0

git push origin :refs/tags/probe/v0.0.0          # rejected as well
```

## What is still possible

| Who | Can | Mitigation |
| --- | --- | --- |
| Repo admin | Edit or disable the ruleset, read nothing (secrets are write-only) | Few admins. Org audit log |
| Anyone who can merge to `main` | Change a workflow to misuse the key | Required review + CODEOWNERS on `.github/**`, `require_last_push_approval` |
| Anyone with write | Dispatch Deploy staging / Release (UI or API) on `main` | Harmless: same plan as after a merge; Release only takes the latest staging build and promote still needs approval |
| Anyone with write | Merge their own PR without review (playground mode: 0 approvals) | Require 1+ approvals, so code reaches `main` only after review |
| Anyone with write | Add a repo- or org-level secret; it then flows into every `secrets: inherit` job | Convention only. Real setup: few admins, periodic audit with an admin token |
| Anyone with write | Change a workflow and self-merge it (playground mode: 0 approvals), e.g. remove the inherit check | Real setup: CODEOWNERS + required review on `.github/**` |
| Deploy key | Push to any unprotected branch (it has write access), not only tags | `main` is protected by `main-protect` (no bypass). Real setup: a GitHub App scoped to tags |
| Anyone with write | Push tags outside `*/v*` (e.g. `foo`) | Harmless: versioning reads only `<app>/v*` |
