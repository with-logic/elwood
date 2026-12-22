## 4. Product Architecture

### 4.1 Layers

Elwood has three conceptual layers:

1. **PTY layer.** Starts and owns the shell/agent process, terminal input,
   terminal output, resize, graceful stop, force kill, and process status.
   The PTY layer releases its native descriptors after a child exits and
   when a native spawn fails before handing back a process, and a failed
   start closes no descriptor it did not open (C-PTY-11).
2. **Agent adapter layer.** Adds tool-specific startup, generated config,
   hook bridge, session metadata, and resume behavior. MVP adapters: Claude Code
   and Codex CLI.
3. **Public library layer.** Exposes TypeScript APIs and typed events to parent
   applications.

The PTY layer and a headless xterm.js terminal model are required. Elwood MUST
write PTY output through the headless terminal before inspecting visible TUI
state, warnings, or startup prompts. Elwood MUST send `sendPrompt` and
`sendKeys` input through the headless terminal input path so parent app input,
programmatic prompts, and low-level keys share one terminal control mechanism.

PTY output is submitted to xterm's ordered write buffer without serializing each
chunk behind a separate timer. Adjacent chunks may be coalesced into bounded
render batches of at most 64 KiB, flushing sooner when full or after a 4 ms
scheduling window (subject to host event-loop scheduling); raw byte order is
preserved, while event chunk boundaries and
intermediate frames are not guaranteed. Render observers inspect each completed
batch before subsequent terminal writes are parsed. Real PTY
output pauses at 1 MiB of unrendered UTF-8 data and resumes below 512 KiB, without
dropping output. A paused PTY resumes as soon as its child process exits, and is
not paused again afterwards, so a backlog still draining at exit cannot strand
unread output behind a pause. The high-water mark can be exceeded by the single
chunk already delivered; OS/native buffers are outside this accounting. This is
backpressure, not a total process-memory cap. Disposing the terminal cancels pending render
notifications and settles outstanding write and `settled()` promises.

### 4.2 macOS shell behavior

On macOS, Elwood MUST start the PTY in the user's configured shell in a way that
matches the effective environment of opening Terminal.app and running the agent.
The implementation should use the user's login shell and interactive/login flags
appropriate for that shell. For the common zsh case, this is expected to behave
like an interactive login shell and load the user's normal startup files.

For PTY launches and probes supplied with a captured directory identity, the child checks its initial kernel working-directory identity
before loading profiles and checks the original launch path again after profiles,
before the CLI command. A mismatch refuses launch. Probes also recheck the supplied identity after waiting
for their concurrency slot. A definite directory refusal reports that no command
started; an unobserved start marker or a profile choosing the guard status does
not establish refusal. These are bounded checks:
profiles may deliberately change directories, and a replacement restored entirely
between checks may be missed. After the final check, later CLI workspace-path
resolution, including Codex's `--cd`, can observe a subsequent replacement.
Workspace and executable selection are not atomically bound.

The Codex launch resolves the executable selected by the login shell's PATH to
its canonical filesystem path before handoff. This applies to a PTY start,
resume, and the foreground CLI. Codex can re-execute its own filesystem helper
under macOS sandboxing without depending on the login shell's symlink path.

This interactive login form (`-l -i` for zsh) applies to both the **agent PTY**
and one-shot, non-PTY preflight probes (`--version`, `update`, `--help`). The
same shell startup files MUST resolve the CLI for every lifecycle operation so
preflight, update, launch, and resume cannot operate on different installations.
A probe's shell startup and its command are bounded separately (§9.2), so a slow
profile is not reported as a failing CLI.

Elwood MUST provide diagnostics or tests proving that environment variables from
the user's shell startup are visible to the launched agent process.

Shell startup files can also export `CODEX_HOME`, which moves Codex's
`config.toml`, and can derive it from anything the launch has: the directory the
shell starts in (`$PWD`), whether it has a terminal, or the session's environment
(`ELWOOD_SESSION_ID`). Elwood therefore never reads Codex's home from its own
process environment, and does not ask a second shell, which would have neither
the terminal nor the session's environment. The Codex launch script itself, after
the startup files load and immediately before its handoff to Codex, writes the
`CODEX_HOME` and `HOME` that a child process receives (only exported values,
exactly what Codex inherits), and the directory it starts Codex in (`$PWD`), to a
per-launch report in the session's private socket home (§8.1). If that write
fails, the script exits with status 73 and never starts Codex, and a start that
fails this way rejects with `codex_start_failed` whose `details.phase` is
`"codex_home_report"` and whose `details.path` names the report. The session reads
the report when a model operation first needs it. An operation can start before
Codex does, so a report the launch shell has not finished is waited for within
that operation's deadline, and a deadline that ends the wait rejects with
`details.path` naming the report. The session applies Codex's own rule: a non-empty
`CODEX_HOME`, canonicalized as Codex canonicalizes it (a relative value from the
reported directory, following each symlink before a later `..`, as the kernel
does), else `$HOME/.codex` (an empty `HOME` falls back to the account's home
directory, and a relative one names a path from the reported directory, as Codex
uses `HOME` as given). The session keeps the resulting `config.toml` path, and its configured
default (§5.3 `isDefault`) and `setModel` snapshot and restore (C-CODEX-14) use
only that file. A report that cannot be read, or a `CODEX_HOME` that does not
exist, fails `listModels` and `setModel` with `model_automation_failed`, whose
`details.path` names the report; `setModel` fails before it opens the picker, so
Codex never persists a selection that Elwood could not restore. Elwood does not
fall back to its own environment: guessing would read and restore a file that
Codex might not use. C-CODEX-24.

A session's launch shell marks its handoff to the agent CLI. After the user's
startup files, Elwood's directory and home checks and Codex's home report, the
launch shell replaces itself, with its own `exec` (never a startup file's function
of that name), with `/bin/sh -p`, which reads no startup file and imports no
function from the environment. That shell writes a private OSC,
`ESC ] 7766 ; elwood-launch ; <nonce> BEL`, to its terminal (`/dev/tty`, which a
startup file's redirection of stdout does not move), then replaces itself with the
CLI, which it finds on the `PATH` the startup files exported, as the probes do
(§9.2). The CLI receives the environment the startup files exported, `DYLD_*`
variables included, which macOS strips from `/bin/sh` itself: the login shell
passes them across as arguments, and changes no other variable. So nothing of the launch runs between the
marker and the CLI: the login shell is gone, and with it every startup file's
function, alias and trap. A process a startup file left running in the background
is not part of the launch: it can still write to the terminal after the marker,
and under bash, whose `-c` launch gives it no process group of its own, read from
it. The nonce
is 32 lowercase hexadecimal digits from a cryptographically random source, new for
each launch, so the marker is that launch's alone: output before it that writes the
OSC with any other nonce, by accident or by replaying another launch's marker,
passes as output. The nonce is no secret from the startup files, which run as the
user in the launch shell. Elwood removes the launch's marker from the PTY's output,
whole or split across reads, before the session's terminal, `terminal:data`, or its
startup output sees it. Output before the marker belongs to the startup files, which
can draw a prompt of their own and read the answer from the terminal; output after
it is the CLI's, apart from what such a background process writes. The shell writes
the marker before its `exec`, so the marker does not prove the CLI started: should
the CLI fail to start, the shell's error follows the marker. The readiness
backstop's release (§5.3) falls only on a frame drawn once visible text has followed
the marker, so input Elwood holds never answers a prompt that a startup file's own
commands draw. Control sequences alone, such as the CLI hiding its cursor before it
paints, leave the startup files' screen in place and hand nothing off. Text inside
an OSC or DCS string that output before the marker left open does not count either:
the terminal draws none of it, so the release waits until the string closes and the
terminal draws text. Text a startup file's background process writes after the
marker does count; the release still judges the frame it draws by its holds. A
shell with no terminal to write the marker on, even one a startup file set to exit
on error, still runs the CLI, unmarked, and the release never falls: such a session
holds input until a configured composer or readiness hook makes it ready, as it
would without a backstop. Probes (§9.2) have no terminal and write no marker.
C-PTY-10.

Before the marker, the clean shell reports the CLI's credential values, which Elwood
masks in the startup screen it reports (§5.4). It reports up to 64 of the variables it
exports, which are the ones the CLI receives, startup files' exports included: each
whose name contains `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL` or `AUTH` in any
letter case, and whose value has at least eight characters and no whitespace. It lists
the exported names from `export -p` with `/usr/bin/sed` and drops repeated names with
`/usr/bin/awk`; a system without either, or a shell whose `export -p`, `sed` or `awk`
fails, reports nothing, not even the count below. Each name counts once: `export -p`
prints a value's lines as they are, so a value can repeat another variable's name, and
the repeat must not use up the 64. A value with a box drawing, block element or
geometric shape character (U+2500 to U+25BF) is counted but gets no record, since the
masking cannot match it (§5.4), so its launch stays unreported. For each other value it
writes a record to the same terminal,
`ESC ] 7766 ; elwood-credential ; <nonce> ; <bytes> ; <digest> BEL`: the launch's
nonce, the value's length in bytes, and the SHA-256 digest, in 64 lowercase
hexadecimal digits, of the launch's salt followed by the value. Elwood's own
environment need not show these values: a host started from the macOS Dock does not
see an `OPENAI_API_KEY` that `~/.zshrc` exports, but the CLI does. The shell runs the
system's `sha256sum` (in `/usr/bin`, `/sbin` or `/bin`), or else `/usr/bin/openssl`,
by absolute path, with the value on its standard input, never in a command line; a
shell with neither writes no value records. It hashes the values in parallel and writes
the records itself, one at a time, so they never split one another. After them it
writes the count record, `ESC ] 7766 ; elwood-credential ; <nonce> ; count ; <n> BEL`,
of how many values it meant to report, so a value whose hash failed or printed no
digest, or every value of a shell with neither tool, leaves the count above the
records. The salt is 32
lowercase hexadecimal digits from a cryptographically random source, new for each
launch; it is in the launch's command line and Elwood's memory. No value, salt or
digest is written to a file. Elwood removes each record of the launch's nonce before
its marker from the PTY's output, whole or split across reads, as it removes the
marker, and keeps the first 64 and the count. A record with another nonce, or one
whose tail is malformed, passes as output, and so does a record that another process's
output splits: macOS can split a write to the terminal while Elwood's reader is behind,
and a startup file's background process can write in that gap. Until it has a count
equal to the records it kept, Elwood holds the launch's credentials unreported (§5.4):
before the count arrives, while the startup files still run; when the count is above
the records, after a failed hash or a split record; and for good, with no count. Reporting takes the shell
about 20 milliseconds for 17 values and about 50 for 64 before the CLI starts.
C-PTY-10.

### 4.3 Claude settings behavior

Elwood MUST NOT mutate `.claude/settings.local.json` by default.

For each Claude session, Elwood generates a session-scoped settings file or JSON
object containing only Elwood's necessary overrides:

- hook bridge handlers for every Claude hook event;
- any session-specific environment/settings required for routing.

Elwood launches Claude with Claude Code's `--settings <file-or-json>` mechanism
and relies on Claude Code's native settings merge precedence. Omitted keys in
Elwood's generated settings must leave user, project, and local settings intact.
Requested permission mode and allowed/disallowed tool policy may be supplied as
Claude CLI flags instead of generated settings when Claude exposes a stable flag
for that policy.

Decision note: Claude currently advertises both camelCase and kebab-case aliases
for tool-policy flags, but Claude's bundled docs and older CLI references name
`--allowedTools` and `--disallowedTools`. Elwood uses those documented camelCase
flags to maximize compatibility. The tool rule list is encoded as one
comma-separated flag value because current `claude --help` explicitly accepts
comma-separated or space-separated tool lists.

Beyond the allow/deny rule pair, `tools` exposes Claude's `--tools` flag — a
true allowlist over the built-in tool set where only the named tools exist
and newly added CLI tools default to absent. An empty `tools` array encodes
`--tools ""`, which Claude documents as disabling all tools. `allowedTools`/
`disallowedTools` govern permission rules; `tools` governs existence.

### 4.4 Codex configuration behavior

Elwood MUST NOT mutate `.codex/config.toml`, `.codex/hooks.json`,
`~/.codex/config.toml`, or `~/.codex/hooks.json` by default.

For each Codex session, Elwood generates only Elwood-owned runtime files under
the Elwood session metadata directory, then launches Codex with session-scoped
`--config` overrides that install hook bridge handlers for every supported Codex
hook event. Elwood reserves `features.hooks=true` to enable hooks and selects the
session-scoped trust argument described below. User, project, managed, and system
Codex config must still merge through Codex's normal precedence rules.

Decision note: `features.hooks=true` is treated as Elwood-owned configuration,
not caller configuration. Without it, some Codex versions can parse hook config
without running hooks, which would make Elwood observe less than the parent app
expects. Elwood-owned hook command overrides may be emitted before caller
`configOverrides`, but `features.hooks=true` and the legacy trust override (when
used) MUST follow caller overrides so callers cannot accidentally disable the bridge.

Codex hook trust is a Codex security feature, but Elwood is not useful without
trusted hooks. Elwood MUST always allow Codex hooks to run. When the installed CLI
advertises `--dangerously-bypass-hook-trust`, Elwood uses that flag alone for hook trust.
Otherwise it appends the legacy `-c 'hookTrust="trust-all"'` override.
If Codex still shows an interactive `Hooks need review` prompt, Elwood MUST select
the numbered option whose label is `Trust all and continue` through PTY input;
it must not assume that option always has the same number.
Prompt detection MUST operate on raw PTY output, including ANSI-styled and
cursor-addressed full-screen output where menu text may arrive as `2.Skip`
rather than as line-oriented `2. Skip` text.

### 4.5 Environment fidelity

An Elwood session MUST behave like the same agent launched from the user's own
terminal in the same working directory, plus Elwood's additive instrumentation.
Concretely:

- Sessions launch through the user's login+interactive shell in the caller's
  `cwd`, inheriting the parent process environment plus Elwood's own session
  variables (such as `ELWOOD_SESSION_ID`).
- Elwood MUST NOT modify, move, or shadow user-owned configuration: user and
  project Claude settings, `CLAUDE.md`/`AGENTS.md`, skills, MCP configuration,
  and Codex `config.toml` all load exactly as they would without Elwood. The
  one exception is state the CLI itself owns: when Elwood declines Claude's
  auto-mode setup offer (§5.1), Claude records the 7-day `Not now` snooze
  (`autoModeEnvSetup.dismissedAt` in `.claude.json`), exactly as it does when
  a human presses Escape. A later standalone Claude session then also skips
  the offer until the snooze lapses.
- Elwood's hook wiring MUST be additive. User-configured hooks for the same
  events continue to run alongside Elwood's bridge hooks. For Claude this holds
  because `--settings` is a merged settings source; for Codex this holds
  because CLI `-c hooks.*` overrides combine with `config.toml` hook groups
  (verified against codex-cli 0.142).
- Known deviations MUST be documented rather than silent. Current deviations:
  Codex hook trust is bypassed inside Elwood sessions because the selected
  hook-trust argument applies to the whole session, so
  a user hook that Codex would normally prompt about runs without a prompt; and
  caller-provided `settingsOverrides` (§5.1) may intentionally shadow
  project-level Claude settings keys because the generated `--settings` file is
  a high-precedence source.
