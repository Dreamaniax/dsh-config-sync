# Changelog

## Unreleased — 2026-12-02

- Profile plugin set is now a trackable contract. `profiles/<p>/plugins.json`
  records `registry`, `local` and `bundles` names only — no versions — and
  `cordis.template.yml` is a sanitized bootstrap template using `__DSH_HOME__`.
- `doctor` compares the plugin **set** when `plugins.json` exists: missing
  contract plugins are errors, extra local plugins and bundle drift are
  warnings, and version differences are informational. `cordis.patch.yml`
  differences drop to info because the five profile settings files stay local.
- `status` no longer counts the five local profile settings files as dirty; the
  panel badge stays green when the only local changes are profile settings, and
  `profileLocal` is reported separately.
- `scripts/doctor.sh` expands `__DSH_HOME__` before comparing the cordis file,
  matching the plugin (parity previously drifted by those two lines on a real
  machine).
- `/syn-dsh update [now]`: a read-only update plan (fetch, incoming commits,
  mirror deltas, missing contract plugins, secret-file presence) and an
  execution path that runs `git pull --ff-only`, then the repository's
  `apply.sh --yes` (Windows: `apply.cmd --yes`) and asks for a DSH restart.
  Guards: `main` only, clean worktree, no divergence; a failure stops without
  retry and it never pushes. The panel exposes only the read-only plan.
- Test count: 119 (16 new update/http tests, including the profile-local guard).

## 0.8.15 — 2026-12-01

- Repository metadata now points at the single public source repository
  `Dreamaniax/dsh-config-sync`; the former standalone release snapshot
  (`Dreamaniax/dsh-syn-config`) was retired. Install instructions, `SECURITY.md`,
  the marketplace index and the release docs follow the same repository.
- Sync scope narrowed: `pack`/`push` no longer copy the five profile settings
  files (`package.json`, `cordis.patch.yml`, `cordis.yml`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`) nor mirror `~/.dsh/learning/scripts` into `weekly/`.
  Skills, agents-skills, `AGENTS.md`, `.dsh-market` and `MANIFEST.md` still sync.
- `pull` no longer restores pipeline scripts from the repository: the pipeline
  ships with the `dsh-weekly-retro` plugin, and a stale repo copy would overwrite
  newer local scripts. The repository keeps only `weekly/history.jsonl`.
- `doctor` reports the repository's `weekly/` as history-only; it still compares
  legacy repositories that contain pipeline scripts, and profile drift messages
  now say the profile files are frozen snapshots rather than push candidates.
- Shell `pack.sh`/`sync.sh`/`doctor.sh` match the plugin: profile files and weekly
  scripts stay local, `sync.sh` unstages the five profile files before committing,
  and `--no-profile` is gone (`--yes` is accepted as a no-op for old commands).
- Tests cover both directions: 101 tests pass.

## 0.8.14 — 2026-11-16

- Profile snapshots keep machine-local DSH home paths portable: `pack` rewrites
  `<dshHome>/...` to `__DSH_HOME__/...` before writing the repository, and `doctor`
  expands the placeholder before comparing live and repository copies. The
  configuration repository no longer receives `/Users/<name>` paths that break
  `apply` on another machine, and the corresponding false “2-line drift” warning
  is gone.
- Tests cover the placeholder round-trip in both `pack` and the doctor comparison.

## 0.8.13 — 2026-11-16

- Placeholder audit no longer mistakes MCP tool ids such as `mcp__notion__API-post-search` for
  `__KEY__` placeholders, so the profile section stops blocking on a comment.
- The skill audit ignores `_`-prefixed resource directories (`_shared/` and friends); they are shared
  content for several skills and intentionally ship without `SKILL.md`.

## 0.8.12 — 2026-11-15

- `push` now mirrors `~/.dsh/learning/scripts` into `weekly/` as well. Pull already restored it, so a
  machine-local edit to the weekly pipeline used to stay on that machine forever; the two directions
  now describe the same repository.
- `.dsh-market/` is uploaded by default, matching `scripts/pack.sh`; only `log.ndjson` stays local and
  `include_market: false` still opts out. `pull` restores the market state and never copies the log.
- Upload-scope tests cover both directions; the suite is at 103 tests.

## 0.8.11 — 2026-11-13

- Release assets now include a stable `dsh-syn-config.tgz` next to the versioned tarball, so catalog
  entries and install instructions can point at `releases/latest/download/` without going stale.
- Privacy and security pass before release: tracked tree, full history, npm tarball, public snapshot,
  configuration repository and deployed profile all re-scanned; no plaintext credentials, personal
  paths or private repository identifiers found.

## 0.8.10 — 2026-11-12

- The bundled skill is model-only (`userInvocable: false`); `/syn-dsh` is the single slash entry.
- CI runs on ubuntu, macos-15 and windows across Node 20 and 22; releases are tag-driven, publish
  with npm provenance and create the GitHub release themselves.

## 0.8.9 — 2026-11-12

- Packaging smoke test (pack → unpack → import outside the checkout → icon contract).
- `publish-check --deep` reports private tokens in old commits.

## 0.8.8 — 2026-11-12

- Release page rewritten for users, in English and Chinese.
- `docs/ROADMAP.md` separates long-term necessities from nice-to-haves.

## 0.8.7 — 2026-11-12

- Privacy pass: tree gate unchanged, history reported, module docs renamed to the shipping package.

## 0.8.6 — 2026-11-12

- `icon` in the package manifest, so the host renders the shipped artwork on the plugin card.
