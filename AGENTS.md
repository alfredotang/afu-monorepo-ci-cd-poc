# AGENTS.md

Single source of rules for every coding agent in this repo. `CLAUDE.md` only imports it
(`@AGENTS.md`); edit this file, never restate a rule in `CLAUDE.md`.

## Project

POC of a trunk-based CI/CD flow for an Nx monorepo on GitHub: merge to `main` → staging,
manual Release with environment approval → prod. Full flow: [docs/ci-cd-flow.md](./docs/ci-cd-flow.md).

The app code is intentionally trivial. The thing under test is the CI: `nx affected`,
per-app versioning, digest promotion, the approval gate. Do not add frameworks, linters,
test runners or pre-commit hooks unless asked.

- Package manager: pnpm. Build system: Nx (`@nx/js` for TS import graph). Bundler: esbuild.
- `apps/user-portal` → `@poc/shared-utils`, `@poc/ui-kit`
- `apps/supervisor-portal` → `@poc/shared-utils`
- `deploy.yml` is `detect` → `build-<project>` → `staging-deploy-<project>`. One `detect` output per project (empty = skip); per-project jobs, not a matrix, so projects can build and ship differently. Image apps reuse `_build-image.yml` + `_staging-deploy.yml`; only the deploy job (environment `staging`) holds the tag key.
- Images are defined in `docker-bake.hcl` (one target per app). A file that changes an app's image but belongs to no Nx project goes in `FORCE_PATHS` in `tools/ci/release-plan.mjs`; every app needs an entry.
- New cross-project imports go through `tsconfig.base.json` `paths` (`@poc/<name>`), so Nx sees the dependency.

## Commands

```sh
pnpm install
pnpm exec nx run-many -t build          # build everything
pnpm exec nx affected -t build --base=<ref>
node --test tools/ci/*.test.mjs         # version logic tests
node tools/ci/check-workflows.mjs       # workflow rules (also run in quality-check)
go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12   # lint workflows
node tools/ci/release-plan.mjs staging  # dry-run of the next staging plan
```

## Commits and branches

- Conventional Commits: `feat`, `fix`, `chore`, `docs`, `test`, `ci`, `refactor`; scope = project name when it touches one (`feat(ui-kit): ...`).
- The commit type **is** the version bump: `feat` → minor, `type!:` / `BREAKING CHANGE` → major, else patch. Pick it deliberately.
- PRs are squash-merged with the PR title as the commit message, so the PR title must follow the same format.
- Only `main` is long-lived. Never add `dev` / `staging` / `release` branches.

## CI rules

- Never create, move or delete `<app>/v*` tags by hand; a ruleset rejects it. Only jobs in the `staging` / `production` environments push them, over SSH with `secrets.TAG_PUSH_KEY` (checkout `ssh-key`); never with `GITHUB_TOKEN`. A staging tag is pushed only after its image push succeeds. See [docs/environment-and-tag-protection.md](./docs/environment-and-tag-protection.md).
- Version logic lives only in `tools/ci/release-plan.mjs`; change it together with `release-plan.test.mjs`.
- Prod promotes the locked digest from `prepare`; never rebuild or re-resolve "latest staging" after approval.
- `environment: production` goes on the job that holds prod permissions, not on a separate empty job.
- Do not share a concurrency group between staging and release.
- Workflow security: top-level `permissions: {}` with per-job grants; pass `${{ }}` values through `env:` and read `"$VAR"` in scripts; pin actions to a commit SHA with the version in a comment; no self-hosted runners.
- `release.yml` takes only the app and releases its latest staging build (no version input). The earlier launcher + manual-input workflows live in `.github-disabled/` for rollback; GitHub does not run them.
- `secrets: inherit` only on a job calling a workflow in this repo (`uses: ./...`) that needs an environment secret; `tools/ci/check-workflows.mjs` fails the PR otherwise. Never inherit into third-party workflows.
- New secrets go in an environment (`staging` / `production`), never repo- or org-level: environment secrets stay gated to `main` and to jobs that declare the environment, so `inherit` cannot carry them elsewhere.
- Do not trigger deploys from `on: release` — publishing a release is not an approval.
