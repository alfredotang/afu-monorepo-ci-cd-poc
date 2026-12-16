# Repo settings: merging and `main`

## Branch ruleset `main-protect`

**Settings → Rules → Rulesets → `main-protect`**, targets the default branch.

| Rule | This POC | With a team |
| --- | --- | --- |
| Require a pull request | on | on |
| Required approvals | **0** (playground mode) | 1 or more |
| Require review from code owners | off | on, with `CODEOWNERS` for `.github/**`, `docker/**` |
| Require approval of the most recent push | off | on |
| Allowed merge methods | Squash | Squash (see below) |
| Required status checks | `quality-check` | `quality-check` |
| Block force pushes / deletion | on | on |
| Bypass list | empty (admins too) | empty |

### Playground mode

The POC is open for everyone to try. Anyone with write access can:

| Action | Gate |
| --- | --- |
| Merge a PR | `quality-check` must pass. No review is needed |
| Start a release | None |
| Promote to prod | A `production` environment reviewer must approve (currently the repo owner) |

Still enforced: PRs only into `main`, squash only, no force push, and only CI may create version tags.

### Why can the author merge their own PR?

Required approvals is 0, so the only gate is CI (`quality-check`). GitHub never lets the author approve their own PR. With a team, set approvals to 1 or more, and the author then needs someone else to approve.

## Merge methods

Two places must both allow a method:

| Where | Controls | Now |
| --- | --- | --- |
| **Settings → General → Pull Requests** | Which buttons the PR page shows | Only *Allow squash merging*, title = PR title, message = PR body. *Automatically delete head branches* on |
| **`main-protect` → Require a pull request → Allowed merge methods** | What `main` accepts | `Squash` |

```sh
gh api -X PATCH repos/{owner}/{repo} -F allow_merge_commit=true -F allow_rebase_merge=true
# then add "merge" / "rebase" to allowed_merge_methods in the ruleset (UI is easiest; a PUT replaces all rules)
```

### Why squash only

Versions come from commit messages (`git log --no-merges`, see [ci-cd-flow.md](./ci-cd-flow.md#versioning)).

```mermaid
flowchart LR
  subgraph squash["Squash (current)"]
    s1["PR title: fix(ui-kit): ..."] --> s2["1 commit on main"] --> s3["patch"]
  end
  subgraph merge["Merge commit / rebase"]
    m1["PR commits:<br/>feat: wip<br/>fix: typo<br/>fix(ui-kit): ..."] --> m2["all commits on main<br/>(merge commit skipped)"] --> m3["minor, because of 'feat: wip'"]
  end
```

- **Squash:** one PR is one commit, and the PR title decides the bump. The title is easy to review and fix before merging.
- **Merge commit / rebase:** every commit in the PR counts. Allow these only if every commit type is written deliberately, or change `tools/ci/release-plan.mjs` to read PR titles instead.
