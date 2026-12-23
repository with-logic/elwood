## 7A. Codex Hook Bridge And Policy

### 7A.1 Required hook coverage

Elwood MUST configure a hook bridge for every documented Codex hook event,
including at minimum:

- `SessionStart`
- `SubagentStart`
- `PreToolUse`
- `PermissionRequest`
- `PostToolUse`
- `PreCompact`
- `PostCompact`
- `UserPromptSubmit`
- `SubagentStop`
- `Stop`

### 7A.2 Typed hook responses

Elwood MUST model Codex hook inputs and outputs as discriminated TypeScript
unions.

- `hook_event_name` narrows the event payload.
- For tool events, `tool_name` narrows known tool inputs for `Bash` and
  `apply_patch`; MCP tools use their raw `mcp__*` names, and other future raw
  Codex tool names are normalized to `unknown:<raw-name>` before dispatch so
  known-tool narrowing remains reliable while preserving a safe generic input
  path.
- `PreToolUse` may deny, allow, allow a rewritten input, or add context
  according to Codex's current supported response shapes. Typed `updatedInput`
  rewrites MUST be authored through a tool-keyed handler such as
  `PreToolUse.Bash` or `PreToolUse.apply_patch`; the event-name
  `PreToolUse(event)` handler form may return permission decisions or context,
  but must not expose `updatedInput`.
- `PermissionRequest` may allow or deny only. Future-only fields such as
  updated input, updated permissions, and interrupts must be unrepresentable.
  Serialized output must put `behavior` and optional `message` inside the
  event-specific `decision` object with `hookEventName`.
- `Stop` and `SubagentStop` may block completion with a continuation reason and
  optional additional context, or return `continue: false` with a stop reason
  and optional additional context.
- `PostToolUse`, `UserPromptSubmit`, `SubagentStart`, `PreCompact`, and
  `PostCompact` are observe-only in Elwood's Codex API until Codex documents a
  stable response contract for those hooks.
- Observe-only or unsupported response states must be rejected by the type system
  and runtime validation. Parent handlers must return `undefined` for no
  decision; an empty object is invalid and must fail open with `hookError`.
- Tool-keyed lookup, for both the exact tool name and the `unknown` fallback, MUST
  consider only OWN properties of the handler map. A tool name that merely matches an
  inherited member resolves to no handler, so a CLI-supplied name cannot reach a
  function the caller never registered for it.

A `SessionStart` must supply a nonblank string `session_id`. An invalid ID
produces `hookError` with category `invalid_input` and leaves the native
identity available for a later valid hook. A valid ID binds to the live
session before Elwood attempts to persist it. A persistence failure emits
the bounded lifecycle observer warning and leaves the live binding intact.

An optional `transcript_path` may be missing or null. Elwood normalizes a
non-string path to null before delivering the hook. Native session and turn
IDs still identify a main-session permission request.

The validated Codex hook event, including nested tool input, is frozen before
parent observation or handler routing. A handler response is detached before
validation, so later mutation of the handler-owned value cannot change it.
Elwood fixes the validated wire reply and Stop blocking decision before result
activity observers run. Observer mutation cannot change policy input, the native
reply, or Stop readiness. Invalid response data fails open with `hookError`
(C-HOOK-23).

Observational hook, activity, hook-error, transcript, and lifecycle listener
failures must not replace Codex hook decisions or skip turn bookkeeping. Each
hook invocation reports at most one bounded, content-free `hook_observer_failed`
warning for its first failed phase. Returned native observer Promise rejections
are consumed without delaying the hook reply; warning delivery failures do not
recurse (C-HOOK-22). The same boundary covers bridge error notifications.
The one-shot initial-ready transition retains its separate C-API-42 fallback
warning and queue-release guarantee for synchronous listener throws. Returned
status/activity observer Promise rejections share the enclosing hook boundary
when readiness fires within `SessionStart`; standalone resume-composer or deadline
readiness instead reports `initial_ready_observer_failed`. Neither delays
readiness or the hook reply.

Decision note: Codex `PreToolUse` and `PermissionRequest` both produce
event-specific JSON under `hookSpecificOutput`, but they do not use the same
inner shape. `PreToolUse` uses fields such as `permissionDecision` directly
beside `hookEventName`; `PermissionRequest` nests `{ behavior, message? }` under
`decision`. Elwood mirrors the current Codex hook protocol instead of normalizing
these shapes on the wire.

### 7A.3 Readiness

For Codex, `Stop` is the canonical signal that a turn completed. If a `Stop`
handler returns a continuation/blocking decision, Elwood must not mark the
session ready. Before an unblocked Codex `Stop` marks the session ready, Elwood
should read the committed live transcript data with one bounded per-pass scan
(the same bounded read the poll timer performs, never the terminal-drain budget
reserved for PTY exit) so parent applications receive transcript-derived turn
activity before the ready transition whenever Codex has already written it.

A fresh root start from the verified live rollout identifies a submission in
the session ledger and projects `running`. An authenticated `UserPromptSubmit`
can identify its physical Enter or establish a hook-only owner. A delayed
predecessor start cannot replace a newer authenticated submit awaiting its
verified start. When a distinct explicit prompt matches the active root ID at
its Enter and submit hook and reports `delivered` (§5.4), an unblocked Stop
while input is clear or a verified completion or interruption of that root
can restore readiness without another screen update. The Enter must still
own the input, including when retrying a held verified completion. This
match grants no new permission clearance. If a permission holds input when
a Stop otherwise matches the shared Enter, `statusDecisions()` identifies
the permission hold as the reason for ignoring the Stop.
Stops check their root and submission at receipt and again
after callbacks and the scan. A Stop for an older or ambiguous owner leaves the
current turn and its queued input held. Before any competing owner is known,
the hook-only fallback requires an eligible root ID (§5.4). Once the verified root completion has
committed and all live input holds have cleared, a stale public `blocked`
status alone cannot prevent the session from reporting `ready`.

A tool permission invocation belongs to the current submission resolved from
the authenticated native turn ID. A permission result, matching tool
completion, or clearance can affect the input hold only while that submission
still owns the invocation. A rendered ending or verified successor prevents
late callbacks from publishing attention for the previous turn. Same-turn
guidance keeps the submission identity. Codex still receives the original hook
decision.

A matching rollout completion or interruption can mark the session ready once
the reader confirms committed EOF. Recheck ownership after transcript delivery
and before applying the end. A successor in the same scan supersedes that end.
The adapter still requires a safe composer for a queued physical write.

A verified live root turn start retires earlier rendered completion evidence.
The new root's rendered fallback requires a working frame from PTY output
received after the verified start, followed by its idle or interruption
frame. A repeated start for that root leaves its working evidence intact.
When the rollout supplies no verified root start, the ordinary rendered
working-to-idle and interrupt-banner rules still apply (§5.3, C-TURN-04).
On a turn whose start Codex reported, both fallbacks apply only if Elwood has neither
confirmed the rollout's end record at committed EOF nor accepted a `Stop` within 5
seconds of the first finished screen (C-TURN-02). A finished screen whose own scan
first reads the start waits those 5 seconds too, without a fresh working frame.

A turn Codex rejects (for example an unknown model) fires no `Stop`. Its only
evidence is the committed transcript's `event_msg` `task_complete` record whose
`error` is an object, tagged with the turn's `turn_id`. For ergonomic turns that
record is the turn's boundary instead of `Stop` (§5.8).

### 7A.4 Non-Hook Transcript Activity

For a fresh root session, the transcript reader can recover private startup
turn state from up to 1 MiB of the verified rollout. It distinguishes a missing
file from an incomplete or unverified prefix. Only committed root boundaries
supply a turn ID. Completing a line that straddles attachment can supply private
startup evidence without replaying that line as a public event. A saved resume
keeps its existing pre-launch offset.

A bounded scan confirms catch-up only at a newline-terminated EOF on the same
verified rollout, after delivering the scan's records. When a read fails, that
poll reports one read warning and supplies no catch-up evidence. The next poll
retries from the last consumed bytes. A structurally valid header for a different
session withholds private startup evidence without reporting a malformed record.

Current Codex hooks do not cover every TUI-visible activity. Reasoning/status
updates and non-shell/non-MCP tools such as web search can appear in Codex's TUI
and transcript without triggering `PreToolUse` or `PostToolUse`.

Elwood must document this limitation and provide a live-only transcript
observation event. The event may summarize transcript item kind, label, and text,
and may include the raw item for immediate in-memory rendering. Elwood must not
persist raw transcript items or derived prompt/tool content in Elwood state.

When a hook names a rollout, Elwood accepts a bounded absolute path and reads
only a regular file owned by the current user with the POSIX group and other
write bits clear. This follows the mode-bit check described in §8. It opens the file without following a final symlink, checks the open
descriptor, and verifies the same file identity for subsequent reads. If those
checks fail, the watcher reports a content-free read error and stops reading
that file. A path that has yet to be created follows the waiting rules in §5.7.

Records from a safely opened file can supply public transcript observations.
A record can drive session actions or update private session data only when it
is fresh and the file's first complete `session_meta` identifies the current
native session. This applies to clipboard cleanup, shutdown commit confirmation,
turn rejection, quota warnings, question handling, and dashboard snapshots
(§5.12). Public observers can still receive replayed records and records with
missing or mismatched session metadata.

Committed assistant commentary is normalized as `assistant_progress` under
§5.4, separately from final `assistant_message` activity. The transcript summary
uses `kind: "commentary"`, `label: "assistant"`, and readable `text` for the
canonical response item, including array-form `output_text` content. Progress
does not establish readiness or complete a caller's turn.

The finalized-Stop input boundary in §6.3 also applies to Codex: late registered
Stop-handler and hook-scoped observer continuations that preserve their async
execution context cannot admit new queue-backed input to the same live runtime
instance after the result is finalized.
Independent callbacks dispatched by pre-existing event sources, session status
changes and their activity, internal queue and loop work, and persistent
transcript polling remain outside that short-lived authority.

### 7A.5 Native questions

The shared question controls in §5.10 support current Codex `request_user_input`
and `request_user_input_async` terminal editors. Committed function-call arguments
provide complete metadata; a matching native editor or queued-question badge is
required before publishing an actionable request. Rejected calls and historical
transcript content never create requests. Mirrors retain the original identities.
A collapsed queued-question badge may show a countdown in seconds after its count. That
timer can tick or disappear between inspection and navigation. The native
question count and surrounding panel must still match.

`request_user_input` publishes one grouped blocking request with ordered prompts,
headers, choices and descriptions. The captured native tool requires nonempty
choices, adds the real selectable `None of the above` option, and accepts optional
notes alongside a selected choice. Elwood exposes that native option with its own
opaque option ID; it may be chosen without notes. Text alone selects that native
alternative and adds the text as notes. Elwood supports these pages through the native
editor, preserving the group until the matching committed tool result confirms
acceptance. Unsupported secret or changed layouts receive no speculative input.
Every question must omit `isSecret` or set it to boolean `false`; `true` and
malformed supplied values reject the complete native request before publication.

Each asynchronous question is an independent queued request, with its own
acceptance unit. Suggested choices use the first 32 native choices, then omit labels exceeding
512 UTF-8 bytes without filling those gaps from later choices. Free text is
available instead of a suggestion. Native question-bearing
async messages remain question metadata even when their phase is `final_answer`;
they never become final assistant activity. Answering opens the confirmed native
editor and uses its question-answer route, preserving other pending questions.
For a queued free-text question, Elwood matches the entire rendered title,
including word-wrapped rows, before locating the answer editor beneath it.
Ordinary composer submission must remain held because it clears queued questions.

Committed native reply envelopes close matching queued requests as answered.
Conclusive local removal closes them as unavailable when no answer is confirmed;
live turn completion/interruption/failure also retires remaining requests. Badge
redraws and countdowns do not invent an expiry deadline. Availability is live-only
and independent of whether Codex continues working. A blocking modal contributes
the existing blocked state; the queued editor does not manufacture a turn boundary.

Question automation retains at most 256 pending native acceptance units and
1 MiB of aggregate UTF-8 candidate metadata, including native identities and
serialized question definitions. Each individual call is also limited to 256
question definitions and 1 MiB of UTF-8 input metadata before normalization.
Retired native identities are retained for replay suppression up to 4,096 keys
and 1 MiB of UTF-8 key data. Exceeding any limit closes exposed requests as
`unavailable`, clears retained candidate/identity state, and disables question
automation for the remainder of that session; it never evicts a tombstone and
then republishes an old request. Raw human input remains available. Ordinary
input remains held for unknown native identities until explicit native turn end;
raw human terminal input remains available. A matching supported editor can still
publish recognized requests. One content-free `question_automation_disabled`
warning and normalized warning activity diagnose budget disablement. Overflow does not
invent an answer, expiry deadline, or turn boundary. Unchanged native redraws
must not republish unchanged candidates or repeatedly copy the request registry.
