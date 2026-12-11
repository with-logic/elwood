# Contributing

Elwood is open source, but we do not accept outside pull requests. GitHub
restricts PR creation to repository collaborators with write access or higher.
You are welcome to use and fork Elwood under its MIT license, and to report
security concerns through `SECURITY.md`. Issue creation is limited to repository
collaborators.

The instructions below are for maintainers. This project is spec-first:
`prd/` is the contract for observable behavior, and `CLAUDE.md` (also linked as
`AGENTS.md`) is the implementation guide. Read both before changing code.

## Requirements

- macOS (the only supported platform for v0.1; the unit suite also runs on
  Linux).
- Node.js 24 or newer. `.node-version` pins the major version for version
  managers.
- For end-to-end tests: an installed and authenticated Claude Code and/or
  Codex CLI.

## Setup and checks

For source-checkout Git hooks and repository secret-scanning exceptions, see the
[maintainer guide](https://github.com/with-logic/elwood/blob/main/.github/secret-scanning.md).

```sh
npm install
npm run check
```

On Linux, install `lsof` before running the test gate. On Ubuntu, use
`sudo apt-get install lsof` if `/usr/bin/lsof` is missing.

`npm run check` is the local equivalent of the merge gate. It runs, in order:

1. `npm run build` (emits `dist/`, which the CLI tests and `npm link` need),
2. `tsc --noEmit`,
3. `biome check .`,
4. `scripts/check-lines.ts` (every code file at or below 200 lines),
5. `vitest run --coverage` with 100% line, branch, function, and statement
   coverage.

Pull requests run the four Vitest shards and site checks on Ubuntu. Pushes to
`main` also run the suite on macOS. Each platform check merges its four reports
and enforces the same 100% coverage thresholds.
CI also runs `node --test tests/workflows/*.test.mjs` to check workflow gates,
review triggers, secret-scan ranges, and release re-runs. Run it after changing
the workflows. The release tests run offline, against a local registry that
replays documents recorded from registry.npmjs.org, with the real npm client
wherever the workflow uses it. `npm run check` does not include these tests.

Useful narrower commands:

```sh
npm run typecheck
npm run lint            # or npm run lint:fix
npx vitest run tests/unit/some-file.test.ts
npm run canary          # verify CLI versions with the survey and decision smoke checks
npm run test:e2e        # extended, optional real-agent suite; uses model quota
```

The e2e suite skips any test whose agent CLI is not installed. It starts real
sessions in temporary directories and answers workspace trust prompts for those
directories automatically.

See the [daily canary guide](docs/daily-canary.md) for version selection, a single-case run,
and scheduled-run credentials.

### First execution of test helpers on macOS

macOS checks newly written executables on their first launch. The initial
launch took about 200 ms on an idle machine, with later launches at about 5 ms.
With several processes starting at once, the first launch took 1.2 s. In a
separate full parallel run, the check exhausted the fake keychain's 5 s login
budget.

Use [`writeWarmExecutable`](tests/helpers/warm-executable.ts) for a fake
executable whose first real invocation has a short deadline. It warms up the
file with an exit-only script and writes the actual body in place afterward.

## Making a change

1. If the change is observable by a user, an API consumer, or a second
   implementation (commands, flags, events, output shapes, config, state,
   errors, defaults, limits, security guarantees, conformance criteria), update
   `prd/` first.
2. Implement the smallest matching slice in `src/`.
3. Add or update tests in `tests/`. Conformance tests name their criterion in
   the title, for example `C-CLI-03 resume rejects --cwd`.
4. For a consumer-facing change, add one Markdown file to `changelog.d/`
   with a single bullet describing what changes for the consumer. Use the
   [fragment naming and format guide](changelog.d/README.md).
5. If the real Claude or Codex CLI taught you something a unit test could not,
   record it in `docs/cli-behavior.md`.
6. Run `npm run check`.

## Pull requests

- Use branches in this repository. Fork PRs are not reviewed by automation.
- After the first automatic review, post exactly `/review` as a new PR
  comment if another review is needed. Only current maintainers can trigger it.
  Find completed reviews in the PR timeline or with
  `gh pr view <number> --json reviews`. For a skip or failure, read the status
  comment or find the Code review run in GitHub Actions.
- The shared AI review can approve a completed review with no blocker or
  major findings. Required CI checks and branch protections still apply; the
  review workflow does not merge PRs. See [.github/PIPELINE.md](.github/PIPELINE.md).
- Keep pull requests small and focused on one change.
- Do not include secrets, access tokens, credentials, or private data in
  issues, tests, logs, screenshots, or fixtures.
- Describe what changed and why. If the change touches readiness, turn
  detection, trust prompts, resume, or input paths, say how you verified it
  against the real CLI.

Before every push, fetch `origin/main` and check signatures with
`git log --format='%h %G?' origin/main..HEAD`. Every commit in the range must
show `G`. Use an explicit base commit SHA when rebasing or preparing a squash.

Merge one pull request at a time. GitHub requires the branch to include the
current `main`. After each merge, fetch again and update the next approved
branch before queuing it. If Vercel has provided no required status after its
preview run, push an empty signed commit to retrigger it.

## Preparing a release PR

Run `npm version --no-git-tag-version <version>` with the release version. npm
updates the manifest and lockfile without creating a tag. Its version script
moves the existing Unreleased notes into a dated section in `CHANGELOG.md`,
appends the fragments in filename order, and removes the consumed files. It
leaves the Unreleased section empty.

If you update the version in the manifest and lockfile by hand, run
`npm run changelog:release` to assemble the same notes. Commit `CHANGELOG.md`,
the fragment removals, `package.json`, and `package-lock.json` together.

If another fragment lands before the release PR merges, update the release
branch from `main`. Restore `CHANGELOG.md` and `changelog.d/` from the updated
`origin/main`, then run `npm run changelog:release` again. This collects both
sets of notes without changing the proposed version. If local assembly is
interrupted, rerun `npm run changelog:release` before committing. If the
command reports that the changelog changed mid-preparation, restore both inputs
from the updated `origin/main` first, remove
`changelog.d/.tmp-elwood-release-in-progress.json`, and rerun it. For a direct
tag or manual dispatch, run `node scripts/release-changelog.mjs --check` on
the prepared commit before pushing the tag or starting the workflow.

## Local test apps

Two maintainer tools exercise the library interactively:

```sh
# Terminal smoke app, Claude by default.
npm run dev:app -- --cwd /path/to/project
npm run dev:app -- --agent codex --cwd /path/to/project
npm run dev:app -- --cwd /path/to/project --resume <elwoodSessionId>

# Browser debugger on http://localhost:4317 with an xterm.js mirror and a
# structured event inspector.
npm run dev:web
```

They live under `dev/`, outside `src/`, and are not part of the published
package. They are development utilities, so they are typechecked and linted
like everything else but are excluded from the coverage gate.

## Repository map

| Path                        | Purpose                                                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| `prd/`                      | Source of truth for behavior and conformance criteria (one file per section).                       |
| `src/index.ts`              | Public package exports.                                                                             |
| `src/core/`                 | Adapter-neutral session machinery: control queue, status detection, turns, loops, images, warnings. |
| `src/runtime/`              | Shared session base class, startup checks, teardown, and test seams.                                |
| `src/claude/`, `src/codex/` | The two adapters: launch, hooks, transcripts, validation.                                           |
| `src/cli/`                  | The `elwood` executable.                                                                            |
| `src/state/`                | Session records and private sidecar files.                                                          |
| `src/bridge/`               | Local hook bridge server and generated bridge script.                                               |
| `src/terminal/`, `src/pty/` | Headless xterm.js model and node-pty adapter.                                                       |
| `dev/`                      | Local terminal and browser dev apps (not published, not coverage-gated).                            |
| `tests/`                    | Unit, conformance, and e2e suites; `tests/workflows/` holds the `node --test` workflow checks.        |
| `docs/`                     | Guides and the record of empirically learned CLI behavior.                                          |

## Shared local review

Shared review skills and the PR-description helper come from `.crewrc` through
Crew. `npm install` does not run Crew: this package is published, and its
install must run no scripts of its own.

Use a published [Crew release](https://crew.logic.inc/) with project manifests
(0.13+; 0.14.0 verified). Check `crew version` and Git read access to
`with-logic/skills`. The shared procedure supports Codex and Claude Code only.
With another coding agent, such as OpenCode, the shared local review is not
available: report it as not run. The hosted review stays the merge requirement.
Enable the agent if needed with
`crew agents enable codex` or `crew agents enable claude-code`, then run this
from the repository root:

```sh
crew install --latest --json
```

A failure exits nonzero; fix the reported cause and run it again. For a
`no_agents` result, enable your agent with the command above. A zero exit does
not prove that your agent is ready. The preparation checks of each review
confirm it.

Before **each required local review**, the coding agent refreshes again and
verifies the result. The "Required local review" section of `CLAUDE.md` holds
that procedure.

Commit `.crewrc` and its Crew-generated `.crewrc.lock`. Plain `crew install`
retains the locked revision; `--latest` can advance it. Each refresh installs
the current `main` of `with-logic/skills` before this repository reviews the
lock change; the lock then names the revision that ran. The agent does not
discard a lock advance. The author commits it in the pull request under review,
so that reviewers see it, or discards it after the review with
`git restore .crewrc.lock`. After a discard, the installed copies are newer than
the lock until the next `crew install`. If `.crewrc.lock` conflicts with the
base branch, keep the base branch's lock; the next refresh can advance it again.
Downloaded project skills stay ignored; authored and personal skills remain
owned by their authors.
