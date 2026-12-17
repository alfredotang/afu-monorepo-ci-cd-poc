# Disabled workflows

GitHub only runs workflows under `.github/workflows/`, so files here are inert. They are kept
for rollback.

| File | Was | Disabled because |
| --- | --- | --- |
| `release-latest.yml` | "Release (latest)": pick the app, resolve the latest staging build, dispatch `release.yml` with `version` / `staging` / `requested_by` | Two workflows for one release was confusing. Its only gain was the version in the run title |
| `release-manual.yml` | "Release" started by the launcher above; runs titled `Release <app> vX.Y.Z (by <user>)`. Manual runs skipped (actor check), inputs kept for re-enabling | Same; replaced by the single `.github/workflows/release.yml` |

## Roll back to the two-workflow setup

```sh
git mv .github/workflows/release.yml /tmp/release-single.yml   # or delete it
git mv .github-disabled/release-manual.yml .github/workflows/release.yml   # the launcher dispatches release.yml by this name
git mv .github-disabled/release-latest.yml .github/workflows/release-latest.yml
```

`tools/ci/release-plan.mjs` still has the `latest` command and the `prepare <app> [version] [n]`
arguments both files need. To also allow typing a version by hand, follow the comment at the top
of `release-manual.yml`.
