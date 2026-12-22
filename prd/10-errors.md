## 10. Error Model

Elwood errors exposed to library callers must be typed and stable. Error names
should be string-literal discriminants.

Initial required error names:

| Error name | Meaning |
|---|---|
| `unsupported_platform` | The current OS is not supported by the implementation. |
| `claude_not_found` | `claude` could not be resolved or spawned. |
| `claude_start_failed` | Claude started but exited or failed before the session was usable, or the session's `cwd` is not an existing directory (C-API-61). `listClaudeModels` also rejects with it when Claude shows a prompt its probe must not answer (§5.3). `details.category` names what in the folder the probe declined to trust, whichever prompt showed it: `"workspace_hooks"` when the workspace prompt says a settings file runs commands, or when a Claude older than 2.1.329, or of an unparseable version, which does not disclose hooks, shows any verified workspace prompt, or when the verified compact `Trust this folder?` layout omits the hook disclosure; `"workspace_mcp_servers"` when the workspace prompt names MCP servers, or for Claude's MCP server prompt; `"workspace_settings"` when the workspace prompt names settings files alone; and `"workspace_plugins"` and `"workspace_skills"` for Claude's plugin and skill trust prompts. It is `"workspace_unverified"` when the probe cannot verify a painted workspace prompt by the end of its five-second trust budget. |
| `claude_update_failed` | `claude update` failed. Best-effort: contained by the autoupdate preflight and surfaced as the `agent_update_failed` warning (never thrown out of `startClaude` when the installed CLI meets the minimum). |
| `claude_not_authenticated` | Startup output or status indicates Claude is not authenticated. |
| `claude_version_unsupported` | Installed Claude version lacks required features. |
| `claude_invalid_reasoning_effort` | `reasoningEffort` was not one of the valid `ClaudeReasoningEffort` values; rejected before spawn. |
| `claude_invalid_readiness_backstop` | `readinessBackstopMs` was not a whole number of milliseconds from 10,000 to 3,600,000; rejected before preflight or spawn. |
| `claude_high_trust_conflict` | `highTrust: true` was combined with an explicit `permissionMode`; rejected before spawn. |
| `codex_not_found` | `codex` could not be resolved or spawned. |
| `codex_start_failed` | Codex started but exited or failed before the session was usable, or the session's `cwd` is not an existing directory (C-API-61). |
| `codex_update_failed` | `codex update` failed. Best-effort: contained by the autoupdate preflight and surfaced as the `agent_update_failed` warning (never thrown out of `startCodex` when the installed CLI meets the minimum). |
| `codex_not_authenticated` | Startup output or status indicates Codex is not authenticated. |
| `codex_version_unsupported` | Installed Codex version lacks required features. |
| `codex_invalid_reasoning_effort` | `reasoningEffort` was not one of the valid `CodexReasoningEffort` values; rejected before spawn (Codex would otherwise fail server-side at the first turn). |
| `codex_invalid_readiness_backstop` | `readinessBackstopMs` was not a whole number of milliseconds from 10,000 to 3,600,000; rejected before preflight or spawn. |
| `codex_invalid_config_overrides` | `configOverrides` was not an array of strings; rejected before preflight or spawn. |
| `codex_high_trust_conflict` | `highTrust: true` was combined with an explicit `sandbox` or `approvalPolicy`; rejected before spawn. |
| `state_not_found` | A requested Elwood session record does not exist. |
| `state_corrupt` | A session record exists but cannot be parsed or validated. |
| `adapter_mismatch` | A resume request targeted a session record owned by another adapter. |
| `resume_unavailable` | A resume request cannot be completed from available session metadata. |
| `pty_start_failed` | PTY or shell startup failed. |
| `hook_bridge_failed` | The hook bridge or IPC endpoint could not be initialized. |
| `input_queue_full` | A live session control queue would exceed 1,024 outstanding operations or 8 MiB aggregate UTF-8 input text; no input or attachment is performed for the rejected operation. |
| `session_not_running` | Operation requires a running process but the session is stopped. |
| `termination_failed` | A stop/kill request could not signal the PTY, did not observe process exit after escalation, or the PTY exited but its process group or its detached descendants could not be confirmed reaped. A PTY signaling failure keeps the underlying message as `cause` and any `errno`/`syscall`/`path` in `details`. Combined signaling failures retain their messages and the first errno-bearing failure's `errno`/`syscall`/`path` when available. When the PTY was not confirmed terminated and its group reap failed too, `details.reapError` keeps the reap's message and `details.reapErrno` its errno when it has one. A failed reap retry, in a `stop()`/`kill()` of an already-signaled or exited session or in `teardown()`, keeps the leader's process-group id as `details.processGroupId`. A retained detached-sweep failure after the leader group is confirmed gone is still reported as a detached-sweep failure. When the detached-descendant walk could not complete, its reason is the `cause` (or `details.sweepError` alongside another termination failure, with its errno in `details.sweepErrno` when available), and `details.unconfirmedProcessGroupIds` lists up to 16 ids of the process groups it could not confirm reaped, the leader's own included when its group was not confirmed stopped; like `processGroupId`, they are diagnostic only and may already belong to another group. Runtime cleanup runs after a failed termination too: a cleanup failure on its own is `termination_failed` with its message as `cause`, and one alongside another termination failure is kept as its message in `details.cleanupError`. When `close()` (§5.8) fails both its stop and its kill, it keeps each one's cleanup message too, as `details.cleanupError` and `details.killCleanupError`. |
| `teardown_failed` | A `teardown()` step failed: the PTY could not be terminated or its process tree, including detached descendants, confirmed reaped, runtime cleanup failed, or Elwood could not remove all owned session files. Every step still runs. `details.causes` lists each failed step's message, and `details.failures` lists each failed step as `{ message }`, adding `code` and `details` when the step failed with a typed Elwood error, so a `termination_failed`'s errno, its reap's, its `processGroupId`, and its `unconfirmedProcessGroupIds` survive teardown. |
| `compact_failed` | A requested conversation compaction did not report completion in time. |
| `interrupt_failed` | A requested turn interrupt did not return the session to ready in time. |
| `model_automation_failed` | The adapter's model picker could not be recognized or driven to completion. |
| `login_failed` | The interactive `/login` re-authentication flow reported an explicit failure or an invalid authorization code. |
| `login_timeout` | The interactive `/login` re-authentication flow did not report success before the timeout. |
| `invalid_input_target` | A `sendPrompt` call supplied an `inputTarget` other than `"verified"`, `"force"`, or `"unchecked"`, or supplied `startupWaitMs` without `"unchecked"` or with a value other than a nonnegative safe integer in milliseconds (C-API-78). Also raised when an owning Stop callback attempts a retained Codex `sendPrompt` or tries to queue `sendMessage`, `sendPrompt`, or `sendGuidance` behind a retained prompt (C-API-81). Raised before the rejected operation enters the queue. |
| `submission_aborted` | A signal cancelled a pending `sendMessage`, `sendPrompt`, or `sendGuidance`. `SubmissionAbortedError` reports the final `details.dispatchStage` (C-API-79). |
| `invalid_send_signal` | A queued send received a signal value other than an `AbortSignal`. Raised before startup, image reservation or queue admission (C-API-79). |
| `invalid_image` | An `images` input is not attachable: an unsupported/absent byte format, empty bytes, a path that is not a readable file, or a total image count/size beyond the documented limits. Codex also rejects a file or byte image that macOS cannot load during the initial check. Raised before any partial input reaches the composer (C-API-44/46). |
| `image_attach_failed` | Elwood did not observe the required increase in the `[Image #N]` chip count before the confirmation timeout, the OS clipboard could not be read or written, an image became unreadable after Codex placed an image on the clipboard, or terminal rendering permanently failed. See §5.3 (C-API-80) for unchecked count comparisons and timeout diagnostics. No text is submitted afterward. A C-API-56 takeover of a staged ergonomic draft before Enter takes precedence and reports `wait_timeout`. (A session that TERMINATES mid-attach rejects with `session_not_running`, like any queued op.) (C-API-44/45/46) |
| `wait_timeout` | A `waitForStatus`/`waitForActivity` call did not observe its condition before the timeout, the PTY rejected a staged-draft cleanup write before successor input, or raw input replaced an initial/replay ergonomic submission before Enter or while awaiting empty-input confirmation (§5.3). For an image draft, this includes confirmation and clipboard restoration after its first physical image paste. The same code rejects queue-backed input admitted from an expired Stop callback/observer context (§6.3), before terminal-state checks even after teardown. Cleanup failures retain the pending draft and use a bounded message without raw PTY diagnostics. |
| `turn_failed` | The agent itself rejected an ergonomic `send`/`stream` turn and reported it through its own failure evidence: a Claude `StopFailure` hook that rejects the turn's own submission (§5.8, §6.1), or a Codex transcript `task_complete` whose `error` names the turn's own `turn_id` (§5.8), such as an unknown model or an API error. The message is the bounded rejection diagnostic of §6.1, or Codex's bounded `error.message`; `details.agentError`, when present, is Claude's `error` name (e.g. `model_not_found`) or Codex's `codex_error_info` kind (e.g. `other`) and is diagnostic only. An empty or absent reply is never this error (§5.8). |
| `invalid_loop` | A loop request or recognized `/loop` command violates the documented shape, interval, or UTF-8 message bounds. |
| `loop_limit_reached` | Creating a loop would exceed 50 unexpired definitions; existing loops are unchanged. |
| `loop_not_found` | Cancellation targeted an unknown or already-finished loop ID. |
| `loop_persistence_failed` | A loop-sidecar write required by creation, cancellation, kill, expiry, or teardown did not complete safely. |
| `loop_submission_failed` | Live loop scheduling or readiness-safe prompt submission failed; details identify only the loop ID. |

A confirmed command lookup failure reports `*_not_found` with `exitStatus: 127`,
the fixed cause ``The login shell found no `<command>` (status 127).``, and no
`stderr` field. Native `ENOENT` retains its native cause and diagnostic fields. A
resolved CLI returning 127 is `*_start_failed`, preserving its stderr and status;
a numeric exit status alone is never proof of failed command lookup.

Hook handler failures are normally surfaced as `hookError` events, not thrown
from the hook bridge path.

Startup errors MUST NOT swallow their underlying cause: `pty_start_failed`,
`hook_bridge_failed`, and adapter start failures carry the underlying error
message in `details.cause`, plus `errno`, `syscall`, and `path` fields when
the underlying error exposes them, so consumers can diagnose environment
failures without instrumenting Elwood internals.

Native question controls add `question_not_found` (no current request with this live ID), `invalid_question_answer` (invalid complete answer batch or timeout option), and `question_answer_failed` (busy, revoked, unsupported or unacknowledged native input). Messages and details do not echo answer text.

Structured workspace trust and Codex update answers use `dialog_not_found` when a request
is unavailable for structured answering, `invalid_dialog_answer` for an invalid choice
(including Codex's `Update now`) or options, and
`dialog_answer_failed` for a reservation, proof, write, or native outcome failure.
The only failure categories are `busy`, `aborted`, `frame`, `terminal_write`,
`terminal_exit`, and `native_acceptance`. See the [Claude](05-api/5.3-claude-session-api.md)
and Codex [trust](05-api/5.13-dialogs.md#codex-workspace-trust-answers) and
[update](05-api/5.13-dialogs.md#codex-update-answers) contracts.

A failed native question answer attempt carries one of the fixed `details.category` values
`frame_wait`, `adapter`, `terminal_write`, `native_acceptance`, or `aborted`, and
a `details.state` of `untouched`, `staged`, or `submitted` (§5.10). Raw native
exceptions and submitted answer values are never retained.

`invalid_speed`: an adapter-specific speed option is outside the values in §5.11; rejects before spawn.
