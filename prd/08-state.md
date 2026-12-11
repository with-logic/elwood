## 8. State And Persistence

### 8.1 State directory

By default, Elwood stores session metadata under:

```text
<cwd>/.elwood/
```

Callers may override this with `stateDir`. Relative `stateDir` values MUST be
resolved to absolute paths before state is written or read, so equivalent path
spellings address the same session store. When Elwood initializes the default
project-local state directory, it should create `.elwood/.gitignore` when that
file does not already exist. Elwood MUST NOT overwrite an existing gitignore
file and MUST NOT create gitignore files in caller-provided custom state
directories unless a future explicit option asks it to. The default ignore file is
fully written before installation, which must preserve a concurrently created
file. Failed installation must not leave an empty or partial default ignore. A complete
published ignore is retained if later installation cleanup or directory syncing
fails, since another start may already rely on it. Existing entries must be
regular files, never symlinks, and their directory is synced before setup accepts them. Successful syncs
may be reused for up to 32 unchanged file/parent observations per process; changed
observations and failed syncs are never retained. This does not cache safety checks.
The default ignore’s parent path must also pass the owner, mode-bit, sticky-bit,
and private-primary-group lookup checks used for CLI workspaces (§12A.5), including
link targets. These checks prevent replacement by other users; they do not inspect
ACLs or isolate another process running as the same user or root.
The default `.elwood/` directory and generated `.elwood/.gitignore` should be
readable by normal local tooling, while session-specific subdirectories remain
private.
A state directory is made only while the session's `cwd` exists, and `cwd`
itself is never made. One at or under `cwd`, the default `.elwood/` or a
caller-provided `stateDir`, is made only below it, one directory at a time,
however either path is spelled (in another letter case on a case-insensitive
volume, or through a symlink). A caller-provided `stateDir` elsewhere is
created with its missing parents, and `cwd` is checked again once it, its
`sessions` directory, and the new session's directory are made: if `cwd` was
removed meanwhile, every directory that setup made is removed again, except one
another start has put its session directory in, and the start fails, with the
`cleanupErrorCode` of any directory that could not be removed. A start that
finds a directory removed under it by such a start makes it again while its own
`cwd` exists. The `sessions` directory, each session
directory, and every state file are made only inside their existing parent: a
missing parent fails the write with `ENOENT`. So a removed worktree, or a
removed state directory, is never recreated by a start, a resume, or a running
session's later writes. A start fails instead, before its agent is spawned, and
so does a write whose state directory is gone, as when it was in the removed
worktree; a running session whose state directory is elsewhere keeps writing
there (C-STATE-14). If state preparation fails, its empty owned scaffolding is removed.
The default shared state root and `sessions` directory are retained: another setup,
including one without a session ID yet, may already rely on them. Only the failed
attempt's empty named session directory is removed there. A complete published
default ignore is shared configuration and is never rolled back by that attempt.
Custom-state empty scaffolding remains eligible for removal. Cleanup attempts every
eligible directory and preserves the primary setup failure with its first cleanup
code, including inside typed error details.
New sessions check the workspace identity captured before preflight before each
state setup attempt and after it finishes. A CLI launch captures it before private
root setup and carries it into adapter start without recapture. A replacement
observed during private root setup fails before any CLI probe; one observed during
later state setup or handoff fails before PTY launch. Eligible setup directories
are rolled back. Changes entirely between validation boundaries can escape
detection (§4.2).

Custom rollback preserves entries whose parent lookup crosses a foreign-owned or
non-sticky shared writable ancestor, using the existing mode-bit, private-group and
sticky-directory policy. Root-owned sticky `/tmp` remains eligible. These bounded
observations provide no same-user/root isolation or ACL audit.

Before creating or changing state, Elwood MUST reject a symlink at the state
root, sessions directory, or session directory, and reject user-owned symlink
ancestors that redirect those paths. System-owned path aliases (such as macOS
`/tmp`) remain supported. Directory permission changes and generated-file writes
MUST use no-follow descriptors and verify ownership/type before changing them.
Unsafe state paths fail as `state_corrupt` before touching the linked target.
Launch publication, including caller-provided custom state, also requires its existing
parent lookup ancestry to pass the same owner, mode-bit, private-group and sticky-bit
checks as the default ignore parent. It rejects unsafe ancestry as `state_corrupt`
before reading or changing the published file. Missing paths retain their existing
creation or `ENOENT` behavior. These checks do not inspect ACLs or isolate same-user
or root changes.

Directory preparation may transfer its verified no-follow descriptor to an internal
hold without closing and reopening it. On macOS, that hold resolves through the
verified device/inode VolFS namespace even after parent renames; unavailable or
unverifiable lookup fails as `state_corrupt`. Disposing a read-only hold is
idempotent: native descriptor-close failures are contained by disposal and cannot
mask a primary error, and ambiguous descriptor closes are never retried. A close
failure emits at most one bounded Node `ElwoodStateDirectoryCloseWarning` per
process with a fixed content-free message and only `EBADF`, `EINTR`, `EIO`, or
`UnknownError` as its code. Warning delivery and exceptions thrown by host warning
listeners follow Node's normal asynchronous error semantics; the disposal guarantee
does not contain those later host callback failures.
These checks protect against planted checkout paths; they do not isolate a
hostile process already running as the same OS user.

The hook bridge's Unix domain socket MUST NOT live under `stateDir`. Socket
paths are capped near 104 bytes on macOS (`sockaddr_un.sun_path`), so a socket
inside a caller-structured `stateDir` breaks any parent app with nested state
layouts. Instead, each session has a STABLE Elwood-owned private (0700) socket
home directory under the OS temp dir, named by a bounded, collision-resistant
fingerprint of the session's full identity — its `stateDir`, adapter, and session
id — so every start/resume of that session resolves the SAME home even after a
parent restart (the record persists nothing about it), while two sessions that
share an explicit session id in different state dirs get DISTINCT homes and can
never sweep each other's live socket. Each
launch binds a FRESH socket FILE inside that home, so a stale socket is never
reused; the socket path is a per-launch runtime value, embedded only in the generated
private bridge script and never in the session record, so a
recorded socket path can never be trusted. `teardown` removes the whole socket
home (every launch's socket) along with the session directory, so no per-launch
socket can leak undiscoverably across restart/resume cycles. Each Codex launch also
writes its `CODEX_HOME` report (§4.2) into the socket home, named after that
launch's socket file, so a failed first start leaves nothing in the session
directory. The report is removed when its launch's PTY exits, a failed start
included, and teardown removes any that remain with the home. A launch that ends
without teardown — `stop`, `kill`, the agent exiting, or a failed start — removes
its own socket file and then the socket home if that left it empty, so a session
that is never torn down leaves nothing in the OS temp dir; a home that still holds
another launch's socket is kept, and the session's next start or resume
recreates the home. Across separate Elwood
processes, running two live sessions with the same full identity (`stateDir`,
adapter, and session id) is unsupported: the processes share files and socket
homes without a cross-process ownership protocol. Within one process, overlapping
resume and cleanup follow the successor protocol below. A failed start removes
only its own socket file (and the home only once it is empty), preserving any
overlapping launch. `stateDir`
length MUST NOT constrain whether a session can start.

Within one Elwood process, a validated resume attempt revokes the prior launch's
shared-state ownership before asynchronous preflight. A superseded launch may
finish its own runtime cleanup, but cannot overwrite loop definitions or remove
the shared session directory or socket home. Each loop persistence write and
destructive path removal checks the current launch generation at the mutation itself,
including after awaited shutdown work and on repeated shutdown calls. Until resume
succeeds, the prior launch may continue ordinary loop and record persistence, but its shutdown
cannot clear shared loops or files. Its `kill` or `teardown` still stops its own runtime,
but waits for the pending reservation to settle before deciding shared cleanup: a
committed successor keeps its state, while a failed successor permits the predecessor
to finish the requested cleanup before its shutdown promise resolves. A pending
successor does not activate loop timers. Successful activation rereads the latest
durable loop definitions and revokes prior scheduling in the same synchronous commit,
so a successful predecessor cancellation or creation is preserved. Activation prunes
loops that expired since the launch read them as part of the startup publication. An
activation read or prune failure stops the built launch before ownership rolls back,
and rollback restores that prune. If resume fails,
ownership returns to the prior
viable launch only when no newer reservation or launch has replaced that attempt.
A failed overlapping launch therefore preserves the original live launch's cleanup
and persistence behavior. This is an
in-process successor guarantee, not cross-process launch serialization. Allowed root-owned filesystem
aliases use one canonical, validated state identity for launch ownership, runtime
paths, and socket homes; no-follow validation precedes canonicalization. Startup
publication of session records is generation-owned. Bridge scripts and generated
settings instead use fresh per-launch filenames permanently bound to that launch's
PTY. Pending or committed successors never redirect a predecessor's hook policy. A failed
attempt restores each prior file only while it still owns the reservation and the
file still contains that attempt's exact published bytes. A newer predecessor
record or loop update, even one whose bytes match the attempt's, or a newer
generation is preserved. If a predecessor updates a file
between two pending-launch writes, that external version becomes the rollback
baseline for the later write. Pending-launch hook record writes participate in the
same transaction. Superseded or failed generations cannot publish metadata.
Startup and commit-time loop reads and predecessor writes use the same verified
parent identity; only a write to that identity can supersede a pending rollback.

A rollback failure is reported as
`state_corrupt`, not as a successful restoration. Rollback attempts every independent
file restoration, settles the failed reservation and restores the prior viable owner
even when one restoration fails. Failed entries remain eligible for an exact-byte
retry only while no newer generation has replaced that restored owner. Rollback
unlinks are fsync-backed like other state changes. Identity-only CLI cleanup removes
state only when no same-process live launch or pending reservation owns it.

### 8.2 Session record

The schema-version-1 core session record persists only the minimum needed to
resume or tear down a session after
the parent app restarts. The persisted record is deliberately small: everything a
running session needs beyond it is regenerated at each start/resume. Runtime
bridge scripts contain the fresh IPC token and socket path in owner-only files. The persisted fields are exactly:

- schema version;
- `elwoodSessionId`;
- adapter kind (`claude` or `codex`);
- original `cwd`;
- per-adapter resume state: the CLI's own internal conversation id needed to
  resume, and the resolved launch posture (the privilege and tool-policy options
  the session was launched with — `permissionMode`, `allowedTools`,
  `disallowedTools`, `tools` for Claude; `sandbox`, `approvalPolicy` for Codex),
  so resume re-derives its launch configuration and cannot silently loosen
  privileges.

Nothing else is persisted in the core record. In particular it MUST NOT persist session status,
timestamps, warnings, terminal size, the hook bridge
authentication token, the socket path, or any Elwood-owned runtime file paths.
Status and warnings are live-only (§5.7). Runtime artifacts use fresh launch
identifiers beneath the validated session directory and are never read from a stored record. Their filenames remain fixed for
the owning PTY's lifetime, including while a later launch is pending. The socket
HOME is a deterministic function of that same identity (a
bounded fingerprint, §8.1), so every launch resolves the same one without storing
it. The bridge authentication token and the socket FILE inside that home are minted
FRESH on every start and resume and never trusted from disk — a recorded token or
socket path is never read back.

Elwood-generated session directories MUST be private to the current user
(`0700`), and generated settings, bridge scripts, and session records MUST be
written as private files (`0600`) because they can contain local IPC credentials.
State writes MUST be rename-atomic and fsync-backed where the platform supports
it. Crash recovery is a product requirement.
Session records are not intended to be portable across unrelated state
directories. Session IDs are opaque path components: absolute paths, path
separators, and traversal segments are invalid.

Codex sessions keep an optional private `codex-rollout.json` sidecar with the
string fields `nativeSessionId` and `path`. The ID exactly matches the current
native conversation and the path is the absolute transcript path from that
conversation's authenticated `SessionStart` hook. The path has no NUL and is
at most 4,096 UTF-8 bytes. A missing or unusable locator leaves the core session
record valid. Core record publication preserves the sidecar. Resume still uses
the native ID from the core record. Before starting the resumed PTY, Elwood
reads the owner-only sidecar, limited to 32 KiB, and verifies its ID against
the core record. It seeds a forward-only cursor at the end of a regular
rollout owned by the current user and writable only by its owner. The
first native `session_meta` record must confirm that ID within the first
256 KiB of the file. The seeded cursor reads appends only from that verified
file. It delivers newly appended activity after startup commits, even without
a new path-bearing hook. Ordinary hook-based discovery remains available
when there is no usable locator. An absent locator is quiet. An existing
unusable locator or rollout emits one content-free
`codex_rollout_locator_unavailable` warning and warning activity during resume.
Fresh sessions may recover the live first turn boundary when their lazy native hook
first identifies the rollout. This recovery does not republish pre-hook transcript
activity or apply boundaries from resume history (C-CODEX-30).
A launch writes a locator of at most 32 KiB through ordinary state ownership
only after committing. If the hook arrives earlier, it retains the latest eligible report
until commit. A locator write failure reports a content-free warning and
allows the authenticated hook and readiness signal to complete.

Loop definitions are stored separately so existing schema-version-1 session
records remain backward-readable. A versioned loop sidecar under the same
owner-only session directory contains exactly each validated loop's stable ID,
mode, message, fixed interval when applicable, stable jitter, creation time, and
expiration time; it contains no timer, due state, submission state, or prior
phase. An absent sidecar means that the session has no loops. The sidecar uses
rename-atomic, fsync-backed writes under the same crash-recovery rules and MUST
be mode `0600`. On every read Elwood rejects malformed data, a sidecar not owned
by the current user, or any group/world permission bits as `state_corrupt`; it
must never restore or execute those definitions.

### 8.3 What must not be persisted by default

Elwood MUST NOT persist raw PTY input/output, ordinary prompts, terminal
transcripts, hook payloads, hook responses, or conversation content by default.
The exact prompt in a caller-created loop is an explicit, narrow exception: it
is durable automation state in the loop sidecar, not an observed chat transcript.

Hook events are live-only by default. Terminal data is live-only by default.

Parent applications may implement their own logging outside Elwood, but Elwood's
core state must not become a transcript store.

### 8.4 Cleanup

Runtime files needed for resume/debugging are kept by default after `stop`. The
socket home is not among them: `stop` removes it once it is empty (§8.1).
Loop definitions are likewise kept after `stop`, unexpected exit, or process
failure. `kill` permanently removes all loop definitions while preserving the
ordinary session record; a later resume has no loops.

`teardown` removes all Elwood-owned traces for that session, including session
metadata, generated settings/config, bridge route records, sockets, and
temporary files. It must not remove agent-owned global transcripts/auth state or
project/user settings that Elwood did not create.

Native question requests, opaque IDs and answers are live-only (§5.10); none is added to Elwood persistence.
