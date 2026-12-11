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

Codex records turn boundaries as committed rollout `event_msg` items. A live
`task_started` identifies the active turn. Its `task_complete` or `turn_aborted`
returns the session to ready, including from that turn's approval or question.
Other turns, historical records, startup gates and shutdown retain their own
state. Sync listener throws and returned Promise rejections during a rollout
status transition or its deferred fallback preserve turn bookkeeping. The live
session emits one content-free `codex_turn_observer_failed` warning on its
first such failure. A delayed initial-ready hook cannot release input into the active turn.
If an existing fresh rollout prefix is unreadable, exceeds the bounded scan, or
contains unparseable records, Elwood emits a content-free transcript diagnostic.
The initial hook keeps queued input held until a verified turn end, an unblocked
Stop, or a rendered turn end establishes readiness.
Status decisions identify the record as `rollout_turn_started` or
`rollout_turn_ended` (C-CODEX-30).

A live record can change status only while the reader can verify the same
owner-controlled regular file. At fresh startup, an unreadable or malformed
prefix leaves turn ownership uncertain. Elwood reports a content-free diagnostic
and holds hook-driven initial readiness until independent evidence establishes
that the session can accept input.

If records are unavailable, the adapter uses the unblocked Stop hook and the
working indicator, idle composer and interrupt banner in §5.3. A Stop handler
can continue the turn. The adapter scans committed live records with the bounded
per-pass budget before applying a fallback end. Once a rollout has shown a turn
start, its Stop or rendered end allows 750 ms for the matching record before
taking effect. New work supersedes a pending screen end. The terminal drain budget is
reserved for PTY exit.

A turn Codex rejects (for example an unknown model) fires no `Stop`. Its only
evidence is the committed transcript's `event_msg` `task_complete` record whose
`error` is an object, tagged with the turn's `turn_id`. For ergonomic turns that
record is the turn's boundary instead of `Stop` (§5.8).

### 7A.4 Non-Hook Transcript Activity

Current Codex hooks do not cover every TUI-visible activity. Reasoning/status
updates and non-shell/non-MCP tools such as web search can appear in Codex's TUI
and transcript without triggering `PreToolUse` or `PostToolUse`.

Elwood must document this limitation and provide a live-only transcript
observation event. The event may summarize transcript item kind, label, and text,
and may include the raw item for immediate in-memory rendering. Elwood must not
persist raw transcript items or derived prompt/tool content in Elwood state.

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
