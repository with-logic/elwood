# Low-level session API

Purpose: the full control surface under `ClaudeSession` / `CodexSession`, for
callers who need more than `send` and `stream`.

`ClaudeSession` and `CodexSession` are the primary API. Each delegates the
operational and lifecycle methods of the low-level session and exposes the raw
session object (for `elwoodSessionId`, `cwd`, `terminal`, `readScreen()`, and
`statusDecisions()`) as `session.session` after startup. The eager
`startClaude` / `startCodex` factories below are deprecated but remain
available; the examples use them to show every option in one place.

## Claude

```ts
import { startClaude } from "@with-logic/elwood"; // deprecated; prefer `new ClaudeSession(...)`

const claude = await startClaude({
  cwd: "/path/to/project",
  autotrust: true,
  persona: "You are a terse reviewer. Prefer diffs over prose.",
  hooks: {
    PreToolUse(event) {
      if (event.tool_name === "Bash" && event.tool_input.command.includes("rm -rf")) {
        return { permissionDecision: "deny", permissionDecisionReason: "Dangerous shell command." };
      }
      return undefined;
    },
  },
});

await claude.sendMessage("Implement the next PRD slice.");
```

Claude launches through the user's interactive login shell with generated
session-scoped settings passed via `--settings`. Elwood does not mutate
`.claude/settings.local.json`. `startClaude` also accepts `model`, forwarded
to Claude's `--model` flag, and `reasoningEffort`, forwarded to `--effort`.

On supported Claude `sendMessage`, `sendPrompt`, and `sendGuidance` calls,
`{ sendId: "request-42" }` identifies the caller's submission when Elwood can
match the authenticated hook. The activity includes the exact API text and
the untouched `nativePrompt`. See [the event contract](../prd/05-api/5.4-events.md).

Without a verified API match, Claude `user_message` activity can display the body of a supported native paste
and include `nativePrompt` with the delivered envelope. `promptProvenance`
reports `input: "pasted"` and `origin: "unknown"` for that case. The body retains
Claude's transformations, so callers may need their own original text when
exact bytes matter. See [native paste presentation](cli-behavior.md#claude-native-paste-presentation).

## Codex

Pass `{ sendId: "request-42" }` to `sendMessage`, `sendPrompt`, or
`sendGuidance` to correlate supported text sends with a matching Codex
`UserPromptSubmit` hook. Its `user_message` carries the original API text,
the exact `nativePrompt`, API paste provenance, and the caller ID. It
can omit these fields when composer ownership or the hook match is uncertain.
See [the event contract](../prd/05-api/5.4-events.md) for eligibility.

On both adapters, listen for `delivery` to get one receipt for a resolved
low-level send with a valid `sendId`. A `delivered` receipt carries the native
turn ID. Hook-confirmed receipts follow the matching `user_message` activity.
A retained Codex receipt confirmed through the rollout follows the matching
native transcript record and may have no `user_message` activity. An
`unconfirmed` receipt means Elwood lacked confirmation. Ordinarily the send
promise still resolves after PTY submission.
[Delivery receipt contract](../prd/05-api/5.4-events.md#delivery-receipts)

```ts
import { startCodex } from "@with-logic/elwood"; // deprecated; prefer `new CodexSession(...)`

const codex = await startCodex({
  cwd: "/path/to/project",
  model: "gpt-5.3-codex",
  approvalPolicy: "never",
  autotrust: true,
  hooks: {
    PermissionRequest(event) {
      if (event.tool_name === "Bash") return { behavior: "allow", message: "Approved by policy." };
      return { behavior: "deny", message: "Only Bash is allowed in this mode." };
    },
  },
});

codex.on("codex:transcript", (event) => {
  console.log(event.summary.kind, event.summary.label, event.summary.text ?? "");
});
```

Codex uses session-scoped `-c` overrides for hooks. Elwood enables hooks with
`features.hooks=true` and trusts them with the advertised bypass flag or, on
older CLIs without the flag, the `hookTrust="trust-all"` override. Remove any
explicit `hookTrust` entry from `configOverrides` for Codex 0.175.0, which rejects
that CLI override. If Codex still shows a hook-review prompt, Elwood answers it
through the PTY. `reasoningEffort` is forwarded as
`-c model_reasoning_effort=<value>` and validated against Codex's enum before
spawn.

When Codex records a provider-policy stop, the `turn_failure` activity has
`label` and `turnFailure.category` set to `"provider_policy"`. Hosts can display
`turnFailure.message` for this category. Elwood supplies the fixed text
"The provider stopped this turn under its policy."

## Common surface

Both sessions satisfy the exported `ElwoodAgentSession` type. It covers shared
events, I/O, commands, loops, lifecycle, and dashboard stats. The interface below
shows common calls. [Dashboard stats](embedding.md#session-stats-snapshots)

`ready` marks input availability. The final reply can arrive later through
`activity`. When native transcript evidence identifies final reply text, the
`assistant_message` event carries `final: true`. The marker describes the reply
text. Track hook results and the turn lifecycle separately. Use `turnId` when
available to associate the message with its turn. If `final` is omitted,
finality is unknown.

Listen for `warning` with `code: "usage_limit_reached"` for explicit quota
rejections. The same observation appears in `activity` with kind `warning`,
label `usage_limit_reached`, and the full warning in `raw`. Check `agent` to
read each adapter's fields.

- `claude` carries Claude's message, `limitName`, `nativeLimitType`, and
  `resetsAtUnixSeconds` when available. Use `turnId` when present to associate
  the denial with a prompt.
- `codex` carries the native reason in both `nativeLimitType` and the warning's
  `raw` field. The warning's `message` is Elwood's description of that reason.
  `activity.raw` contains the full warning. The warning also carries optional
  `limitId` and `limitName`, plus separate `primaryResetsAtUnixSeconds` and
  `secondaryResetsAtUnixSeconds` when supplied. Codex snapshots omit the turn
  identity and which window rejected it.

```ts
interface ElwoodAgentSession {
  readonly elwoodSessionId: string;
  readonly cwd: string;
  readonly status: "starting" | "running" | "ready" | "blocked" | "stopped" | "exited" | "killed" | "torn_down";
  readonly terminal: ElwoodTerminal;

  statusDecisions(): readonly ElwoodStatusDecision[];
  getStats(): Promise<SessionStats>;
  readScreen(options?: { readonly scrollback?: boolean | number }): Promise<ElwoodScreen>;
  waitForStatus(match: (status: ElwoodSessionStatus) => boolean, timeoutMs?: number): Promise<ElwoodSessionStatus>;
  waitForActivity(match: (event: ElwoodActivityEvent) => boolean, timeoutMs?: number): Promise<ElwoodActivityEvent>;

  sendPrompt(prompt: string, options?: SendPromptOptions): Promise<void>;
  sendMessage(message: string, options?: SendOptions): Promise<void>;
  sendGuidance(message: string, options?: SendOptions): Promise<void>;
  sendKeys(input: string | Uint8Array): Promise<void>;
  resize(size: { cols: number; rows: number }): Promise<void>;
  interrupt(options?: { readonly timeoutMs?: number }): Promise<void>;
  compact(options?: { readonly timeoutMs?: number }): Promise<void>;
  listModels(options?: { readonly timeoutMs?: number }): Promise<readonly AgentModelOption[]>;
  setModel(id: string, options?: { readonly timeoutMs?: number }): Promise<void>;
  listQuestions(): Promise<readonly ElwoodQuestionRequest[]>;
  answerQuestions(requestId: string, answers: readonly ElwoodQuestionAnswer[], options?: ElwoodQuestionAnswerOptions): Promise<void>;
  createLoop(request: ElwoodLoopRequest): Promise<ElwoodLoopSnapshot>;
  listLoops(): Promise<readonly ElwoodLoopSnapshot[]>;
  cancelLoop(loopId: string): Promise<void>;
  stop(): Promise<void>;
  kill(): Promise<void>;
  teardown(): Promise<void>;
}
```

## Reading the screen

`await session.readScreen()` returns what the terminal shows now as text. It
waits for received output to render first.

```ts
const screen = await session.readScreen({ scrollback: 200 });
screen.lines;      // the live rows, top to bottom, right-trimmed
screen.scrollback; // up to 200 rows above them, oldest first
screen.cursor;     // { x, y, visible } in cells; y indexes `lines`
screen.buffer;     // "normal" | "alternate"
screen.outputLost; // true once Elwood failed to draw received output
```

`lines` is always the live screen, even when your code scrolled
`session.terminal.xterm` back. `terminal.snapshot()` follows that scroll
position instead. For scrollback, the end of a session and privacy, see
[embedding.md](embedding.md#reading-the-screen-as-text).

## Sending input

Native agent questions have a separate control path: subscribe to `question`
events, recover pending requests with `listQuestions()`, and submit a complete
request with `answerQuestions()`. These controls work while an ergonomic turn is
waiting and do not create another user turn. See [questions.md](questions.md) for
the event, capability, validation and input-ownership contract.

Claude and Codex sessions expose workspace trust prompts through `listDialogs()`
and emit typed `dialog` events when verified requests appear or close. Each
request names the exact folder or repository root and lists the native choices
in display order. A Claude request also has `disclosesHooks`. It is `true` when
Claude's prompt disclosed the folder's hooks: trusting the folder runs them, and
`autotrust: true` approves that prompt too. `false` means only that the prompt disclosed
none, not that no hooks run: a Claude older than 2.1.329 cannot disclose them, and a
load row naming settings files alone can enable plugins whose hooks run as the
session starts. Narrow
`request.agent` to `"claude"` to read it. Codex requests have no such field. Both
adapters accept verified choice IDs through `answerDialog()`. The `ElwoodDialogEvent` type defaults to Codex. Pass
`ElwoodDialogEvent<"claude">` for Claude events. See [native dialog discovery](../prd/05-api/5.13-dialogs.md).
With `autotrust: false`, Claude callers can use `answerDialog(requestId, choiceId, options?)`.
The promise resolves when Claude confirms acceptance or when Claude exits after
`No, exit`. Invalid or unavailable requests and answers Claude cannot confirm
reject with the [Claude dialog answer errors](../prd/05-api/5.3-claude-session-api.md).
Codex answers require a verified prompt and automatic trust off (the default). They resolve on native
acceptance, Back, or Quit. See the [Codex answer contract](../prd/05-api/5.13-dialogs.md#codex-workspace-trust-answers).

Codex sessions also list Codex's update offer as a `kind: "update"` request when
Elwood's own skip does not answer it, for example after you type into the
offer yourself. The request carries the native choices, plus the installed and
offered versions when the banner names them. Answer it with `answerDialog()`
and a skip choice, or at the terminal. `Update now` is refused with
`invalid_dialog_answer`; to update, use the terminal. Check `request.kind`
before reading trust fields. See
[Codex update offers](../prd/05-api/5.13-dialogs.md#codex-update-offers) and
[answers](../prd/05-api/5.13-dialogs.md#codex-update-answers).

Raw `sendMessage` is the adapter-neutral chat-loop operation. After first
readiness, it can write to a verified native composer during an active turn.
If either the previous pasted draft or the next operation is a raw message, the
next operation ordinarily waits for a fresh composer repaint showing the draft cleared.
This applies to follow-up prompts, model-picker operations, and messages. An
`inputTarget: "unchecked"` prompt can pass that wait.
An operation still waiting for clearance 15 seconds after its dispatch attempt
rejects with `wait_timeout`. Check the composer before retrying. `send()` and
`stream()` retain their turn-oriented scheduling.

`sendPrompt` uses bracketed paste so multi-line text is submitted as one
prompt. It can overtake readiness-waiting messages and waits for any in-flight
paste and Enter to finish. Before first readiness, the prompt waits for the
configured native composer.

You can queue several Codex prompts immediately. In ordinary mode, after each prompt’s Enter,
Elwood holds the next queued write until a matching native submit hook confirms
the prompt or five seconds elapse. If the deadline passes without a matching
submit, a text-only successor can use a composer that is already verified empty.
It still checks the composer before paste and Enter. An occupied composer needs
fresh evidence that identifies the successor’s paste. Identical draft text
requires empty-composer proof before the paste to identify an occupied successor.
Forced prompts and image attachments still wait for a fresh empty frame. A send with a valid `sendId`
receives its own delivery outcome. Elwood never repastes an
uncertain prompt. Several `delivered` receipts can share the same native
turn ID. Elwood matches each send by its owned paste and Enter and the first matching native prompt text in that
turn. Repeated text under the same ID can remain `unconfirmed`.
Each session has its own queue.

Codex callers can supply `onRetainedDraftBlocked` to `sendPrompt` on either
the public facade or the raw session. The send holds its slot until both a
matching native submit and an empty composer are observed. Elwood can retry
Enter up to three times on the same freshly painted idle draft. After 15
seconds it reports `draft-retained` or `confirmation-pending` through the
callback and keeps the send pending. An `AbortSignal` can cancel the wait.
An opted-in send with a `sendId` can report `delivered` after either Tab or
Enter, including from a verified committed rollout record when the hook is lost.

After first readiness, `await session.sendPrompt(text, { inputTarget: "force", sendId })`
skips only the unfamiliar-target hold. The override requires a settled native
frame with a visible cursor and bracketed paste enabled. Recognized blocking
dialogs and screens on the adapter’s startup denylist, including credential
screens and setup menus, still hold both paste and Enter. A verified composer
clears a retained screen hold. The paste and Enter use one queue slot and
the usual settle delay. Existing draft and attachment checks still apply. A
forced paste on an unfamiliar target does not schedule another Enter.
`sendId` correlates the one submission with its matching native echo and receipt.
The default, `inputTarget: "verified"`, requires a recognized composer. Both
modes use the normal startup checks. An invalid value rejects with
`invalid_input_target` before launch or queue admission.

**`inputTarget: "unchecked"` is for a human's explicit override. It can type into
any screen, including a sign-in screen.** The host takes responsibility for the
target. After first readiness, this mode can paste text or an image without
checking the composer, cursor, bracketed paste mode, or credential and setup
screens. Each image still needs a [native chip increase](images.md#confirmation)
before the next paste or submission. On timeout, Elwood rejects with
`image_attach_failed` and withholds the caption.
Recognized blocking dialogs still hold each write. Elwood sends the usual
bracketed-paste bytes and one initial delayed submission key. It sends Tab only when
a verified working Codex draft offers queueing. Otherwise it sends Enter. The CLI decides
how to interpret those bytes, including any embedded newlines when paste mode
is off. The prompt can pass an ordinary message still waiting for its input
target or for a prior draft to clear. The ordinary send stays queued with its
original receipt, cancellation, and deadline. An active paste, attachment, or
control operation keeps its slot.
The prompt uses one queue slot and supports `signal`. In ordinary mode with `sendId`, Tab reports
`unconfirmed` with reason `untracked` and Enter uses the regular delivery receipt.
A later unchecked Codex prompt can trigger one [retained-draft recovery Enter](../prd/05-api/5.7-codex-session-api.md) after the earlier confirmation expires.
If an unchecked prompt's Tab leaves the full owned draft in the idle composer after its native turn ends, the same send can recover with one Enter.
Before first readiness the prompt uses the normal startup and
composer checks by default.

On a cold start or resume, `sendPrompt(text, { inputTarget: "unchecked", startupWaitMs: 5000 })`
waits up to five seconds from the later of queueing the prompt and the launch
shell handing the terminal to the CLI. First readiness ends the wait early.
After the deadline this prompt may type into any unfamiliar screen, including
a sign-in screen. Recognized approval, trust and question dialogs still hold
input. Other sends retain their own startup policy. Use a nonnegative safe
integer in milliseconds. Zero allows immediate eligibility at handoff.
An invalid duration or a duration supplied for another target rejects with
`invalid_input_target` before launch or queue admission.

At startup and resume, a native bracketed-paste enable, or Claude's startup
or resume `SessionStart`, marks the session ready after 500 ms of quiet CLI
output, once the screen has the composer's layout. A composer whose wording
Elwood does not recognize still counts, and emits one `screen_unrecognized`
warning with `check: "startup_composer"`. Queued input still waits for a verified
composer. The normal startup dialog and effort checks apply.
If the session is not ready and no configured composer has appeared, a backstop
warns 60 seconds after the first frame; `readinessBackstopMs` on a start or resume moves it, to
a whole number of milliseconds from 10,000 to 3,600,000.

An unfamiliar startup screen keeps queued text held until Elwood sees a recognized
composer. The backstop reports missing evidence. If the same unfamiliar target
holds a queued send for two minutes, Elwood warns with `screen_unrecognized`;
at ten minutes the send rejects with `wait_timeout`. The host can use
`sendKeys`, `terminal.sendInput` or `xterm.input` to clear the screen and can
choose whether to retry an expired send.

By default, `sendMessage`, `sendPrompt`, and `sendGuidance` require a settled native
composer at each paste, Enter, and image write. An unfamiliar screen or a host
repaint can hold the write even if the session is ready. A staged composer can
supply target evidence for the Enter. If
the target remains unfamiliar, `screen_unrecognized` with `check: "input_target"`
warns at two minutes. By default the held send rejects with `wait_timeout`
at ten minutes. Raw keys stay available.

Set `inputTargetTimeout: "never"` on `startClaude`, `resumeClaude`,
`startCodex`, or `resumeCodex` to keep sends queued while the input target is
unfamiliar. The two-minute warning still fires once for the hold. A send
resumes when the native composer is verified and the queue can write. The
same option on an individual send overrides the session policy. Use
`"default"` for the ten-minute expiry. The session policy is supplied again
on resume. Draft-clearance deadlines and session shutdown still apply.

A `wait_timeout` rejection from `sendMessage`, `sendPrompt`, or `sendGuidance`
is a `SubmissionTimeoutError` (an `ElwoodError`). Its `details.dispatchStage`
reports the furthest PTY write the send attempted. `"none"` guarantees this
attempt forwarded no text, image input, or submit key and can never write
them later, so it is safe to retry. `"paste"` means Elwood handed text or
image input to the PTY write path. `"submitted"` means it handed off the
submit key. Use delivery evidence to determine what the CLI accepted.

Pass `signal: controller.signal` to `sendMessage`, `sendPrompt`, or
`sendGuidance` to cancel a pending send. An already-aborted signal rejects
before queue admission. A malformed signal rejects with `invalid_send_signal`.
An abort rejects with `SubmissionAbortedError`
(`code: "submission_aborted"`) and the same `details.dispatchStage` values.
Wait for `"none"` before retrying or taking over with `sendKeys`. That attempt
cannot write later. At `"paste"` or `"submitted"`, bytes may already be in the
CLI. Existing draft cleanup applies. Aborting after the send settles has no
effect.

`sendGuidance` is for a coordinator intervening in an active turn. It queues
before the session's first readiness and while a blocking dialog is visible.
After the session has been ready once, guidance sent while `running` bypasses
turn readiness as soon as the native composer is verified and the submission
slot is available. It resolves after the text and its Enter are written.

`sendKeys` is the immediate escape hatch and bypasses the control queue. A
string flows through the headless xterm input pipeline, which applies terminal
input semantics. A `Uint8Array` is written to the PTY verbatim; use bytes to
forward a user's real keystrokes from your own terminal UI.

All three send methods accept `images` (see [images.md](images.md)). Slash
prefixed text is sent literally; see [loops.md](loops.md) for `/loop`.

## Commands

`interrupt` cancels the in-flight turn with a programmatic Escape. Once the
session has reached initial readiness it writes Escape immediately when the
session is `running` or `blocked`, then resolves once the session is `ready`
again, or rejects with `interrupt_failed` after `timeoutMs` (default 10 s).
Leave room for the screen to look finished plus 5 seconds: that is how long Elwood
waits for a missing end record before it trusts the screen.
With no turn in flight it resolves without touching the terminal. Concurrent
calls coalesce into one interrupt sequence. Claude retries once 250 ms after the
first Escape write settles if the session has stayed `running`. The retry is
skipped if caller input or another submission intervenes, an unblocked
`Stop` ends the interrupted turn, or a held `Stop` awaits its queued turn’s
first main `PreToolUse` under a new prompt ID. A main `UserPromptSubmit`
hook also cancels the retry unless Elwood verifies it as the original
prompt or guidance on the same turn. On resume this verification is
unavailable, so even a delayed hook for the original prompt cancels the
retry. Pending output, a question, a dialog, login, a draft awaiting
consumption or cleanup, and a finished screen that waits for Claude's end record
also prevent the retry. The original readiness wait
and timeout still apply. Codex receives one Escape.

`compact` types the adapter's `/compact` command and resolves when the adapter
reports completion through its `PostCompact` hook.

`listModels` and `setModel` drive the adapter's `/model` picker through the
headless terminal. `listModels` returns rows (`id`, `label`, `description`,
`isCurrent`, `isDefault`) and leaves the model unchanged. A non-null `id` can be
passed unchanged as the launch `model` or to `setModel`; `label` is display text.
Claude's `Haiku 5.5` label has id `claude-haiku-5-5`, while `default` remains a
valid alias. Unrecognized labels retain their rows with `id: null`; skip those
rows when choosing a launch value. Codex-specific listings return `CodexModelOption`
rows with non-null string IDs. Legacy Claude display labels still
work with `setModel`. Explicit model choices are forwarded on Claude resume too.
`setModel` switches
the session's model and leaves the user's saved defaults untouched: Claude
applies session-only; Codex persists picker selections into the user's
`config.toml` on its own, so Elwood restores the prior default afterwards via
compare-and-swap and emits `codex_default_model_persisted` instead of
clobbering a file that changed in other ways. Layout drift in either picker
surfaces as `model_automation_failed`.

To enumerate models without holding a session, use the standalone
`listClaudeModels` / `listCodexModels` functions. Each starts a throwaway
session from an Elwood-owned temp state directory, lists, and tears it down
(removing the directory even if startup fails). The probe only opens and
cancels the picker, so it never applies a selection:

```ts
import { listClaudeModels, listCodexModels } from "@with-logic/elwood";

const claudeModels = await listClaudeModels({ cwd: "/path/to/project" });
const codexModels = await listCodexModels({ cwd: "/path/to/project" });
```

They accept `cwd`, `stateDir`, `autoupdate`, `hookTimeoutMs`,
`strictVersionCheck`, and a `timeoutMs` for the picker automation. A start
failure surfaces the adapter's normal typed error; a picker failure rejects
with `model_automation_failed` (a secondary teardown failure is attached as
`cause`). Trust note: both probes start with `autotrust: true` for the given
`cwd`. `listCodexModels` answers that directory's trust prompts automatically.
`listClaudeModels` never answers a prompt whose answer could run the folder's
code. Of Claude's workspace, MCP server, plugin, and skill prompts, it answers
only the plain workspace prompt, which has no load row, from Claude 2.1.329 or
later. It still accepts Claude's bypass-permissions disclaimer, which runs none
of the folder's code. Any other workspace, MCP server, plugin, or skill prompt
it leaves unanswered, and rejects with `claude_start_failed` and a
`details.category` naming what in the folder it declined to trust:

- `"workspace_hooks"`: the load row says a settings file runs commands, or a
  Claude older than 2.1.329, or of an unparseable version, which does not
  disclose hooks, shows any workspace prompt Elwood verifies.
- `"workspace_mcp_servers"`: the load row names MCP servers, or Claude asks to
  use a new MCP server.
- `"workspace_settings"`: the load row names settings files alone. Settings can
  enable plugins whose hooks run as the session starts, and the prompt does not
  show it.
- `"workspace_plugins"`, `"workspace_skills"`: Claude asks to trust a plugin or
  load a skill.
- `"workspace_unverified"`: Elwood cannot verify the painted workspace prompt,
  for example a load row that says a settings file sets environment variables.
  This rejection comes when the prompt's five-second trust budget runs out.

When a load row says more than one, the first category in this list applies.
The folder stays untrusted. Point these functions at a directory Claude already
trusts, with no trust prompts left to answer.

Both adapters accept a `persona` start option: an instruction delivered as the
session's guaranteed first user message once the agent is ready, ahead of
anything else queued. It is never persisted and not re-sent on resume.

Input and command methods on a terminated session reject with
`session_not_running`; they never throw synchronously.

Event delivery guarantees, the default terminal size, and persisting/resuming
are in [lifecycle.md](lifecycle.md).
