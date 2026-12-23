# Changelog

All notable **consumer-facing** changes to Elwood are recorded here: new or
changed public API, session/lifecycle behavior, activity/event shapes, and bug
fixes a host application would notice. Internal refactors, test-only changes,
and doc tweaks are omitted. The format follows
[Keep a Changelog](https://keepachangelog.com). Consumer-facing PRs add notes
in `changelog.d/`. Each release collects those notes in a dated version section.

Observable behavior is specified in `prd/`; the conformance criteria that
back each entry are listed in `prd/14-conformance.md`.

## [Unreleased]

## [0.9.27] - 2026-12-23

- Once a Claude turn has text or a tool call, it now ends when Claude records an
  interrupt or an API error, or when its `Stop` hook is accepted, not as soon as the
  screen looks finished. If none comes within 5 seconds, the screen ends the turn with a
  `turn_end_unrecorded` warning, which can now name Claude. An Escape before Claude has
  written anything still makes the session `ready` at once. `interrupt()` no longer
  repeats its Escape while a finished Claude screen waits.

## [0.9.26] - 2026-12-23

- Once Codex has reported a turn's start, the turn now ends when Codex records its end
  or its `Stop` hook is accepted, not as soon as the screen looks finished. A brief
  idle-looking frame while Codex is still working no longer reports `ready`, except
  where a dialog has just closed. If neither comes within 5 seconds, the screen ends the
  turn as before, with one new `turn_end_unrecorded` warning. A turn whose start Codex
  did not report still ends from the screen at once.

## [0.9.25] - 2026-12-23

- Codex 0.180 sessions send the next message after a person approves a command.
  When the earlier message wrapped onto a second row, Elwood mistook it for an
  open menu and held every later message while the session said `ready`. A
  one-line notice below a message, such as `✔ You approved codex to run …`, now
  ends that message whatever the notice says.

## [0.9.24] - 2026-12-23

- Claude and Codex sessions become ready when the CLI turns on bracketed
  paste and goes quiet, even if Elwood does not recognize the composer's
  footer words. A footer with a new model, effort or mode name now warns
  once with `screen_unrecognized` (`check: "startup_composer"`) instead of
  holding the session in `starting`. Dialogs, numbered option lists and
  loading screens still hold. A queued message is still sent only once its
  composer is verified. A Codex session that requests a reasoning effort
  and shows unfamiliar footer words still blocks at the readiness deadline,
  as before.

## [0.9.23] - 2026-12-23

- Codex 0.180 sessions are ready again: Elwood recognizes the status footer when Codex
  writes the model name with a space, such as `GPT-6.3 Astra`.

## [0.9.22] - 2026-12-22

- Let hosts keep Codex sends queued through bounded, ownership-checked Enter recovery until the native submit and empty composer are observed.

## [0.9.21] - 2026-12-22

- Release macOS PTY descriptors when agent sessions end, so repeated starts and exits leave room for new sessions.

## [0.9.20] - 2026-12-22

- Recover verified Codex drafts that outlive a queue-clearance timeout, and release queued sends when the native follow-up message list leaves the composer empty.

## [0.9.19] - 2026-12-21

- Recover a retained Codex queue draft when its owning turn ends and the idle composer still shows Elwood's exact text.

## [0.9.18] - 2026-12-21

- Recover a verified Codex working draft with one Tab retry when the initial queue key is swallowed.

## [0.9.17] - 2026-12-20

- Recover one verified idle Codex draft after a missed Enter so later messages can proceed once the composer clears.

## [0.9.16] - 2026-12-19

- After five seconds without Codex Enter confirmation, Elwood can send the
  next text prompt when the composer is verifiably empty. Forced sends and
  attachments still need a fresh empty frame. A keyed receipt stays unconfirmed,
  and Elwood does not resend the earlier prompt.

## [0.9.15] - 2026-12-19

- Late Codex submit hooks from recently completed turns can no longer confirm
  input or delivery for a newer prompt. Callers still receive the hooks.

- Codex protects newer prompts from stale submit and Stop hooks when it
  recognizes the older turn.

- Codex no longer briefly reports `ready` when a new turn starts as the
  previous turn ends.

- After first readiness, Codex waits for other permission holds to clear
  before reporting a verified turn ending as ready.

- Claude can finish a new prompt when the previous prompt’s guidance handler answers late.

- A delayed Claude `Stop` no longer ends a newer accepted turn, consumes its queued guidance or cancels its interrupt retry.

- Codex can accept the next prompt after a verified interruption ends
  a turn whose permission requests arrived before its submit hook.

- A matching Codex Stop can now release queued input when permission
  requests arrived before the submit hook identified their turn.

- When a delivered follow-up shares the active Codex turn ID, an unblocked
  Stop can restore `ready` while input is clear. A verified turn end can
  restore `ready` after all input holds have cleared. Neither needs another
  screen update.

- Codex waits for the working composer to show the staged prompt before submitting it. A later send can continue after a failed draft disappears.

- Elwood automatically presses Tab when a verified working Codex draft offers
  to queue an explicit prompt. A stuck queued draft can be cleared before
  the next send while preserving caller edits.

- After each unchecked image paste, Elwood waits for the image chip count to increase
  in the verified Claude or Codex composer. Repainting an old prompt with an image
  no longer releases the caption.

## [0.9.14] - 2026-12-19

- Codex accepts the next message after a completed multiline prompt when
  the work summary shows a 24-hour time, including on resume.

- Codex keeps reporting the parent session's replies while subagents run,
  even when their hooks share the parent's session ID.

- Claude skips the delayed interrupt Escape when another submission, raw
  input or a pending question has taken over while the session stays running.

- Codex checks that every image can load before pasting the first. An
  `invalid_image` rejection leaves the composer untouched. A file that becomes
  unreadable after clipboard placement now fails with `image_attach_failed`.

- Codex keeps queued input on hold until turn clearance when an undecided
  permission request has an empty tool name.

- Codex no longer reports ready from a Stop when another root prompt arrives
  during that Stop after the original submit, even if the prompts share a turn ID.

- Codex `statusDecisions()` now records when an input hold prevents a verified
  turn end from restoring readiness. Repeated polls do not repeat the entry.

- Recognize Claude Code 2.1.353's compact folder trust menu, autocompact
  settings prompt and drawn composer placeholders. Folder trust automation
  checks the launch path. The autocompact choice remains with the user.

- Suppress false prompt warnings when a resumed Codex session promptly
  echoes a distinct submission under the active native turn ID.

- If you edit a `send` or `stream` draft after its first image paste and
  before Enter, Elwood stops the remaining image pastes, caption and Enter
  for that submission. Codex finishes any active clipboard restoration.

## [0.9.13] - 2026-12-18

- Codex messages that contain a blank line now submit. Codex 0.175 and 0.178
  draw each blank composer line as one space, and Elwood held Enter on them.

## [0.9.12] - 2026-12-18

- `sendGuidance` enters a running Claude Code 2.1.341 turn right away. Before,
  Elwood held the guidance while Claude's working footer ended in
  `← for agents`, and held further guidance until the turn ended while Claude
  showed its queued-messages placeholder.

## [0.9.11] - 2026-12-18

- Claude messages submit on Claude Code 2.1.341, which hides the terminal
  cursor while a draft is in its input and draws its own. Before, Elwood typed
  the message and held Enter until the input-target timeout.

## [0.9.10] - 2026-12-18

- Back-to-back Codex prompts wait for native acceptance before the next write. If five seconds pass without a matching native submit, the queue waits for a fresh repaint showing an empty composer. A low-level send with a valid `sendId` emits one `delivery` event if it resolves. Prompts without a `sendId` use the same queue and emit no delivery receipt.

- Keep queued Codex questions answerable when a failed attempt only opened the menu. Wait for native menu or closure evidence before releasing that input lane.

- Codex explicit prompts can receive individual `delivered` receipts when the CLI accepts distinct prompts under the same active turn ID.

- Fix selected answers to queued Codex questions whose titles wrap across terminal rows.

## [0.9.9] - 2026-12-17

- Claude Code 2.1.350 folder autotrust now accepts the updated security-guide wording in classic and fullscreen launches.

- Codex provider-policy stops now emit a `provider_policy` turn failure with a fixed message that hosts can display.

- Codex can now submit a free-text answer when the queued question title wraps across multiple rows.

## [0.9.8] - 2026-12-17

- When a native question has closed but the Codex session still reports `blocked`, verified completion of the owning turn now returns the session to `ready` once all input holds have cleared. A visible question or another live input hold still keeps follow-up messages queued.

## [0.9.7] - 2026-12-13

- Codex queued questions remain answerable while the collapsed badge shows
  its countdown.

## [0.9.6] - 2026-12-13

- Idle and resumed Codex sessions accept queued messages after a completed
  multiline prompt leaves a collapsed work summary above the composer.

- Unchecked `sendPrompt` calls can opt into `startupWaitMs` on cold start or resume to send after a bounded wait for first readiness. Recognized dialogs continue to hold input.

## [0.9.5] - 2026-12-12

- `sendMessage`, `sendPrompt`, and `sendGuidance` accept an `AbortSignal` through their `signal` option. Cancelling a send rejects with `SubmissionAbortedError` and reports its final `details.dispatchStage`.

- Claude startup diagnostics redact sign-in and authorization screens even when xterm wraps a credential label inside a word.

- After first readiness, `sendPrompt(text, { inputTarget: "force" })` can submit on a settled unfamiliar screen with a visible cursor and bracketed paste enabled. Recognized blocking dialogs and startup holds, including sign-in and setup screens, still hold input.

- Set `inputTargetTimeout: "never"` on a session or an individual send to keep input queued indefinitely on an unfamiliar screen. The two-minute warning still fires. Queued send timeouts now reject with `SubmissionTimeoutError`. Timeouts and aborts report `details.dispatchStage` as `"none"`, `"paste"`, or `"submitted"`. Stage `"none"` guarantees the send wrote nothing and cannot dispatch after rejection.

- Startup screen diagnostics keep sensitive content redacted when the CLI immediately replaces a sign-in screen.

- After first readiness, `sendPrompt(text, { inputTarget: "unchecked" })` can type into any screen, including sign-in screens. Use it for an explicit human override when the host takes responsibility for the target. Recognized blocking dialogs still hold input. Sends stay serialized. An unchecked prompt can pass a send held for target verification or draft clearance and waits for any active write to finish. Image attachments, cancellation, and keyed delivery receipts remain available.

## [0.9.4] - 2026-12-12

- After startup, `sendMessage` dispatches as soon as a verified native composer can accept input, including while the previous turn is still running. Each paste stays paired with its Enter, and the next message waits for the previous draft to clear.

- Claude sessions report `blocked` while an identified compact question awaits input. An answer, the owning turn ending, or a newer turn starting clears the block. Escape clears it once the terminal confirms the dialog has closed, and a delayed Escape from an older turn cannot clear a newer turn’s block.

- Codex delivers queued messages and guidance in order during a running turn, including when the composer footer shows a thread title or a draft queue shortcut. New informational rows in a verified footer can warn with `screen_unrecognized` and check `composer_footer` while delivery continues. Approvals and unrecognized input screens hold writes.

- Codex automatically answers the legacy trust prompt for its verified launch folder when the path would fill the terminal row. Elwood gives Codex room to draw the complete path and restores the requested terminal size at readiness.

- Claude questions dismissed with Escape now close as `cancelled` when the transcript identifies the failed tool call (PRD §5.10, C-QUESTION-03).

- A late Claude Stop or StopFailure preserves questions owned by a newer submission, including when raw terminal input reuses a prompt ID. A matching failure reaches listeners before queued input resumes (PRD §5.10).

- Claude and Codex sessions now warn when Elwood cannot verify a trust prompt, identify a native option dialog, recognize the startup composer, or parse an open model picker. Each warning identifies the failed check without including screen text (PRD §5.7, C-ATTN-15).

- A failure while observing Claude transcript turn evidence emits a separate content-free warning (PRD §5.4, C-CLAUDE-15).

- `setModel` checks Claude's local command result and Codex's applied thread settings to confirm a live switch. Headless resumes pass the requested model and effort at launch (PRD §5.3, §12A.2, C-API-24, C-CLI-06).

- Claude and Codex can release the first queued message once their input loop is active, native startup output has settled, and Elwood recognizes a composer that can accept input. Trust, sign-in, update, and Codex effort waits still hold input.

- Claude and Codex recognize composer, status and dialog labels across changes in capitalization and spacing. Claude’s post-turn model switch also accepts a reworded ending to its cache warning while leaving hook confirmations to the caller (PRD §5.3).

- Codex now checks the rollout file a hook names before reading it. Clipboard cleanup, turn rejection, and shutdown commit confirmation require a fresh record from the current native session (PRD §7A.4, C-CODEX-23).

- Hosts can list and answer Claude Code’s compact single-choice picker, including its alternative-text editor (PRD §5.10, C-QUESTION-03).

- Claude releases an abandoned question after 30 seconds at its verified idle composer and emits `question_end_unconfirmed` (PRD §5.10, C-QUESTION-03).

- On Claude Code 2.1.341, `setModel` can switch models after a completed turn. Elwood now recognizes the shorter cache warning and waits for the composer to return (PRD §5.3, C-API-24).

- Bash permission activities can now carry the preceding tool call ID when Claude or Codex omits it from the permission hook (PRD §5.4, C-API-12).

- Claude now applies a caller’s answer, denial, or edit to the question that triggered its hook, even when another tool call asks identical questions (PRD §5.10, C-QUESTION-01).

- Claude checks the visible picker's owner before sending each answer key and waits for a fresh native paint after ownership changes.

- Codex sessions warn with `prompt_start_unconfirmed` when five seconds pass after Enter without evidence that the prompt started. The warning includes no prompt text and tells the host to check the composer before resending.

- Claude immediately withdraws a published question when a hook leaves several possible owners for its picker. Answering the old request returns `question_not_found` and sends no terminal input.

- Claude keeps identical question hooks separate when both omit the tool ID or when a mixed-ID pair has different known transcript paths. A caller’s answer or denial applies only when one call can own it.

- Claude `setModel("default")` now recognizes the linked session-only result that marks the resolved model as default.

- Claude keeps queued input with the turn that a caller answered directly, even if a separate permission dialog closes before the turn ends.

- When Escape dismisses a Claude dialog and cancels a staged loop message, Elwood keeps the next send from appending to the cancelled draft. Input proceeds after Elwood verifies an empty composer or the caller takes over.

- Elwood contains failed background paste retries so the host process keeps running.

- Codex now starts when the executable found on `PATH` is a symlink. If it exits
  before readiness, Elwood reports the exit code and any available startup error
  line with credentials masked.

- During active Codex work, guidance waits for its draft to appear before pressing Enter and for the composer to clear before writing the next queued input.

- Codex protects queued input while a tool permission is pending, including when the permission hook has no usable rollout path.

- Codex `setModel` can confirm the requested model from applied settings when the highlighted reasoning level has an unfamiliar label.

- Codex ignores invalid session IDs at startup and retains a valid live ID if saving session metadata fails.

- Codex permission holds now belong to the submission that opened them. A late response from an interrupted or superseded turn can no longer block the current turn.

- Codex can release the automated-input hold for a pending tool permission from its matching verified rollout record, including after a manual interruption.

- Codex still retries a queued prompt and can emit `prompt_start_unconfirmed` when an authenticated `UserPromptSubmit` arrives late for earlier raw terminal input.

- Codex withholds startup evidence when the rollout belongs to a different
  session without reporting the valid session header as malformed.

- Codex ignores an earlier turn's idle or interrupt screen after a later verified turn has started, keeping queued messages in order.

- Codex continues delivering rollout records and turn failures when a turn observer fails. The session reports one content-free `codex_transcript_turn_observer_error` warning per Codex session.

- Codex sessions now follow verified rollout turn starts and endings. A delayed Stop for an older turn no longer releases input queued behind a newer authenticated submission.

- Queued Claude and Codex prompts, guidance, and image attachments wait for a recognized native composer. An unfamiliar live screen warns after two minutes and rejects the held send after ten minutes.

- The status and activity contracts now describe native permission attention and the `rollout_turn_ended` readiness evidence used by Codex after approval clearance.

- Elwood emits a session warning without prompt or screen text when background paste recovery fails unexpectedly.

- Claude and Codex report failed question notifications as `question_observer_failed` and other question adapter render failures as `frame_observer_failed`. Both warnings omit terminal content, and terminal output continues.

- Claude and Codex hold queued input on unfamiliar startup screens until a native composer is recognized. The backstop reports missing evidence. An unresolved startup input target warns after two minutes and rejects the held send after ten minutes.

- Claude and Codex keep queued input off startup setup and sign-in screens when the CLI changes their capitalization. Startup reports still suppress sign-in screen text.

## [0.9.3] - 2026-12-10

- A Codex session takes input again after a person interrupts a question Codex asked before it
  wrote anything. Only the `■ Conversation interrupted` row then sits beneath the wrapped prompt,
  and Elwood read that prompt as a menu, so it never saw the idle composer that releases a
  question's input hold, and every later `sendMessage` stayed queued (PRD §5.3, C-E2E-55).
- On Claude Code 2.1.341, `listDialogs()` lists the workspace trust prompt again, and
  `autotrust` answers the MCP server prompt, so a folder whose `.mcp.json` declares a server
  reaches `ready`. 2.1.341 writes those prompts' footers in lower case (`enter to confirm ·
  esc to cancel`, `enter to confirm · esc to reject`), and Elwood compared them exactly. Every
  trust and question dialog footer, on Claude and Codex, is now matched in any letter case
  (PRD §5.4, C-TRUST-03).
- Codex exec tool calls now carry the command they run as `toolInput`. Codex writes each exec
  call as JavaScript, such as `text((await tools.exec_command({cmd:"…"})).output)` with the key
  unquoted, and Elwood's unwrap only read quoted keys, so every exec `tool_call` carried the
  whole snippet. Elwood now reads the command when the snippet is one of the wrappers Codex's
  model writes around a single `exec_command` call with plain values. A snippet that makes
  several tool calls, has other code, or builds its command with code still carries the whole
  snippet, and so does any other custom tool's input.
- The `unrecognized_startup` activity now masks the CLI's credential values wherever the
  screen shows one whole, as `[REDACTED]`, in any format. Before, only `sk-` shaped keys were
  masked, so a key such as an Azure or gateway key that a CLI showed went out whole. Before it
  starts the CLI, each launch's shell reports to Elwood, for every variable it exports whose
  name contains `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL` or `AUTH` and whose value
  has at least eight characters and no whitespace (64 at most), the value's length and its
  digest with a salt new for each launch. That includes keys your startup files export, such
  as an `OPENAI_API_KEY` in `~/.zshrc`, which a host started from the Dock never sees. The
  system's `sha256sum` or `openssl` hashes each value from its standard input; no value is
  written to a file or put in a command line. Until a launch has reported every value it meant
  to (while startup files still run, after a failed hash, with neither tool, or when a value
  holds a box drawing, block element or geometric shape character), reports carry
  `[REDACTED: launch did not report all its credentials]`. A value shown in part, cut short or
  elided still goes out, as does a shorter value, one with whitespace, one past the first 64,
  or a credential the CLI was not started with. A screen too dense to check, such as one full
  of random punctuation, is reported as `[REDACTED: screen too dense to check for credentials]`.
  Reporting adds about 20 ms to a launch with 17 such variables (PRD §4.2, §5.4, C-PTY-10,
  C-ATTN-06, C-ATTN-11, C-E2E-53).
- Listing and switching Claude models works again on Claude Code 2.1.341. Its `/model`
  picker added a `↑/↓ to navigate` key hint, writes its hints in lower case, and names the
  current model in its fast-mode notice, so `listClaudeModels`, `listModels`, `setModel` and
  `elwood models` failed with `model_automation_failed` once their timeout ran out (20 seconds
  by default). A current model without a dotted version, such as Opus 5, is read too
  (C-API-23, C-API-24).
- A Claude or Codex start or resume on a CLI newer than the newest version Elwood was verified
  on (Claude Code 2.1.341, Codex CLI 0.175.0) now emits one `agent_version_newer_than_verified`
  warning, and its `warning` activity, with the installed version as `installedVersion` and the
  newest verified one as `newestVerifiedVersion`. The session starts as usual: there is no
  attention item, and readiness, input and `strictVersionCheck` are unchanged. Before, nothing
  showed that Elwood was running on a release it had not been tested on (PRD §9.2, §5.7,
  C-LIFE-15, C-E2E-54).
- Declining Codex 0.174 or 0.175's Folder access prompt with Back through `answerDialog()`
  now resolves. Codex draws its Agent Command Center differently by terminal width, and
  Elwood recognized only the 70-column layout, so at its default size or at 40 columns the
  call failed with `dialog_answer_failed`. Queued input stays held on the Command Center as
  before (PRD §5.13, C-ATTN-07, C-E2E-51).
- An answered trust prompt no longer holds queued input past the readiness backstop. Before,
  after Elwood (under `autotrust`) or the host answered a Claude or Codex trust prompt, input
  stayed held until Elwood recognized the CLI's composer, so a CLI that drew a composer Elwood
  could not read never became `ready` and its queued input was never sent. From the backstop,
  a trust prompt that was answered stops holding the release once a frame no longer draws it.
  It is answered by Elwood, by raw input (`sendKeys`, `terminal.sendInput` or `xterm.input`)
  while it is on screen, or by an `answerDialog` call that accepts trust, as soon as the
  answer's keys reach the CLI, without waiting for the CLI to show it took them. An
  `answerDialog` call that declines trust (Codex's Back or Quit, Claude's No) answers
  nothing. Codex's Agent Command Center keeps the hold while it is on screen. The trust
  prompt itself still holds while it is on screen, before or after the release, so nothing
  queued is typed into it, and a prompt drawn again needs a new answer. Such a session's
  backstop now also reports its screen in an `unrecognized_startup` activity, unless another
  recognized dialog is on screen or the host's raw input or `answerDialog` call moved the
  release past the backstop (PRD §5.3, §5.4, C-API-76, C-TRUST-01, C-E2E-50, C-E2E-51,
  C-E2E-52).
- The `unrecognized_startup` activity no longer carries the text of an agent's sign-in
  screen. Once a start has shown one (any page of Codex's sign-in flow, or Claude's API key
  question or login method choice), its `text` is `[REDACTED: start showed a sign-in screen]` in every
  report of that start, at the readiness deadline and at the backstop. Before, only keys
  starting with `sk-` were masked, so Codex's API key page, which shows a key it found in
  `OPENAI_API_KEY` unmasked, could send a key in any other format whole to the host
  (PRD §5.4, C-ATTN-06, C-E2E-49).
- Under `autotrust`, Elwood answers Codex's workspace trust prompt (Folder access, or the
  earlier `You are in` prompt) only when the folder it names is the session's launch target,
  checked against the same launch evidence as Elwood's workspace trust requests. This applies
  to every Codex version: before, `autotrust` answered any such prompt. A prompt that names
  another folder is held for a person exactly as with `autotrust` off: the session reports
  `blocked` and no key is typed. One that names no folder gets no key and is held at the
  trust deadline. A folder path that exactly fills its last row, or has a space where Codex
  wraps it, is also held. If the launch evidence is unavailable, the prompt is held and the
  session emits a new content-free `autotrust_unverified` warning, once. Codex 0.174 and
  later end Folder access in `enter continue · esc back · ⌃c quit`, which Elwood now accepts
  for that gate, so `autotrust` sessions in a folder Codex has not trusted start again
  instead of reporting `blocked`, including in narrow terminals where the path wraps
  (PRD §5.4, §5.7, C-TRUST-02, C-E2E-47).
- A Codex session in a narrow terminal reaches `ready` from its composer again when Codex
  wraps its status footer at a ` · ` separator, which it carries to the next row with the
  item after it. Elwood read that row as not wrapped, so the session waited for the
  60-second readiness backstop, and after an automatic trust answer never became ready.
  With a model that is not a GPT name, the carried directory now also proves the status
  row it left (PRD C-CODEX-26, C-CODEX-28, C-E2E-48).

## [0.9.2] - 2026-12-09

- When the readiness backstop sends a paste to an unrecognized screen, Elwood now
  warns once with `backstop_input_unconfirmed` if the CLI fails to confirm it within
  30 seconds of Enter. A matching `UserPromptSubmit` confirms it. A `Stop` also
  can confirm one pending paste if it does not belong to another observed submission.
  The warning contains no input text. The host decides whether to resend
  (PRD §5.3, §5.7, C-API-77, C-E2E-45, C-E2E-46).
- Codex 0.175.0 sessions can start and take a first turn again. Elwood uses the
  advertised hook-trust flag and sends the legacy `hookTrust` override only to
  CLIs without that flag (C-CODEX-06).
- A `status` listener, or an `activity` listener reacting to a status change, and the
  timers and Promise chains it starts, can now send to the session after a `Stop` that made
  it `ready`. Earlier releases ran those listeners inside the finalized Stop's input
  boundary, so a host that sent from a timer started on `ready`, as Coal Harbor does to
  recheck delivery, got `wait_timeout` ("The Stop input boundary has already completed") on
  every send. Observers of the Stop hook itself (`hook`, its `activity`, `hookError` and
  `hook_observer_failed`) keep that boundary (PRD §6.3, C-HOOK-04, C-E2E-44).
- A session's launch now hands off to Claude or Codex through a clean `/bin/sh -p`. It finds
  the CLI on the exported `PATH`, the way Elwood's version probes already did, and passes on
  the environment your startup files export, `DYLD_*` variables included. It marks the
  handoff on the terminal with a private sequence that Elwood removes, so neither
  `terminal:data` nor the terminal shows it (PRD §4.2, C-PTY-10).
- Before the readiness backstop (next entry), startup screens where a key is a choice now
  hold readiness, and so queued input, against any readiness signal that arrives while one
  is on screen, until the CLI's configured composer follows them. From the backstop, they
  hold input only while they are on screen. The
  startup denylist: Claude's text-style picker, terminal-setup offer, trust question, MCP
  server prompt and checklist, API key question and login method choice, and Codex's
  sign-in screens, update offer and trust prompt. Before, a readiness hook that fired while
  one was on screen could mark the session ready and send queued input onto it. Today's
  Claude and Codex were not seen to fire a readiness hook under these screens, so this guards
  against a version that does. A frame showing the configured composer is never one of these
  screens, so a resumed conversation that quotes one does not delay readiness. The list holds
  readiness, not writes, so `login` before readiness still answers its own login method
  choice.
- When no configured composer appears by the `initial_ready_backstop` (60 seconds by
  default), Elwood now sends held input instead of holding it for good. Queued
  `sendMessage` text, `sendPrompt`, the model-picker commands and Claude's `login` go to
  the first screen without a hold, and the session leaves `blocked`. A new CLI version
  whose composer Elwood can no longer read, as happened with Codex 0.174.0, still gets
  its input.
  - **What still holds input:** recognized dialogs and trust holds, startup automation and
    the menus it declines (Claude's browser-tools prompt and auto-mode offer), visible
    work, a CLI's loading screens, Codex's unconfigured composer for 60 seconds after its
    first frame (a late trust prompt can follow it), and the startup denylist above.
    Elwood waits out its own holds (loading screens, automation, work). A denylist screen
    or a dialog it does not answer waits for you: answer it with `sendKeys`, or
    `answerDialog` for a recognized dialog.
  - **Only once the CLI has started:** a question your login shell's startup files ask
    on the terminal never receives your input. The launch shell marks its handoff to the
    CLI with a private terminal sequence that Elwood removes from `terminal:data` (PRD
    §4.2, C-PTY-10).
  - **After the release:** until the CLI shows its composer or work, a screen with a hold
    holds the Enter and later writes too, and a listed screen makes the session `blocked`
    again. Your own message echoed in the composer does not hold its Enter, even one that
    quotes a listed phrase.
  - Your own `sendKeys` or `answerDialog` calls before the release move it to a full
    backstop after the last of them. `statusDecisions()` names the release, and the
    warning's message says where held input goes. `elwood run` still fails an
    unrecognized startup screen at the 10-second deadline (C-API-76).
- New `readinessBackstopMs` option on `ClaudeSession`, `CodexSession`, `startClaude`,
  `resumeClaude`, `startCodex`, `resumeCodex` and the start-or-resume forms sets when
  the `initial_ready_backstop` warning fires if no configured composer has appeared:
  from 10,000 to 3,600,000 milliseconds after the first frame (default 60,000). Other
  values are rejected before preflight with `claude_invalid_readiness_backstop` or
  `codex_invalid_readiness_backstop`. It is not persisted, so a resume must pass it
  again (C-API-75).

## [0.9.1] - 2026-12-08

- Codex 0.174 sessions work again. Codex 0.174 draws a `─` rule beneath its
  composer, and Elwood 0.9.0 did not recognize the composer above it: the
  session never reached `ready`, queued messages stayed held, turn ends were
  missed, and the session reported that no configured Codex composer was
  recognized. Elwood now accepts that rule when it spans exactly the
  terminal's width. While a reply streams, Codex 0.174 shows
  `← for agents · esc to interrupt` on its hint row, with no working row
  and with its warnings badge sometimes shortened to `⚠ N`. Elwood reads that
  as a running turn with an empty composer. Codex 0.174's Folder access prompt,
  whose footer now ends in `· ⌃c quit`, is not answered under `autotrust` yet:
  in a folder Codex has not trusted, the session waits there for a person.

## [0.9.0] - 2026-12-01

- A new `delivery` event reports, for each `sendMessage`, `sendPrompt` or
  `sendGuidance` call that passes a valid `sendId` and resolves, whether Elwood saw
  the CLI take it: `delivered` with the native turn ID, or `unconfirmed` with
  `untracked`, `unattributed` or `timeout` (15 s). A failing receipt listener
  emits one content-free `delivery_observer_failed` warning per live session.

- A Codex resume with `reasoningEffort` keeps the recorded thread model
  when Elwood can verify it from the rollout. Codex 0.172 otherwise uses
  the configured default model when Elwood forwards that override. An
  explicit model in `configOverrides` still wins. A failed rollout tail
  read emits `codex_resume_model_read_failed` and forward observation continues.

- Claude recognizes an empty composer after the banner and footer scroll out
  in eight- and nine-row panes when the input cursor and both borders remain
  visible. Normal input can resume after a person closes the model picker.

- A Claude background-task notification can carry `promptProvenance.origin: "harness"`
  when its native transcript record confirms the authenticated hook's prompt.

- A `resize` while Claude's auto-mode setup offer shows no longer flips the session
  from `blocked` to `ready`, sends Elwood's Esc into an offer the human has taken, or
  ends Elwood's own decline of it. A resize that takes rows away cut the offer short in
  Elwood's terminal until Claude repainted, and on a loaded machine Elwood read that
  frame as the offer gone. For 300 ms after a resize that changes the size, or after
  the last resize of a drag, no frame counts as settled and the session classifies
  none. So `terminal.settled()`, frame-derived status changes and queued input wait up to that long
  after a resize, in Claude and Codex sessions alike. When the wait ends, Elwood reads
  the screen again without a `terminal:data` event, so a session whose CLI went idle
  inside the wait still reaches `ready` or `blocked` and still ends its turn. That read
  is not output from the CLI, so Elwood never retypes a trust answer or an update skip
  because of it. The repaint wait breaks a resumed session's run of quiet frames,
  so hidden replay frames cannot release suppression and produce a phantom turn.

- Codex model listings and configuration restores recognize TOML escapes in
  quoted config keys and model IDs. Readiness applies the same decoding to a
  reasoning effort set in a config file.

- On Codex 0.134 and later, `listModels()` marks the `model` in the session's
  selected profile file as the default when the picker draws no default marker.
  A missing profile model falls back to the root `config.toml` model.

- A `default` effort footer keeps input held after an unrecognized Codex
  startup screen while Codex is still applying the configured effort.

- Claude keeps tracking caller IDs after an ordinary send queues during a user
  `Stop` hook. The queued send has a reused native ID and retains its native
  prompt activity. Later sends can again carry their own caller IDs.

- A model picker command held on an unrecognized startup screen reports that it
  timed out before the command could be submitted, regardless of which deadline fires first.

- Codex `listModels` and `setModel` handle model descriptions that wrap in
  narrow panes. Listing returns the full description and navigation counts
  each model once.

- Codex `listModels` and `setModel` work again with ten or more models. Codex 0.172.0
  draws picker rows past 9 without a number, and both calls timed out with
  `model_automation_failed`. Elwood now reads such a row as the one after the row above
  it. A window whose first row is unnumbered still fails with `model_automation_failed`,
  because nothing on screen places it.

- `sendGuidance` written during a running turn now carries its `sendId`, the
  original API `text` and `promptProvenance: { origin: "api", input: "pasted" }`
  on its `user_message`, on both adapters. Claude and Codex fire the guidance's
  `UserPromptSubmit` under the running turn's existing ID, and Elwood used to
  treat that hook as unattributable. It also ended `sendId` tracking for the rest
  of the session, so every later send lost its `sendId` too. A hook under an
  existing ID now carries the `sendId` only when its prompt exactly matches the
  one pending guidance. Guidance edited in the composer, two guidance sends
  written before either hook arrives, and any other send under an existing ID
  stay unassociated. A Claude hook Elwood recognizes as a replay leaves tracking
  intact for any newer send.

- A `send()` or `stream()` turn no longer counts output the host draws with
  `terminal.writeOutput()` as the CLI's own output after Enter. Before, a host write
  while the CLI's previous empty composer was still on screen could let the turn
  complete before the CLI showed it was idle.

- Claude `listModels` and `setModel` work again in panes down to about 12 rows.
  Claude 2.1.332 shows one or two items per window below about 22 rows, and both calls
  timed out there with the picker left open and queued input held. Below that, where
  the picker's hint row falls off the pane, they still fail with
  `model_automation_failed`, but the failed operation now sends its own picker an
  Escape, releases queued input once the picker closes, and says the layout could not
  be parsed.

- Claude 2.1.333's native `/fast` notice no longer blocks model listing and selection
  when it pushes the closing hint below a short pane. In a shorter pane, a failed
  operation can still close its picker when the effort row shares a far-right arrow.

- When the Codex readiness deadline passes after a resize, Elwood rereads a
  previously rendered wrapped status footer at its recorded draw width.
  Using the terminal's new width could make Elwood report an unrecognized
  startup screen. Output delivered just after a resize can still match the
  previous width and defer that diagnostic without releasing queued input.

- Survivor cleanup can finish reaping a group after finding a recently started child
  in it. The group must already have received an authorized stop, all live members
  must appear stopped, and the child's verified parent must match the group's
  pre-stop read. Otherwise cleanup keeps the ambiguity error.

- A Codex session using a non-GPT model, such as a custom provider's `llama3.2`,
  can now reach `ready`. Elwood recognizes those names in the status footer when
  it shows the working directory. Previously `startCodex()` and resumes could
  stay `blocked` with `codex-unrecognized-startup` and leave queued prompts waiting.

- Codex `listModels()` recognizes a model ID in a triple-quoted `config.toml`
  value, including basic strings split across continued lines. `setModel()`
  can restore the prior default when multiline instructions contain a Markdown
  link or a line that looks like an assignment. Edits to those instructions or
  to a comment beside a model assignment are preserved.

- A `frame_observer_failed` warning for a frame Elwood observed while a session was
  still starting now reaches a `warning` listener attached once `startClaude()`,
  `startCodex()` or a resume returns, as other startup warnings do. Before, Elwood
  emitted it before the caller could subscribe, so no listener saw it.
- A Codex session that requests a `reasoningEffort` other than `none` now reaches
  `ready` only once Codex's status footer shows an effort label other than `default`.
  Codex 0.172 paints the footer seconds before it applies the session's configuration,
  and applying it discards a Plan mode or model picked before it, so a `/plan` or
  `setModel` right after `ready` could be lost. If the label never appears, readiness
  counts the footer 50 seconds after launch, never before the deadline, and emits a new
  `codex_effort_unconfirmed` warning, so a host waiting for `ready` with
  `waitForStatus`'s default 60-second timeout gets `ready` rather than `wait_timeout`
  when Codex drew its first frame within 40 seconds and no blocking startup dialog holds
  readiness. An effort set by a `model_reasoning_effort` entry in `configOverrides` is
  waited for the same way. If Elwood does not recognize that entry's effort, Codex still
  receives it, but `ready` does not wait, and the session emits a new
  `codex_effort_unrecognized` warning. With neither, a fresh start waits the same way for
  the effort its config files set, the `--profile`'s `<name>.config.toml`, else
  `config.toml`, read at the first frame after the launch shell reports its `CODEX_HOME`,
  just before it starts Codex. A resume waits only for
  `reasoningEffort` or `configOverrides`, because the thread keeps the effort it ran with.
  With no effort, or `none`, `ready` can still come first. The
  `codex_effort_unconfirmed` and `codex_effort_unrecognized` messages name what set the
  effort.

- `startCodex` and `resumeCodex` now reject a `configOverrides` that is not an array of
  strings with the new `codex_invalid_config_overrides` error before preflight runs or
  anything is spawned. A sparse array is rejected too. A string was split into one
  override per character.

- A Claude session no longer reports `ready` while Claude runs guidance that was
  queued when its turn stopped. Claude runs that guidance at once as a new turn,
  and Elwood used to mark the session ready at the first `Stop` and stay ready
  through the new turn. The session now stays `running` until the new turn's
  `Stop`, including while a `UserPromptSubmit` handler is still screening the
  guidance. Guidance the handler blocks, or that a tool call delivered inside the
  turn, holds nothing, and a `Stop` held only for guidance that is then blocked
  becomes ready at once. Input Elwood wrote into the turn whose `UserPromptSubmit`
  never fires holds the `Stop` for at most 2 s. Otherwise, if neither the new
  turn's `Stop` nor Claude's idle composer arrives within 120 s, Elwood releases
  the `Stop` with a new content-free `queued_turn_unconfirmed` warning. A send made
  after `ready` while a user `Stop` hook still runs starts a new turn and holds
  nothing, although Claude reuses the previous turn's prompt ID for it.

- A second Claude `send()` or `stream()` no longer fails with `wait_timeout`
  ("Could not clear the staged composer draft.") when the previous turn completed
  before Elwood saw the empty composer. This was most likely in auto mode. Elwood
  sent clear keys to a composer that was already empty, and Claude repaints nothing
  for them. When the frames after the earlier send's Enter show that Claude took
  its input, Elwood now releases that draft without sending keys.

- `autotrust: true` now approves Claude's workspace trust prompt for a folder with
  project settings or MCP servers. Claude Code 2.1.326 and later add a load row to the
  workspace prompt, `Trusting this folder loads <items>.`, naming `.claude/settings.json`,
  `.claude/settings.local.json` and `.mcp.json`. Elwood treated that row, apart from the
  hooks rows, as unknown prose, so such a session stayed `blocked`. A load row with
  another annotation, such as ` (sets environment variables)`, is still never answered.

- `autotrust: true` now answers Claude's MCP server prompt, `New MCP server found in this
  project: <name>`, with `Use this MCP server`. Claude shows it after the workspace answer
  for a folder whose `.mcp.json` declares a new server. Elwood did not recognize its
  native body or its `Esc to reject` footer, so such a session stayed `blocked` there,
  with the folder trusted and the server not started. Claude's checklist for several new
  servers at once is still never answered.

- `autotrust: true` now approves Claude's workspace trust prompt for a folder whose
  settings pre-approve tool permissions. Claude Code 2.1.329 and later warn `⚠ This
  folder pre-approves <N> tool permissions in <files>:`, list the rules, and add `These
  will apply without asking.` Elwood treated that warning as unknown prose, so such a session
  stayed `blocked`, and `listClaudeModels` waited five seconds to reject it with
  `"workspace_unverified"`. It now rejects at once with the category of the load row,
  usually `"workspace_settings"`. A listed request's `text` now includes the folder's
  rules as Claude draws them. Claude's warnings that the folder adds workspace
  directories or runs a headers helper share that closing sentence and are still not
  recognized, so those prompts stay `blocked`.

- `listClaudeModels` now answers only the plain workspace prompt. It rejects with
  `claude_start_failed` for any load row and for Claude's MCP server, plugin and skill
  prompts, with `details.category` `"workspace_hooks"`, `"workspace_mcp_servers"`,
  `"workspace_settings"`, `"workspace_plugins"` or `"workspace_skills"`. A settings row
  with no annotation is refused too: those settings can enable a plugin whose hooks run
  as the session starts. A workspace prompt Elwood cannot verify now rejects with
  `"workspace_unverified"` after five seconds instead of waiting for readiness to run
  out. List models from a folder Claude already trusts. The probe still accepts Claude's
  bypass-permissions disclaimer, as before.

- `autotrust: true` now approves Claude's workspace trust prompt when it discloses the
  folder's hooks, and Claude then runs those hooks. Claude Code 2.1.329 and later add two
  hooks rows to that prompt, naming `.claude/settings.json`, `.claude/settings.local.json`
  or both. Elwood treated them as unknown prose, so the session stayed `blocked`. The
  `elwood` CLI's `--trust`, on by default, approves it too.

- `listClaudeModels` does not approve that prompt, because its autotrust is implied
  rather than chosen. It rejects with `claude_start_failed` and
  `details.category: "workspace_hooks"`, and the folder stays untrusted. A Claude older
  than 2.1.329, or of an unparseable version, cannot disclose hooks, so on it
  `listClaudeModels` refuses every workspace trust prompt Elwood verifies the same way.
  List models from a folder Claude already trusts.

- Claude workspace trust requests have `disclosesHooks`. It is `true` when the prompt
  disclosed hooks that run once the folder is trusted. `false` means only that the prompt
  disclosed none, not that the folder has no hooks: a load row naming settings files alone
  can enable plugins whose hooks run. `ElwoodDialogRequest<ElwoodAgentKind>`
  is now a union, so narrowing `agent` to `"claude"` exposes the field. With automatic
  trust off, `listDialogs()` now lists that prompt and `answerDialog()` answers it.

- Codex sessions list and announce Codex's update offer as a `kind: "update"`
  dialog when Elwood's own skip does not answer it: after raw caller input
  takes the offer over, after the skip's retries end with the offer still on
  screen, or when the offer has no safe choice. The request carries the banner
  text, the native choices, and the installed and offered versions when the
  banner names them. `dialog` events close it with `cleared` once the offer
  leaves the screen. Claude has no update screen, so Claude sessions never
  report one. **Breaking for TypeScript hosts:** `ElwoodDialogRequest` is now a
  union discriminated by `kind`; check `kind === "trust"` before reading
  `targetPath` or `targetScope`. `ElwoodTrustDialogRequest` and
  `ElwoodUpdateDialogRequest` are exported.
- Codex `answerDialog()` answers a listed update offer with one of its skip
  choices, such as `Skip` or `Skip until next version`. Elwood types that
  choice's digit under the same checks as its own skip and resolves when Codex
  visibly accepts the key. Queued input waits for the configured composer.
  `Update now` and other non-skip choices reject with
  `invalid_dialog_answer` and write nothing; to update, answer at the terminal.
- Claude guidance sent during a running turn now produces its `user_message`
  activity. Claude Code 2.1.332 fires the guidance's `UserPromptSubmit` with the
  running turn's prompt ID, which Elwood had treated as a duplicate. That
  `user_message` carries the running turn's `turnId`, so one Claude turn can
  have more than one `user_message`. Guidance appears once even when an
  interrupt makes Claude screen it again under a new prompt ID.

- Skip the update offer that Codex 0.171 and later show at start and on resume,
  for npm and standalone installs and at narrow widths. Elwood picks `Skip`,
  which records no dismissal in Codex's update state. It writes the key once the
  offer has been on screen for 500 ms, never types it again onto the screen Codex
  draws next, and holds input through that screen without reporting it as
  `codex-unidentified-dialog`.
- Answer Claude questions in a narrow pane. At 60 columns Claude wraps the
  questionnaire footer over two rows once the cursor reaches the Other row,
  `Next` or `Submit`. A checkbox, alternative-text or grouped answer then
  stalled until it failed with `question_answer_failed` and closed the request
  as `unavailable`.
- Codex 0.172 Plan-mode turns settle again. 0.172 draws `Plan mode (⇧tab to
  cycle)` in front of the warnings badge instead of on the status row. Elwood
  did not recognize that footer, so `send()` in Plan mode timed out after
  90 s. Answering a queued Codex choice also no longer fails with
  `question_answer_failed` (`details.category: "adapter"`) when 0.172 leaves its
  hidden cursor after the working row's glyph or elapsed time, or while it still
  shows the previous answer as waiting to be submitted.
- A Codex 0.172 turn that ends while one of its queued questions is still open
  now settles at `ready`. 0.172 draws a question it asks as a `? ` cell under the
  prompt, and Elwood did not read that history as finished, so the session stayed
  `blocked` and `send()` timed out.
- Codex 0.172 questions whose footer wraps onto more rows are recognized: a modal
  question's footer wraps in a pane narrower than about 90 columns, and a queued
  one's at about 60 columns or fewer. Elwood read the footer only on one row, so it
  missed the question: ordinary input was not held for it and `answerQuestions()`
  failed.
- Codex modal questions whose option descriptions wrap in a narrow pane (about 60
  columns or fewer for short descriptions) are listed and can be answered. Elwood
  read each option from one row, so it held input for such a question but never
  listed it.
- Report what a failed question answer reached and what stopped it. A failed
  `answerQuestions` attempt now carries `details.state`: `untouched`, `staged`
  (Elwood started writing the answer but not its submitting key), or
  `submitted`. When the CLI closes the request without accepting the answer,
  `details.category` is now `native_acceptance` instead of `aborted`, which
  stays for the caller's signal, the deadline, raw keys, interruption and
  shutdown. A close Elwood decides itself, such as disabling question
  automation, reports `adapter`.

- Decline Claude's auto-mode setup offer on its own, with Esc (`Not now`), so an
  unattended session no longer stays `blocked` behind it. Elwood waits past the
  offer's input guard and sends Esc up to four times, 750 ms apart. Once the
  offer is gone it emits `startup_prompt` activity with label `auto_mode_setup`,
  and a message held behind the offer then submits. An offer that outlasts the
  fourth Esc leaves the session `blocked` for a human, and raw input on the
  offer leaves it to the human at once. The `startup_prompt_write_failed`
  message no longer promises a retry, which the auto-mode decline does not make.

- Report Claude's auto-mode setup offer, which can appear right after a turn
  ends, as `blocked` with attention label `claude-auto-mode-offer`. A
  `sendMessage` sent while it is visible now waits for it to close. Before, its
  Enter answered the offer and the message was lost. When any Claude dialog
  closes over a paste whose Enter it held, the paste now submits instead of
  leaving the session `blocked`; awaited `send`/`stream` input that raw input
  took over during that hold rejects without its Enter, even if the dialog stays
  open. When a Claude turn ends in auto mode, queued input now waits until
  Claude's idle composer has stayed unchanged for 500 ms, at most 5 s, so an
  offer Claude has mounted but not yet painted cannot take its Enter. This holds
  at widths where the offer's title fits on one row (about 41 columns), and the
  next turn ends the wait. If the 5 s limit releases input from a screen that
  never settled, a content-free `turn_end_hold_expired` warning reports it.
  `elwood run` no longer fails when the offer appears after its prompt's turn
  has ended.
- Initial readiness waits for PTY output the agent has already sent to render,
  including an open synchronized update. A repaint still in progress could
  replace the configured composer Elwood last rendered, and the readiness
  deadline, Claude's `InstructionsLoaded` hook or Codex's `SessionStart` hook
  then released queued input onto the screen that replaced it. A hook, deadline
  or backstop that meets undrawn output now judges the frame it draws, or the
  last frame if that render fails.
- A `status` or `activity` listener that throws while Elwood observes a
  rendered frame, such as one handling a dialog that blocks the session, no
  longer drops that frame's `terminal:data`, its status and attention
  activities, or readiness's view of it. A new content-free
  `frame_observer_failed` warning reports the first such failure in a session.
  A throwing `status` listener also no longer skips that status's `activity`.
- The `initial_ready_backstop` `unrecognized_startup` activity now replaces
  `sk-` API-key-shaped tokens in its screen text with `sk-[REDACTED]`, including
  a key wrapped across rows. Each continuing key run becomes `[REDACTED]`, even
  when it is an ordinary word. Codex's API-key sign-in page, for
  example, shows the `OPENAI_API_KEY` from the login shell unmasked.
  `terminal:data`, `terminal.snapshot()` and `readScreen()` still show the screen
  as drawn.
- Report a startup screen Elwood does not recognize as `blocked` from the
  10-second readiness deadline instead of only at the 60-second backstop. Claude's
  first-launch text-style picker and Codex's sign-in screen are examples. The
  session raises `claude-unrecognized-startup` or `codex-unrecognized-startup`
  attention, and an `unrecognized_startup` activity labelled
  `initial_ready_deadline` carries the screen text. Answer it with `sendKeys`.
  Queued input is released once a verified composer follows. A Codex composer
  showing its placeholder, whose footer Elwood cannot verify, is reported the same
  way, and `elwood run` fails such a start as `blocked_prompt`. The agent's own
  header drawn alone while it loads is not reported, and the report redacts `sk-`
  API-key-shaped tokens as the backstop's activity does.

## [0.8.0] - 2026-11-25

- Codex `turn_failure` activity now reports `quota_or_credit`, not `usage_limit`,
  for the service's `insufficient_quota` (Codex records it as
  `usage_limit_exceeded` with `Quota exceeded. Check your plan and billing
  details.`). It reports `quota_or_credit`, not `network_or_api`, for an HTTP
  402, and `rate_limited`, not `network_or_api`, when Codex gives up retrying an
  HTTP 429.
- Require Claude's completion of an Elwood answer to report exactly the
  submitted values. A completion with other values closes the request as
  `unavailable`, and the answer fails with `question_answer_failed`. A person's
  native answer before Elwood writes anything still closes it as answered.
  Because Claude reports checked labels in check order, a box a person already
  checked stays checked only when it is the answer's first option. Elwood clears
  every other checked box, then checks the rest in native order, so the
  completion reports native order. A request whose prompts repeat now fails with
  `question_answer_failed` before any write.

- Confirm Claude alternative-text answers that Claude's editor or review wraps
  across rows, including a URL or other run with no spaces, and answers that
  contain tabs or CRLF or CR line endings. Such an answer used to fail with
  `question_answer_failed` and close the request as `unavailable`. Elwood now
  pastes every line ending as LF, since Claude would store a CRLF pair as CR.
- Read a grouped Claude question whose footer keeps a notice's blank cells. A
  shorter question after a taller one could draw its footer on the notice row,
  and answering then failed with `question_answer_failed`.

- Confirm Claude alternative-text answers when a native notice left blank cells
  on the `Type something.` row. On Claude Code 2.1.332 such an answer closed the
  request as `unavailable` and left the questionnaire open.

- Raise Claude checkbox questions when a native notice left blank cells on the
  `Submit` or `Next` row. On Claude Code 2.1.332 such a question was never
  published and ordinary input stayed held.

- A Claude `user_message` matched to a `sendMessage`, `sendPrompt`, or
  `sendGuidance` text submission can include the original API `text`, the
  unchanged hook prompt as `nativePrompt`, API paste provenance as
  `promptProvenance`, and the caller's optional `SendOptions.sendId`. Claude's
  `send()` and `stream()` keep their existing prompt activity.

- A matched Codex `user_message` can include the original API prompt as `text`,
  the exact hook prompt as `nativePrompt`, API paste provenance as
  `promptProvenance`, and the caller's optional `SendOptions.sendId`.

- A Claude `send` or `stream` turn that the agent rejects now fails with
  `turn_failed` even when Claude changed the prompt on submit: it wrapped it in
  `<pasted_content>` tags, turned CRLF or CR into LF, turned a tab into four spaces,
  dropped trailing whitespace, or escaped a `<pasted_content` look-alike. Such a turn used to resolve with the
  rejection text as its reply.

- Emit a `usage_limit_reached` `warning` when a live Claude transcript records
  a usage-limit rejection, with the limit name (`limitName`), native type
  (`nativeLimitType`), and reset time (`resetsAtUnixSeconds`) when available.
- Emit the same `usage_limit_reached` `warning` when a live Codex usage snapshot
  reports a quota or credit rejection, with the native reason
  (`nativeLimitType`), the limit identity (`limitId`, `limitName`) when
  supplied, and each supplied window reset
  (`primaryResetsAtUnixSeconds`, `secondaryResetsAtUnixSeconds`).

- Display supported Claude standalone paste bodies in `user_message` activity,
  with typed paste evidence and the exact native envelope.

- Close an open Codex workspace trust dialog request as `replaced`, rather than
  `unavailable`, when a settled trust menu replaces it while automation owns the
  replacement.

- Emit typed Claude and Codex `turn_failure` activity. Its `turnFailure` carries
  the harness diagnostic as `message`, a normalized `category`, the `final`
  `disposition`, and, for a usage limit, a supplied `resetsAtUnixSeconds`.

- Mark Claude and Codex `assistant_message` activity with `final: true` when
  the transcript identifies final reply text, including replies delivered after `ready`.

- Reject a pending Codex workspace trust answer when a different complete
  workspace menu is observed during synchronized native output.

- Hold a resumed session's queued messages until its configured composer
  appears. A resume no longer reports `ready` on a composer marker alone, so a
  `sendMessage` queued at resume cannot land on Codex's loading placeholder or on
  a startup screen Elwood does not recognize, such as the update offer of Codex
  0.171. A resumed session now reaches `ready` when the configured composer
  paints, in about two seconds rather than one.

- Hold `sendPrompt`, `listModels`, `setModel` and Claude's `login` before a
  session's first readiness until its configured composer appears or a readiness
  hook marks the session ready. They bypass the readiness queue, and until now
  only the 60-second backstop held them, so a prompt sent at start could land on a
  startup screen Elwood does not recognize, such as the update offer of Codex
  0.171, and its Enter could choose `Update now`.

- Read a session's live screen as text with `readScreen()` on the low-level
  Claude and Codex sessions, with optional scrollback, a cell cursor and the
  active buffer. It returns the live rows even when the host scrolled the
  terminal handle back, and the final screen from memory after the session
  ends.

## [0.7.0] - 2026-11-24

- Answer verified Codex workspace trust prompts through `answerDialog()` and
  wait for native acceptance, Back, or Quit.

- Let Claude session callers answer a verified workspace trust request with
  `answerDialog()` and wait for native acceptance or exit.

- Preserve caller control when raw input reaches Codex’s settled native workspace
  trust prelude before the choices appear.

- Emit typed Claude workspace trust lifecycle events and replay an active
  request to new listeners after verification. Listener failures emit a
  content-free warning and warning activity once per session.

- List verified Claude startup workspace trust prompts and their effective Git
  scope through `listDialogs()`, also available through `ElwoodAgentSession`.

- Require a verified composer before Claude's startup deadline releases queued
  prompts. Report unfamiliar screens in `unrecognized_startup` activity when
  the backstop expires. The activity and the `initial_ready_backstop` warning
  can now carry `agent: "claude"`. Codex-only handlers can check the `agent` field.

- Receive Codex workspace trust prompt lifecycle events and verified late replays
  through `dialog` listeners. A listener failure emits a content-free warning
  and warning activity once per session.

- Expose verified Codex workspace trust prompts through `listDialogs()`.

- Recognize Claude Code 2.1.331's drawn input cursor after workspace trust and
  when waiting for Claude to consume a submitted prompt. Report login-renewal
  notices below the composer when it uses that cursor.

- Apply listener replacements to subsequent live event and hook response dispatches.

- Keep host terminal writes from counting as native PTY progress during
  composer cleanup.

- Keep ordinary Claude input held until native question closure or turn end
  when an interrupted answer already sent a navigation or editing key.

- Keep Claude transcript recovery responsive when invalid UTF-8 prevents a
  backward scan from advancing.

- Surface the last live screen as structured activity when Codex startup is
  held on an unrecognized screen.

- Recover matching textless Claude submissions already committed in an unchanged
  initial transcript.
- Keep transcript observation responsive if a watched file is replaced by a pipe.

- Preserve Codex transcript activity across resume using the saved rollout
  location, including before the first hook reports a path. Warn when saved
  rollout metadata is unusable.

- Preserve native prompt holds and readiness while an embedded terminal views
  scrollback.
- Recover Claude prompt text from matching user records in the live transcript
  when the native submission hook does not carry it.

- Keep textless `UserPromptSubmit` hooks observable and require non-whitespace
  prompt text for `user_message` activity on Claude and Codex.
- Contain Promise rejections from `warning` and warning `activity` listeners on
  both adapters, including buffered startup warnings.
- Raise and answer standalone Claude checkbox questions that use a Submit tab
  and final review.
- Raise and answer a single-question Codex 0.171.0 Plan-mode panel when its
  native footer omits the question navigation hint.

## [0.6.1] - 2026-11-20

- Read Claude subscription quota for direct sign-ins even when the login shell
  exports `ANTHROPIC_API_KEY`, including through headless `/usage`.

## [0.6.0] - 2026-11-20

- Read session status, token usage, active subagent counts, and observed Codex
  quota with `getStats()`. Use `createAccountUsageReader()` to reuse current
  account limits. Claude account reads can fall back to headless `/usage`.
- Preserve Claude legacy quota readings such as `1000%` and report successful
  fallback reads when `NODE_DEBUG=elwood` is set.
- Report unconfirmed account probe cleanup on stderr from `elwood usage`.

## [0.5.0] - 2026-11-20

- Run `elwood usage` to check account limits in the terminal. Show percent
  left by default or save a preference for percent used.

- Check account quota before opening a session with `readAccountUsage()`. Each
  named Claude or Codex profile returns its own windows, percentages and reset times.

- Fix Claude Code 2.1.329 question answers timing out on grouped checkbox pages,
  typed answers, and the final review page in named sessions.

- Recognize Codex's status footer when Codex wraps it onto continuation rows
  because a long working directory, thread name or agent label does not fit the
  terminal, at every terminal width. Also recognize the shorter hint row
  (`← for agents`) and warnings badge (`⚠ N · f2`) that Codex 0.170 draws in a
  narrow terminal. Such sessions stayed `running` from startup and never became
  `ready`, so queued prompts were never typed, and a host that waits for `ready`
  before it calls `stop()` never reached that call. `stop()` itself always worked
  while the session was `running`.
- Give the landing-page robot a little momentum on release: letting go of a drag
  while the pointer is moving carries him along instead of dropping him flat.

## [0.4.0] - 2026-11-18

- Export the frozen `codexServiceTierChoices` tuple for host speed settings.
- Expose native token usage for Claude and Codex, Codex quota windows, and
  subagent lifecycle observations on the live `activity` stream. Claude
  usage-only events also carry valid native speed evidence.

## [0.3.0] - 2026-11-18

- Return launchable Claude model selectors separately from display labels; retain
  unknown rows with a nullable id, preserve legacy switch aliases, and forward
  explicit model choices when resuming Claude. Claude/common model IDs are now
  `string | null`; Codex-specific listings keep string IDs. CLI `models` JSON
  catalogs use schema version 2 to identify nullable IDs.
- Recognize Codex's lowercase fast/ultrafast status badges and effort/directory footers without a model name, avoiding the initial-readiness backstop on ordinary configured composers.
- Keep Claude startup-only sessions unresumable until an unblocked user submission,
  so `startOrResumeClaude` starts fresh after an unused session is stopped instead
  of attempting a native conversation that was never created. Already-saved
  unusable native IDs require a fresh start.

## [0.2.8] - 2026-11-18

- Acknowledge Claude's login-success modal with Enter and deliver the fresh ready transition before resolving `login()`, allowing hosts to clear their sign-in notice. Report accurate acknowledgement attention, preserve typed write failures, and leave unrelated dialogs untouched on timeout.

## [0.2.7] - 2026-11-17

- Restore complete model listing and session-only switching on current Claude and
  Codex pickers, including folded legacy models, scrolling, canonical Terra ids,
  and the native Terra composer display name. Reject prose that merely mentions a
  picker closing hint before granting navigation authority.
- Export immutable Claude and Codex reasoning-effort choices for host selectors,
  accept Codex's `ultra` effort, and recognize configured Codex composers at
  `none`, `max`, and `ultra` effort.
- Add typed Codex `serviceTier` (default, fast, ultrafast) and Claude `fastMode`
  options on start/resume, including lazy constructors and startOrResume helpers.
  Explicit resume overrides now reach both CLIs without downstream patches; invalid
  speed options are rejected before fresh-start state setup, resume ownership changes,
  or preflight.
- Expose cached Codex model service tiers and provenance-labelled transcript speed
  observations, typed to their matching transcript adapter; requested settings are
  not reported as confirmed account eligibility.

## [0.2.6] - 2026-11-17

- Snapshot inherited launch environments for both adapters' probes and child
  processes, including launches without explicit overrides.
- Bind Claude transcript turn identities only to matching native prompt evidence,
  omit empty IDs, and bound retained identity bytes and watched paths.

- Keep Codex readiness and queued prompts held when its initial-ready backstop
  expires without a configured composer; emit the diagnostic without reporting
  `ready`. Direct prompt writes also respect that hold.
- Retry Claude interruption once after 250 ms when the first Escape leaves the
  turn running; concurrent interrupt callers share the retry.
- Let Claude native question dialogs settle for 1.5 seconds before automated
  answers, including cancellation and timeout handling during the wait.
- Correlate Claude activity with native prompt IDs so late assistant messages
  retain their turn, and omit Claude's synthetic `No response requested.` reply.
- Surface Codex command output without its `Script completed` transport envelope.
- Accept launch-only `env` overrides on both adapters' start, resume and
  start-or-resume APIs; `undefined` removes inherited variables without changing
  the host environment.

- Decode landing-page sprite sheets in up to four workers instead of one.
- Bound the landing page's decoded sprite cache by memory (about 200 MB, half on
  low-memory devices) instead of four pages, and load the first-reached clips ahead
  of use. After the first live paint the page fetches about 18 MB of sprite files:
  8 MB are decoded at once (about 75 MiB of pixels) and 10 MB are held for first use.

- Reuse process snapshot indexes across cleanup callers, reducing CPU and allocation
  while keeping Codex shared daemon decisions specific to each session.

## [0.2.5] - 2026-11-07

- Wait for native PTY exit even after confirming its process group is gone; missing
  exit notifications now fail termination instead of reporting premature success.

- Share process-table scans that are still waiting for native capacity, reducing queued reads during concurrent session cleanup.

- Avoid unused process-table indexes when cleanup has no survivors or signaled
  descendant groups, and reuse group indexes when restoring unconfirmed survivors.

- Preserve native operation details in combined shutdown failures and distinguish
  secondary sweep errno (`details.sweepErrno`, CLI `sweep`) from group-reap errno.
  Shared cleanup errors describe process-tree groups, including the leader group.

- Recognize Codex 0.167.0’s agents footer as a configured composer, so startup and
  queued input do not wait for the readiness fallback.

## [0.2.4] - 2026-11-06

- Preserve healthy workspace version and capability caches after uncontended local
  update verification refusals without recorded peer history; other outcomes still
  invalidate them.

- Emit optional CLI update warnings even when the updater rejects with `undefined`.

- Retry optional CLI updates on a later independent start after local or peer
  prerequisite verification refuses, without recording a completed update or exposing verifier output.

- Keep the owned update lease when completion cannot be recorded, preventing a
  second updater from racing an attempt whose completion was not published.

## [0.2.3] - 2026-11-05

- Codex queued messages resume after an unanswered question closes and a live empty
  composer shows its working directory as `~/…`. Previously that native home-path
  footer could retain the question's input hold indefinitely.

- Report persistent temporary probe-directory cleanup failure once per process through a fixed, content-free Node warning without changing the probe result. Finish removing the probe root when a descendant disappears during cleanup.

- Keep the original launch directory identity through version and capability cache reads, refusing observed replacements even when the replacement has a cached answer.

- Keep the CLI workspace identity through private state setup and adapter handoff, rejecting observed replacements before probing or launching the agent.
- Recheck captured probe workspace identities after queueing and across login profiles, refusing observed replacements without confusing profile exits with directory refusal. Preserve bounded probe labels and retry guidance in launch errors and update warnings.
- Isolate CLI probe output from login-profile hooks and retain process-group ownership until inherited output drains or bounded cleanup ends the probe.
- Preserve known command diagnostics when a profile hides probe start markers, reporting `command_start_unobserved` without claiming the command never ran.

- Carry the original workspace identity into PTY children and refuse replacements observed at bounded checks before or after login profiles, while preserving deliberate profile directory changes.
- Keep pending launch records, loop reads and predecessor updates in the verified original directory across workspace replacements.

- Directory-hold disposal contains native close failures and reports at most one bounded Node warning per process.

- Reject launch publication through custom-state ancestry that other users could redirect, before reading or changing the session file.

- Reject a working directory replaced during preflight before writing launch state or spawning the PTY, retaining the identity first checked on start and resume.
- Preserve the launch-directory verification reason when a failed launch's original directory has already been restored, with guidance for retrying.

## [0.2.2] - 2026-11-03

- Preserve custom state directories during rollback when another user could redirect their parent lookup.

- State rollback records successful directory creation and checks observed ownership before removing empty scaffolding, preserving directories another actor created or replaced.

- Shutdown permanently stops signaling a leader PID or group once its detached
  sweep confirms the group gone, retaining any earlier unresolved descendant failure.
  An exit during that confirmation waits for its shutdown owner’s final reap, and
  saved sweep failures report the unresolved descendants and retain their unconfirmed
  group IDs through teardown.

- Shutdown bounds native process-table scans and daemon-path probes to two concurrent
  subprocesses per parent process, preserving coalescing and existing read deadlines.

- Resolve CLI auto-detection and interactive PATH lookup from the effective workspace, including relative and absolute `--cwd` overrides. Missing, non-directory or non-searchable workspaces report the path-specific usage error before auto-detection.
- Run version, capability and update probes in the launch workspace, with bounded directory-identity caches so sessions cannot reuse another workspace's CLI results. A workspace removed or replaced during preflight reports a startup failure instead of a missing CLI.

- Concurrent Elwood processes avoid repeating an automatic agent update that another process has completed.

- Preserve native cause, `syscall`, and `path` diagnostics for probe failures surfaced as startup errors, including missing login shells; missing-command diagnostics withhold shell output.
- Preserve a resolved CLI's diagnostic when it exits with status 127 instead of reporting it missing from PATH. A command lookup must fail before Elwood uses the fixed not-found diagnostic.
- Clean up eligible empty state scaffolding after setup fails while retaining shared default directories and complete ignores that another setup may already use; report cleanup failures with the original error.

- Install the default `.elwood/.gitignore` atomically without overwriting a competing writer or leaving partial contents after a failed write.

- A session's final transcript flush, and a Claude subagent's retirement, now read
  the first unread chunk (up to 256 KiB) of each transcript they drain, for up to 16
  transcripts, before their 50 ms time limit can stop them. Before, a host too loaded
  to begin the flush within that limit read nothing: the session's last records never
  arrived as activity, and a `transcript_records_dropped` warning with cause
  `unread_backlog` reported them instead. A record the flush cuts off is now part of
  that `unread_backlog` warning instead of a second warning with cause `unparseable`.
- The walk that reaps detached hook processes now reads each process's short name,
  which `ps` prints raw, and refuses a table read it cannot trust instead of acting
  on it: one with a line that is not one whole row, such as a line a newline in a
  process's name starts, or with a pid listed twice. A refused read fails as an
  unreadable table does, so while a process on the host has a newline in its name,
  `kill()`, `teardown()`, and a `stop()` that escalates reject with
  `termination_failed` (`teardown_failed` from `teardown()`).
- A Codex session now removes the `codex-clipboard-*.png` file Codex saves in the
  temp directory for each image Elwood pastes into it, once the session's CLI has
  exited by `stop()`, `kill()`, `teardown()`, or on its own. Before, every Codex image
  attach left one such file behind for good. Only files the session's own transcript
  names directly in Elwood's temp directory are removed; a Codex whose login shell sets
  another `TMPDIR` keeps its copies there.
- A Codex session that cannot remove one of those copies now emits one
  `image_copy_removal_failed` warning before `terminal:exit`. Its `errorCode` is the
  first failure's errno token, or `UnknownError` when it has none. The copy is left
  for the OS to reap. A copy that was already gone is not a failure.
- A CLI missing from the login shell's PATH is reported as `claude_not_found` or
  `codex_not_found` even when the user's startup files define a not-found handler
  (zsh's `command_not_found_handler`, bash's `command_not_found_handle`). The probe
  ran the handler, so a handler that returned another status made a missing CLI
  read as `*_start_failed`, and whatever it printed reached that error's
  `details.stderr` or `agent_update_failed`'s `raw`. Probes now remove both
  handlers before running the CLI.
- A probe whose command dies of a signal now reports the status a shell would,
  128 plus the signal's number, instead of no status. A login shell that dies
  before starting the command is still a login-shell failure. `elwood interactive`'s
  PATH lookup likewise now fails with "login shell exited with status 143" where it
  said "status null".
- `*_start_failed` details and the `agent_update_failed` warning now carry a failed
  probe's exit status as `exitStatus`, as the spec already said the warning would.
- `kill()`, `teardown()`, and a `stop()` that escalates now give the walk that reaps
  detached hook processes ten seconds, up from three, before they reject with
  `termination_failed` (`teardown_failed` from `teardown()`). On a loaded host, one
  process-table read can take over half a second, and a hook that started a detached
  child of its own takes six reads. So these calls rejected, and kept rejecting,
  while the walk was still making progress. The ten seconds bound the walk, not the
  whole call: `kill()` and `teardown()` also wait for the PTY to exit after their
  SIGKILL, and a `stop()` that escalates waits out its graceful window first. On an
  idle host they take as long as before, because the walk ends as soon as it is done.
- `stop()`, `kill()`, and `teardown()` during an in-flight image attach now remove
  the attach's `elwood-image-*` temp directory before they resolve, even while its
  image is still being written. Before, the attach removed it only after it unwound,
  which could come after shutdown resolved, so a host that exited right away left
  the directory in the OS temp dir. Removal stays best-effort: one that fails at
  shutdown is retried when the attach unwinds.
- `elwood interactive` hands the agent the login shell's own PATH even when the
  user's startup files define a `printf` function or alias. The PATH lookup ran
  the login shell's `printf`, which such a function or alias replaced, so the
  agent could get another PATH, or Elwood's own when nothing framed was printed.
- `teardown()`, `kill()`, or a `stop()` that escalates no longer end Codex's shared
  app-server daemon, its updater loop, or what the daemon started, such as plugin
  MCP servers. Codex 0.158+ can start the daemon for its `CODEX_HOME`, for every Codex
  on that home, yours included, as a detached child of the TUI: when the session's
  own TUI had started it, the walk that reaps detached hooks SIGKILLed it.
- A Claude session resumed under `autotrust` now reaches `ready` after Elwood answers
  a startup trust gate, such as the bypass-permissions dialog when a resume adds
  `highTrust` in a config that never accepted bypass mode. Before, it stayed
  `running` after the gate cleared: the resumed transcript repaints the earlier
  prompts as `❯ <prompt>`, and Elwood did not count the composer below them as
  proof that the gate was gone.
- A Claude session whose permission dialog is declined with Escape now returns to
  `ready`, as C-ATTN-02 requires, and releases queued input. Before, it stayed
  `blocked` while the prompt that led to the dialog was still on screen: Claude
  echoes each submitted prompt as `❯ <prompt>` in its transcript, and Elwood read
  that caret as a dialog still in the way of the idle composer.
- Codex sessions now use the `CODEX_HOME` their login shell exports, not
  Elwood's own. The launch script writes the exported `CODEX_HOME` and `HOME`, and
  the directory it starts Codex in, to a private report just before `exec codex`,
  and starts Codex only if that write succeeds. `listModels()` reads `isDefault`
  from that home's `config.toml`, and `setModel` snapshots and restores that file.
  Elwood used to read and restore `$CODEX_HOME` or `~/.codex` from its own
  environment, which, when a profile moved the home, reported the wrong default and
  restored a file Codex never touched while leaving the picker's change in the real
  one. A relative `CODEX_HOME` or `HOME` resolves as Codex resolves it, from a
  symlinked `cwd` too. A model operation that starts before the report is written
  waits for it within its deadline, and a deadline that ends the wait names the
  report in `details.path`. A report that cannot be read rejects with
  `model_automation_failed`, and `setModel` rejects before it opens the picker. A
  start whose report could not be written rejects with `codex_start_failed` and
  `details.phase: "codex_home_report"`. `listCodexModels()` and `elwood models`
  follow the same rule.
- A Claude session started with `highTrust` or `permissionMode: "bypassPermissions"`
  now answers Claude 2.1.310's bypass-permissions acceptance dialog under
  `autotrust`, as C-CLAUDE-21 requires. Claude 2.1.310 added a sandbox warning and a
  security-guide link to the dialog, and Elwood did not recognize the longer copy,
  so the session stayed `blocked` wherever the dialog renders: a Claude config that
  has never accepted it and whose settings do not set
  `skipDangerousModePermissionPrompt`.
- A session that ends without `teardown()` no longer leaves an empty
  `elwood-<fingerprint>` directory in the OS temp dir. `stop()`, `kill()`, the
  agent exiting on its own, and a failed start now remove the session's socket
  home once the launch's own socket file is gone, unless another live launch of
  the same session still has its socket there. The next start or resume
  recreates the home. Previously every stopped or failed session kept its empty
  home until it was torn down.
- A start or resume whose launch fails while its `cwd` is deleted and made again
  now fails with the adapter's `*_start_failed` for that `cwd`, as it does when
  `cwd` is simply gone. It used to find the new directory in its place and report
  the launch's own failure instead.

- A resume that fails partway through launching, such as when its PTY can't be
  spawned, no longer leaves its session's expired loops pruned from `loops.json`.
  Resume removes expired loops before it starts the agent and again as it commits,
  and both writes now belong to the launch's startup publication, which a failed
  launch restores, as it already restored the session record. A prune the earlier
  session made meanwhile, through `listLoops()` for instance, stays.
- Starting a session whose `cwd` was deleted no longer recreates it. The default
  state directory lives under `cwd`, and creating it created every missing parent,
  so a session for a deleted worktree started in a new, empty directory. A state
  directory is now made only while `cwd` exists, and one at or under `cwd`, the
  default `.elwood/` or your own `stateDir`, only below it, so such a start
  rejects before spawning and the worktree stays gone, as does a `stateDir`
  elsewhere. State writes no longer make missing parent directories either, so a
  running session whose state directory was in its removed worktree fails its
  later writes (a new loop rejects with `loop_persistence_failed`), and a resume
  whose state directory is removed fails, instead of recreating either.
- `elwood run` no longer recreates a workspace removed between its validation
  and the launch when `--state-dir` is inside it. The CLI made its state root
  with every missing parent, the workspace included. It now makes the root only
  while the workspace exists, and the launch fails with `claude_start_failed` or
  `codex_start_failed`, with `details.cwd`, instead. A state root elsewhere, the
  CLI's own or a library `stateDir`, that is made while the workspace is being
  removed is removed again rather than left behind, unless another start has
  put its session in it meanwhile; a directory that can't be removed shows as
  `details.cleanupErrorCode`.
- Starting or resuming a session whose `cwd` does not exist now rejects with
  `claude_start_failed` or `codex_start_failed`, with `details.cwd` and
  `details.errno`, before any probe, state write, or spawn (resume reads and
  validates its record first), instead of failing on a state write. A `cwd` that
  is a file is rejected the same way, and so is one removed while the start's
  version probes run, and a relative `cwd` that can't be resolved because the
  process's own working directory was deleted. A launch that fails while `cwd`
  is gone, no longer a directory, or can't be checked reports the same error and
  keeps the launch failure's `cause` and cleanup details. A resumed Claude
  session with a relative `cwd` now launches in the directory it checked, even
  if the process working directory changes during the probes.
  rejects before spawning (for now with `ENOENT`) and the worktree stays gone,
  as does a `stateDir` elsewhere. State writes no longer make missing parent
  directories either, so a running session whose state directory was in its
  removed worktree fails its later writes (a new loop rejects with
  `loop_persistence_failed`), and a resume whose state directory is removed
  fails, instead of recreating either.
- Codex `listModels()` and `setModel` no longer freeze the process when
  `config.toml` is a FIFO. Elwood read the file with a blocking read, so a FIFO
  left in its place, by an agent that can write to its `CODEX_HOME`, blocked the
  event loop and every session in the process until something wrote to it. Elwood
  now opens the file without waiting, reads it only if it is a regular file of at
  most 1 MiB, and rejects anything else with `model_automation_failed`
  (`details.code` `EFTYPE`, `EISDIR`, or `EFBIG`). A `setModel` that cannot read
  the config now rejects with `model_automation_failed` before it opens the picker,
  and one that cannot reread it for the restore rejects the same way; both used to
  reject with the raw file-system error.
- Elwood now recognizes Codex 0.164's folder-access and `Hooks need review` gates as
  0.164 draws them when hook trust is not bypassed: the folder gate's decline reads
  `Back to Agent Command Center`, and the two gates end in `enter continue · esc back`
  and `enter confirm · esc skip`. Before, both gates were held but never answered.
  Each of these footers counts only under its own gate, so the same text under any
  other dialog or in conversation text makes no frame a trust gate. Elwood's own
  launches bypass hook trust, so they get the `Quit` / `enter continue · esc quit`
  layout Elwood already handled.

- The CLI now refuses a workspace that another user could swap out before the
  agent starts in it. It checked that the workspace was yours, then launched in
  its path, so anyone able to write to a directory on that path, or to a
  directory holding a symlink on it, could replace it with their own in between.
  Every directory the path is looked up through must now be owned by you or root
  and not writable by group or others unless it is sticky (your own private group
  is fine, but not root's group 0), or the run fails with status 2 naming the
  directory to fix. Workspaces under `/tmp` or the macOS temporary directories,
  and home paths, are unaffected. Owners and mode bits only: ACLs are not
  checked.

- Elwood now runs at most 8 login-shell probes (`--version`, `--help`, `update`,
  and PATH lookups) at once in a process; more wait their turn, and a probe's time
  bounds start when it runs. Each probe starts an interactive login shell, and with
  a heavy shell profile many at once slowed every one of them.

- A `claude --version` or `codex --version` check that fails (it exits nonzero,
  times out, or cannot start) no longer fails every later start of that adapter
  in the process. Elwood kept the failed result and replayed it as the same
  `claude_start_failed` or `codex_start_failed`; a later start now runs the
  check again. Concurrent starts still share one check and its outcome.

- `teardown()`'s retry of a failed process-group reap now fails with the typed
  `termination_failed`, as `stop()`'s and `kill()`'s retries already did. Before,
  its raw system error made the retry an untyped step failure, so
  `teardown_failed.details.failures` lost its errno and process-group id and the
  CLI's cleanup diagnostic read only `Cleanup failed.` when no other step was
  typed.

- `teardown_failed` now keeps what each failed step reported. Alongside
  `details.causes` (the messages), `details.failures` lists each failed step,
  with its `code` and `details` when it was a typed Elwood error, so a failed
  reap's `termination_failed` errno is no longer lost. The CLI's cleanup
  diagnostic names those typed causes by code, plus their valid errno and reap
  errno tokens when present, for example `Cleanup failed (termination_failed
  EPERM).`, instead of only `Cleanup failed.`; it still never prints their
  messages or paths. In text mode, a cleanup failure behind a timeout,
  interruption, or other primary failure now gets its own stderr line after the
  primary error, in `run`, `models`, and combined `models`; before, text mode
  printed only the primary error.

- A `stop()` or `kill()` whose termination fails now still cleans up the
  session's runtime (its hook bridge and terminal renderer, and Codex's transcript
  watcher). Before, a PTY that could not be signaled, did not exit, or could not be
  reaped skipped that cleanup, and so did every retry while the reap kept failing,
  until a `teardown()`. The call still rejects with the same `termination_failed`;
  if cleanup fails as well, its message is in `details.cleanupError`. `close()`
  keeps those messages too, as `cleanupError` and `killCleanupError`.

- Raw input a host sends from inside one of Elwood's own writes, such as from an
  `xterm.onData` listener reacting to Elwood's keys, now revokes Elwood's
  automation like any other raw input. Before, it counted as part of Elwood's
  write, so a model-picker operation, composer cleanup, question answer, or
  startup-prompt answer kept writing after the caller's keys.

- A Claude session's runtime cleanup now finishes its transcript watcher, as
  Codex's already did. Before, only the Claude process's exit finished it, so
  after a `stop()`, `kill()`, or `teardown()` that could not terminate the PTY,
  the session kept polling the transcript and emitting its activity. Claude's
  `transcript_poll_stopped` warning for a failed final flush now reads
  "Transcript final flush failed after an unexpected error.", without "at exit",
  since runtime cleanup can now run that flush while the PTY lives.

- Sessions start again for macOS users whose login shell is `/bin/bash` or
  `/bin/sh`. macOS's bash 3.2, started as an interactive login shell, closes
  every inherited descriptor above stderr, so the probe start line added for
  slow profiles never arrived on descriptor 3. Every `--version`, `--help` and
  `update` probe, and the CLI's agent detection, failed with `login shell
  exited with status 0 before starting the probe command`
  (`phase: "login_shell"`), even though the command had run. A shell that
  closed descriptor 3 now writes the line on stdout, and Elwood removes it from
  the captured output.
- Codex `setModel` and `listModels` calls on sessions that use different
  `config.toml` files no longer wait on each other. The lock that keeps two switches
  from interleaving their snapshot and restore was shared by every Codex session in
  the process, so a slow switch in one home could use up another home's picker
  deadline and fail it with `model_automation_failed`. Each config file, the one the
  session's launch shell reported, now has its own lock, and paths that name the same
  file through a symlink, another letter case, or another Unicode form share it, even
  before Codex creates the file. On a case-sensitive volume, two configs whose paths
  differ only in case share one lock too. A config path that cannot be resolved, such
  as a symlink loop, rejects with `model_automation_failed`.
- A Codex `stop()` or `teardown()` that gives up waiting for the ended turn's record
  now says so. When the 2-second wait runs out with Codex still running, the session
  emits one content-free `turn_commit_wait_expired` warning, with its `activity`, before
  signaling Codex, even when `stop()` and `teardown()` overlap. A host can then tell
  that a resume may show that turn as interrupted.
- Stopping a Codex session as soon as a turn ends no longer cuts off Codex before it
  records the turn. Codex records a turn as complete only after its `Stop` hook
  returns, and Elwood reports `ready` from that hook, so a `stop()` or `teardown()`
  called at that `ready`, or from a `Stop` hook observer, could end Codex before it
  wrote the record. Resuming the conversation then showed "Conversation interrupted".
  Both now give Codex up to 2 seconds to record the turn before signaling it, about
  100 ms in practice; past that bound they proceed and the turn can still be lost.
  `kill()` still ends Codex at once.
- `listModels` and `setModel` now read each picker frame they wait for while
  opening and moving through the picker as soon as it renders, rather than at the
  next 100 ms poll. They return sooner and hold the session's
  input queue for less time. The poll remains as a fallback when no render
  notification arrives.

- A Codex session whose readiness falls back to the 60-second backstop now emits
  an `initial_ready_backstop` warning, so a host can tell it from ordinary
  readiness. The backstop releases readiness when Elwood never recognizes Codex's
  configured composer (the model footer), for example after a layout change in a
  new Codex release. Before, that readiness looked like any other.

- Removing a Codex transcript that Elwood was reading now emits
  `transcript_read_error` with `lastErrorCode: "ENOENT"` on each poll while the
  file is missing, and at the final flush if it is still gone, as a removed Claude
  transcript already does. Elwood used to
  read the missing file as an empty, truncated one and say nothing, so a host lost
  the session's transcript activity without a warning. A transcript that has not
  been created yet still waits silently.

- A Codex session no longer reports `ready` before a late directory-trust prompt
  is answered. Codex paints an empty composer while it boots, before its session is
  configured, and under load its trust prompt followed 11 to 31 seconds after the
  first frame. Elwood's 10-second readiness deadline fired on that boot composer,
  so the session reported `ready` before the prompt even appeared (24 of 32
  loaded launches on Codex 0.164). The deadline now waits for the composer with
  Codex's model footer, which appears once the session is configured, so a cold
  start can now take longer than 10 seconds to report `ready`.
  A backstop still releases readiness 60 seconds after the first frame if that
  footer is never recognized; a prompt painted after that would still follow
  `ready`.

- `autotrust` no longer sends "1" to Codex as a user message. On a loaded
  machine Codex 0.164 can take the directory-trust answer (`1` + Enter) but
  paint its composer more than 250 ms later, and Elwood's retry typed the answer
  again into that composer, which submitted "1" as a turn to the model. The
  number is now typed once. Codex retries are Enter alone while the gate's
  caret is on the affirmative, which confirms the gate and does nothing on an
  empty composer. Other numbered gates are answered again only after new output
  still shows the gate.

- With `autotrust`, keys a caller sends with `sendKeys` (or `terminal.sendInput`,
  `xterm.input`) while a trust prompt is on screen now hand that prompt to the
  caller: Elwood stops answering it. Before, its retry could follow the caller's
  keys. When the CLI had already left the prompt but Elwood's screen had not caught
  up, that retry landed in the composer and submitted the caller's text along with
  the answer. A prompt the caller owns that stays up past five seconds is reported
  `blocked`, as before; a later trust prompt is answered as usual. The same keys
  also stop Elwood retrying its skip choice on a Codex update prompt, which could
  otherwise follow them onto whatever Codex drew next. Elwood then leaves that
  update prompt to the caller until Codex shows its composer.

- A successful `listModels` or `setModel` no longer releases queued input on the
  first frame without the picker. It now waits until no part of the picker has
  been the bottom of the screen across five readings at least 40 ms apart. Before,
  a blank or half-painted repaint could end the operation and let a queued
  message's Enter land in the picker when it painted again, applying the
  highlighted model. Picker text quoted above the composer does not hold the
  operation. Each reading first renders all output the terminal has received, and
  one that cannot fails the operation with `model_automation_failed` instead of
  reporting success.
- A Codex turn the agent rejects, for example one run with an unknown model, now
  fails with `turn_failed`. `CodexSession.send` rejects, `stream` throws after the
  events it already yielded, and `elwood run` exits 1, as Claude rejections already
  do. Codex fires no `Stop` hook for such a turn. On Codex 0.164.0, `send` resolved
  `''` about 20 seconds later, as if the turn had succeeded with an empty reply, or
  stayed pending until the CLI exited, and `elwood run` exited 0 with an empty
  `response`. The evidence is the transcript's failed `task_complete` for the turn's own
  `turn_id`. The error message is Codex's `error.message`, and
  `details.agentError` is its `codex_error_info` kind (for example `other`).

- `autotrust` now reports an answered Claude folder-trust prompt. Claude erases
  the dialog as soon as it is answered, then shows a blank or banner-only screen
  until its composer paints. Elwood treated that screen as the answer being
  lost, so the `startup_prompt` activity (`workspace_trust`, for example
  `sent home+down+enter`) never fired: 0 of 30 real launches on Claude Code
  2.1.310 emitted it. The answer is now reported once, when the composer
  appears. Codex 0.164 lost its directory-trust answers the same way (0 of 16
  fresh git-folder launches reported one); they are now reported too.

- `kill()`, `teardown()`, and a `stop()` that has to escalate no longer leave a
  CLI hook running after the session ends. Claude and Codex start every hook
  command in its own session and process group, so killing the CLI's process
  group missed a hook still in flight, such as a slow `SessionEnd` hook; it kept
  running under PID 1. Before Elwood SIGKILLs a live CLI it now freezes it,
  finds those descendants by parent pid, and kills their groups (a process whose
  own parent already exited is under PID 1 and out of reach). That adds two
  process-table reads to those paths, or four when such a hook exists, because
  Elwood acts only on processes two consecutive reads show stopped; deeper
  nesting, or a process forked as the CLI was frozen (Elwood stops its group
  again), takes more reads within a three-second bound. Sessions shutting down
  together share reads. If the walk cannot confirm every group stopped (including
  when the CLI exits on its own first), the call still kills the CLI and then
  rejects: `stop()` and `kill()` with `termination_failed` (with up to
  16 of the unconfirmed process-group ids in `details.unconfirmedProcessGroupIds`),
  `teardown()` with `teardown_failed`, and later shutdown calls on that session
  keep rejecting. The CLI's cleanup diagnostic names those ids too, for example
  `Cleanup failed (termination_failed EAGAIN process groups 4242).` The walk also
  reaps the shell Codex starts a few seconds after launch to snapshot the user's
  shell environment, which a slow shell profile keeps running. A `stop()` that
  Codex exits on gracefully is not walked, so a snapshot shell still running then
  is left running.

- A failed start or resume (`startClaude`, `startCodex`, `resumeClaude`,
  `resumeCodex`) whose cleanup could not confirm that the CLI's process group was
  reaped now says so. The typed startup error keeps its code and
  message and gains `details.cleanupErrorCode` (an allowlisted errno, else
  `UnknownError`) and `details.cleanupProcessGroupId`, which is for diagnosis only and
  must never be signaled. Before, that failure was dropped silently. When a PTY is not
  confirmed terminated and its group reap fails too, `termination_failed` now also
  carries the reap's errno as `details.reapErrno`, next to `details.reapError`.

- On Claude Code 2.1.310, `send` no longer returns an empty or truncated reply, and
  `stream` no longer ends early, when a turn takes more than about two seconds to
  produce text. A Claude session also stays `running` for the whole turn instead of
  flipping to `ready` and back about once a second. Claude 2.1.310 alternates its
  working window title between `◐` and `◑`, and Elwood read every `◑` frame as idle.
  An ergonomic turn treated that false `ready` as the start of its 2-second quiet
  window. Both half circles now mean working.

- A failed start or resume no longer signals a CLI that already exited during startup,
  and no longer reaps its process group a second time. The leader's pid could already
  belong to another process. Cleanup used to send that pid SIGTERM and then SIGKILL and
  wait about six seconds for an exit that had already happened.

- Resuming a Codex 0.164.0 session no longer reports a phantom `running` → `ready`
  turn shortly after readiness, which a host could show as a false unread reply.
  Codex 0.164.0 first paints `Resuming session…` above its composer and then loads the
  conversation under a working title spinner; Elwood counted the placeholder's repaints
  as proof the replay had finished. It now waits for that load to end. When the replayed
  conversation ends in `Conversation interrupted`, the false turn appeared twice.
- `stop()` and `kill()` reject with `termination_failed` when signaling the PTY itself
  throws. They used to pass the raw system error through, whose own `code` (for example
  `ESRCH`) read like an Elwood error name. The underlying message is kept as
  `details.cause`, with `errno`, `syscall` and `path` when present.

- A slow login-shell profile no longer fails startup as `claude_start_failed` /
  `codex_start_failed` ("`--version` failed", `ETIMEDOUT`). Preflight probes run
  through the user's interactive login shell, and the fixed 15-second bound counted
  loading that profile as the CLI's time. Under 16 concurrent headless runs on a
  loaded machine the profile alone took 7–19 seconds, while the CLI answered in
  milliseconds. The shell now has 60 seconds to load the profile, and the CLI still
  has 15 seconds from then. A shell that never starts the probe, by timing out or by
  exiting first, fails with a cause naming the login shell and `details.phase:
  "login_shell"`; for `autoupdate` the `agent_update_failed` warning carries
  `errorCode: "login_shell_failed"`. The profile's own startup output is left out of
  both, since it can contain expanded secrets. A contender waiting on another process's update
  now waits up to 165 seconds instead of 60, so it does not give up and re-read the
  version while the owner's version and update probes are still within their bounds.

- `autotrust` no longer reports a Claude folder-trust prompt that it has
  already answered as needing attention. Claude erases the dialog at once but
  can take several seconds to paint its composer, longer under load. Elwood
  counted that wait against the prompt's five-second limit, so the session
  briefly went `blocked` with `claude-workspace_trust-prompt` attention while no
  prompt was on screen. That happened in 17 of the 27 launches that reached
  `ready` (out of 30 started, 10 at a time in fresh folders) on Claude Code
  2.1.310. Headless `elwood run` killed those sessions
  and failed with `blocked_prompt` (5 of 7 concurrent fresh-folder runs). The
  limit now counts only time the prompt is on screen. Queued input is still
  held until Claude's composer appears.

- A fresh Claude session no longer emits `transcript_read_error` (`ENOENT`) while it waits
  for its first turn. Claude names its transcript at startup but writes the file only once
  a turn begins, and Elwood had reported each poll of the missing file as a read error.
  Removing a transcript after it existed still warns, as does any other read failure.
- A Claude transcript removed between a poll's size check and its read now warns
  `transcript_read_error` (`ENOENT`) on that poll. Before, the read took the missing file
  for a truncation: it skipped the warning and rewound to the start, so a file restored
  before the next poll replayed its earlier records as new activity. The same warning
  now covers a seen transcript that is missing when a stopped subagent's transcript is
  drained, at the final flush, and at a `Stop`-first tail recovery, which each read it
  as empty before. A transcript that was never created still reads as nothing.
- `listModels` and `setModel` no longer send a picker key into a prompt that has
  reached the terminal but has not rendered yet. Each arrow, selecting key, follow-up
  answer and Escape is now decided after every received byte is rendered, like
  queued input and failure cleanup already were. If the screen cannot be verified,
  the key is withheld and the operation fails with `model_automation_failed`.
  Before, an arrow chosen from the stale picker frame could move a permission or
  question prompt's selection.

- A Claude turn that Claude itself rejects, such as one sent with a model that does not
  exist, now fails with the new `turn_failed` error instead of passing as a successful
  reply. `ClaudeSession.send` rejects and `stream` throws after its collected events;
  `error.details.agentError` carries Claude's error name (for example `model_not_found`).
  `elwood run` exits 1 with a `turn_failed` error record where it used to exit 0 and
  print Claude's error text as the response. A late rejection whose `prompt_id` names an
  earlier submission than the current turn's does not fail the current turn. When either
  hook lacks a `prompt_id`, a rejection that arrives during a turn is attributed to that
  turn.

- A failed model operation no longer releases queued input on a blank or half-painted
  frame left after its cleanup. Elwood never sends a key, Escape included, to a picker
  that has not finished painting or to a bare `Select model` header, which agent output
  can print; failure cleanup cancels the dialog once it is recognizable. Until the
  composer is positively clear, queued input stays held, because Enter on a repainting
  picker applies its highlighted model.

- Claude `listModels`, `listClaudeModels` and `setModel` work on accounts whose model
  list is longer than the picker's ten-row window, and on any row whose effort control
  is Medium, High or Max. Elwood now recognizes the scrolled picker (`↑`/`↓` rows,
  `… +K models`) and every measured effort glyph, and follows the cursor across a
  scrolling window. `listModels` also returns the `↓`-marked last visible row, with the
  marker kept in its `raw`.
- Claude `listModels()` and `listClaudeModels()` return every model the `/model`
  picker lists, not just its ten-row window: an account with 13 models now gets 13
  rows, in picker order. Elwood reveals the hidden rows with arrow keys and then
  cancels, so the model and effort are unchanged. `setModel` can select any listed
  row, including one outside the window, walking only until that row is on screen,
  and an unknown id's error lists every row. The list's length is the highest
  rendered row plus the `… +K models` count, and `K` falls as the window scrolls
  while that sum stays the same. A frame that marks rows hidden without a count, or
  implies a different length from the first one read, is never acted on: Elwood waits
  for a repaint that matches, and fails with `model_automation_failed` at the timeout
  rather than returning part of the list. A frame with no count line is read as the
  whole list; Claude 2.1.310 paints that line before the dialog's footer, so a complete
  dialog always carries it.
- `listModels` and `listClaudeModels` no longer return a partial catalog read while
  the picker was still painting. Claude draws it over the slash-command menu, so a
  probe could return only `default`, or fail with "Could not parse any model picker
  rows". The picker is parsed only once the complete dialog is on screen.

- Codex `setModel` works on Codex 0.164.0, whose model picker closes with an
  `enter select · esc back` hint and whose reasoning screen closes with
  `enter default · s session · esc back`. It failed on its first key with "The model
  picker was replaced".

- Queued input stays held on a model dialog until the composer is positively
  clear. A dialog that survived a failed model operation's cleanup could be
  forgotten after five frames that neither grammar recognized, such as a blank
  or half-painted repaint. Any hold could also be cleared by five readings
  taken in the same instant. Either way, a queued message could be typed into
  the picker, where Enter applies the highlighted model.

- `autotrust` no longer makes Claude exit at its folder-trust prompt. Claude
  Code resets that dialog's selection to "No, exit" a moment after it opens, so
  under load Elwood's Enter could land on "No, exit" and the CLI exited with
  code 1 (7 of 60 fresh-folder launches on 2.1.310). Elwood now selects
  Claude's trust options by absolute position (Home, then Down) and sends Enter
  in the same write as that selection, so a reset, a delayed key, or a retried
  key can no longer confirm another option. The `startup_prompt` input text for
  cursor-layout prompts now names the absolute sequence (`home+enter`, or
  `home+` then one `down+` per row above the affirmative, then `enter`) instead
  of a cursor-relative label such as `enter`, `up+enter`, or `down+enter`.

- Codex `listModels()` and `listCodexModels()` no longer report the session's
  current model as the configured default. Codex 0.164 marks only the current
  row, so `isDefault` now follows `config.toml`: the `model` of the profile the
  root `profile` key selects, else the root `model`. A session launched or
  switched onto another model keeps the configured row as its default, and a
  config that names no model reports no default. A `config.toml` that exists but
  cannot be read rejects the listing with `model_automation_failed`. Listings and
  `setModel` restores keep using the `config.toml` path captured at session
  launch, even if `CODEX_HOME` changes later.

- Claude questions are raised again on Claude Code 2.1.310 and in named
  sessions (`name`). 2.1.310 pads the single-question header chip with a
  trailing space, and a named session draws its label into the border below the
  questionnaire; either one left the native dialog on screen without raising
  the question.

- Named Claude sessions (`name`) recognize their composer again. Claude insets
  the name into the composer's top rule, which kept trust clearance and
  empty-input checks from matching: a named session in an untrusted folder
  stayed `blocked` after autotrust answered the trust prompt.

- Claude sessions recognize their idle composer in every permission mode after
  the version banner has scrolled away. Elwood accepted only the exact footers
  captured earlier (auto mode and don't ask on 2.1.278, manual mode on 2.1.305).
  On Claude Code 2.1.310 it missed bypass permissions, accept edits and plan mode,
  footers that end in a token count or effort level, and footers that have
  dropped the `← for agents` hint. In a long session, trust clearance, the
  model-picker hold and empty-input checks then never saw the idle composer.

## [0.2.1] - 2026-10-24

- Reduce median active Elwood CPU by 11.3% in the measured 50-session workload
  by sharing completed-frame text, preserving fresh public snapshots and direct
  xterm writes.

## [0.2.0] - 2026-10-22

- Codex question turns settle after native completion even when consecutive answer echoes contain caret-like multiline text.

- Preserve overlapping Claude question requests across out-of-order hook outcomes;
  require unambiguous native panel evidence before exposing answer authority.

- Cancel question writes before physical dispatch when the operation aborts, including after its final frame guard.
- Retain uncertain native answer reservations until both the physical write and correlated native ownership settle.
- Preserve in-flight question request IDs through same-key metadata redraws so late native acceptance closes the original request.

- Preserve the first question-observer failure diagnostic when pending listener
  promises exceed the notification registration cap.

- Keep native Claude questionnaires blocking when question text contains composer-like carets, fences, or navigation-footer copy.

- Report contained question and companion activity listener failures once per
  live session with a content-free `question_observer_failed` warning.

- Expose live Claude and Codex questionnaires through typed `question` events,
  structured normalized activity, `listQuestions()` and `answerQuestions()`;
  submit grouped forms and independent queued answers while preserving running
  turns, guarding native editors and verifying native acceptance. Budget
  disablement emits a content-free `question_automation_disabled` warning.

- Enforce the existing required payloads in transcript activity types: Codex progress carries text and its Codex/transcript identity, and Claude transcript projections retain their per-kind required fields.

- Keep Codex turns running through native working pulses and hold input at blocking modal and queued question editors; recognize the captured Plan mode footer when verifying an empty composer.

- Recognize Claude Code 2.1.305 question dialogs as blocking input and accept its captured manual-mode footer when verifying an empty composer.

- Expose committed Codex commentary as readable `assistant_progress` activity, distinct from final answers; suppress non-final legacy mirrors so progress neither duplicates nor completes replies.

- Expose Claude's advance login-renewal notices as `login_expiring` warnings and activities with `expiresInDays` and `/login`, including startup and resume, without interrupting the session.

- Report a submission-specific `wait_timeout` when raw input replaces ergonomic input awaiting empty-composer confirmation, preserving model-picker diagnostics for picker operations.
- Codex recovery now withholds retry Enter and empty-input acknowledgement when partial native approval rows remain above a retained composer.
- Keep ergonomic response collection behind selected loop and persona completion; bind Codex transcript content and Stop completeness to the native acceptance of the caller's own submitted turn, including headless CLI sessions.

- Prevent retained working and interrupt frames from releasing input physically submitted inside Stop callbacks; expired raw Stop input retains its timeout error after teardown.
- Stop ergonomic turn recovery when its consumer settles, retaining captured images and the next turn’s slot until input cleanup and the current native boundary finish.

- Retain staged text and images for initial and replay ergonomic submissions until fresh native empty-input evidence, preserving cancellation cleanup and the ordinary first-Enter send contract.

- Preserve asynchronous hook decisions after the generated bridge child finishes sending its request, instead of closing the reply stream early.
- Recover image-only and whitespace submissions only from a fresh live composer render after each Enter attempt; cached text or image drafts cannot trigger an extra Enter.

- Preserve each observer registration’s async context when listeners reuse a pending Promise.

- Require a current first-party banner for every automated Codex update-menu selection, withholding all bannerless choices while retaining the input hold; renumbered or removed safe options revoke the old retry, and a fresh bounded bannered block can recover from overflow.
- Keep landing-page pickup responsive while preparing every suspended-animation sheet, cancelling obsolete pickup work on drop, reset or teardown.
- Clear completed Codex trust gates when the native idle composer displays its warning-count footer, so queued input can reach readiness.

- Bound each session’s queued input to 1,024 outstanding operations and 8 MiB of text; excess submissions reject with `input_queue_full` without writing to the terminal, and oversized personas reject before session startup.
- Preserve Codex hook input, decisions, and turn bookkeeping when observers mutate, throw, or reject, with one bounded `hook_observer_failed` warning per hook and a distinct lifecycle warning for standalone initial-ready observer rejections.

- Reject late queue-backed input from context-preserving continuations of completed or timed-out Stop callbacks and observers, so it cannot overtake a successor released by that Stop.

- Keep a prompt submitted from a Stop callback running when the older Stop completes, without blocking immediate callback input.

- Recover swallowed prompt Enters only from the live idle composer, without mistaking transcript text or working frames for staged input. Fresh empty input ends recovery; unverifiable frames get bounded observation retries.

- Prepare complete automatic landing-page gestures and facing actions before playback, releasing obsolete task loads without interrupting manual input.
- Discard expired automatic landing-page actions before readiness checks, preventing late assets from triggering an obsolete gesture or facing change.
- Reuse decoded idle sheets across landing-page actions instead of repeatedly fetching and decoding them after playback changes.

- Prepare and retain the complete initial idle animation before replacing the landing-page fallback.

- Prepare complete landing-page gesture and facing animations before delivery, cancel obsolete requests, and avoid loading input that cannot play in the current state.

- Stop background recovery Enter presses when the native composer is positively empty, even if submitted text remains in the transcript.

- Avoid repeatedly scanning blocked turn input when model and login controls cross a queued backlog.

- Stop background paste-recovery Enter presses after native submission activity, including while the first physical Enter is pending.

- Require one current native update-option block before sending a skip key. Ambiguous repaints revoke the attempt; only fresh unambiguous banner evidence with a current safe choice can reauthorize it and renew its bounded CLI grace, including the same version pair.

- Recognize Codex’s native ✨ update banner when its options are clipped, keeping the partial updater input-blocking.

- Renew the CLI update grace period once for a changed Codex version banner, using generation-tagged attention without reporting a successful skip.

- Treat a changed Codex update version banner as a new appearance, cancelling old retries and allowing a fresh bounded skip attempt.

- Keep Codex update retries revoked after unknown or blank replacement frames until authoritative native composer clearance or fresh banner evidence appears; late writes cannot report an answer for a superseded dialog.
- Hold scheduled loop delivery through ergonomic caller turns, preventing a due
  loop from accepting or completing a caller prompt that needs recovery.

- Recognize Claude 2.1.281's half-circle working title, keeping active turns and
  trust holds from appearing idle while the input composer remains visible.

- Keep startup persona responses out of ergonomic caller turns, including when
  the persona and caller submit identical text or its transcript arrives after
  readiness. Closing cancels waiting callers even if process shutdown fails.

- Preserve cancellation when a queued submission's pending physical write later
  succeeds, so the cancelled operation cannot report success. Commit successful
  loop delivery before running observers can cancel it, preserving fired telemetry.

- Stop delayed paste-recovery Enter keys after raw caller input takes ownership of
  the draft, including direct terminal and xterm input.

- Report an automated Codex update skip as answered only after verified native
  composer clearance; completed writes without a reader or into replaced dialogs
  settle quietly without false startup success.

- Recognize Codex 0.156.1 capitalized model footers when confirming an empty
  native composer, so cancelled draft cleanup can release queued successor input.

- Recognize Codex 0.156.1 folder-access trust prompts, keeping queued input held
  and approving only the known choice when `autotrust` is enabled.

- Keep queued Codex input held when an update screen becomes an unknown or partial
  dialog, until its live native composer returns; a stale visible cursor cannot
  clear replacement text above the old composer. Specific trust rules retain their
  diagnostic labels; other retained holds report `codex-unidentified-dialog`.

- Retry an ignored Codex prompt Enter when the staged paste contains stripped
  control characters, tabs, or carriage-return line breaks.

- Preserve picker and cancelled-draft cleanup authority across automatic terminal
  protocol replies and startup automation; actual caller input still revokes it.

- Clear cancelled staged text and images before successor input, deferring cleanup
  through dialogs. Failed cleanup holds the draft; raw input through `sendKeys`,
  `terminal.sendInput`, or `xterm.input` revokes cleanup authority, and shutdown drops
  deferred cleanup without waiting. A physical clear must be confirmed by a fresh
  native empty composer before successor input; Claude recognizes both its native
  idle screen and its post-picker composer.

- Hold image paste keys until received terminal output has rendered and blocking
  dialogs have cleared, then capture the chip count immediately before pasting.
  Permanent render failures reject the attachment and release its clipboard lock;
  session cancellation also prevents pending image input.

- Cancel Codex update retry timers and pending automated keys when the session closes,
  suppressing late startup success and write-failure warnings after disposal.

- Release cancelled config-lock and clipboard-lock waiters immediately, including
  captured session state, while active holders retain ownership through cleanup.

- Select Codex update-skip choices only from a current validated first-party
  banner and safe-option block, after the update action when present. Selection
  uses the current numbering and never selects an update action whose label also
  contains a skip phrase.

- Keep an acquired Codex config or clipboard lock operation pending until its task
  finishes cleanup when cancellation arrives; cancellable config-lock waiters still
  cancel immediately. Codex model-switch deadlines also
  cancel config-lock waits and release the waiting session input slot. A timeout
  before successful `/model` dispatch never cancels a picker opened by someone else,
  and the initial picker-screen wait honors the same operation deadline. Ordinary
  queued text and images remain held through foreign picker repaints. Raw user
  input revokes active picker navigation and cleanup, including config restoration
  that could overwrite a human choice; uncertain changed defaults emit the existing
  persistence warning.

- Keep queued input suspended when a human dialog clears while the agent is still working,
  including deferred startup readiness. A caller prompt held by the dialog reasserts running
  when it submits, before a queued follow-up can dispatch. Blank or caret-only repaints
  retain the hold until a verified idle composer, and resumed working clearance preserves
  the next idle transition.

- Refresh attention diagnostics when a blocked session switches to a differently
  classified prompt, so consumers see the current human decision instead of a
  stale update-prompt label. Repainting the same blocking rules stays quiet.
- Keep a visible human prompt blocked through caller submissions and rendered turn
  starts or endings, including late Stop hooks. Readiness resumes only after clearance.

- Preserve live-loop cancellation notifications through delayed or retried kill and teardown cleanup. Previously, pausing the scheduler before clearing definitions could suppress these events.

- Keep each live launch’s hook policy bound to its own bridge artifacts during resume. Pending resumes reconcile durable loops at activation; destructive predecessor shutdown joins the reservation outcome, and rollback attempts all files before reporting restoration failures.

- Claude and Codex transcript and diagnostic listeners can stop a session without
  moving pending activity past terminal exit, duplicating finalization, or signaling
  an already-exited PTY while its final transcript records are being delivered.
  An exit immediately after startup waits for already-scheduled warning delivery,
  preserving both subscriber visibility and diagnostic-before-exit ordering.
  A session resumed from an exit listener retains its files, socket, and loops when
  the old launch finishes a deferred or repeated teardown, including through supported
  state-path aliases. Failed launches restore their own published files, CLI cleanup
  preserves newer owners, and superseded loop mutations reject instead of silently
  reporting success.

- Keep human-owned trust gates blocked through partial and unknown replacement
  frames. Queued caller input resumes only after positive native clearance. Both
  adapters withhold trust retries and human clearance while received output is
  still rendering or the terminal has reported a render failure. Claude also waits
  for its visible native input cursor after the final composer paint and retains
  the hold while its native working title remains active.

- Recognize Codex's native composer beneath numbered transcript output and with
  its older model footer. A newly painted bare caret cannot borrow an earlier
  composer's footer to release input held for a human dialog. Live clearance now
  requires its visible input cursor after all received batches render; native approval
  headers still override a stale visible cursor. Partial dialogs stay held while
  ordinary transcript prose and numbered user prompts remain valid. Exact-shaped
  native working rows remain conservatively held. Active work and incomplete
  welcome-box fragments cannot release input.

- Keep Codex transcript polling and activity delivery running after a public listener
  throws, so later records (including turn failure evidence) still reach subscribers.
  The content-free `transcript_listener_error` warning identifies the failed delivery
  channel at most once per watcher, after synchronous transcript delivery;
  `transcript_poll_stopped` remains reserved for actual reader failures.

- Detect startup authentication errors from PTY bytes as soon as they arrive.
  Slow or stalled terminal rendering no longer lets an already-received error
  escape the bounded startup check in either adapter. Startup capture retains only
  a complete UTF-8 prefix within 64 KiB, including for oversized raw chunks.

- Reject hook rewrites with unsafe JSON values or accessors before serialization, and stop wide-value inspection at the validation budget.

- Reject cyclic and excessively deep or wide schema-less hook inputs
  and rewrites without throwing. Validation allows at most 128 edges of depth
  and 100,000 value visits, counting repeated children on each path. Invalid rewrites
  now report `invalid_response` and return no decision instead of reaching the JSON
  serializer with an unserializable graph.
- Reject `NaN` and `±Infinity` in numeric Claude hook fields, for every tool. Because
  `JSON.stringify` encodes them as `null`, a hook handler that returned one in an
  `updatedInput` rewrite used to send the CLI a `null` where its schema requires a
  number. Concrete tool schemas enforce this per field; schema-less tools (MCP,
  generic, future) enforce it structurally over the whole value, nested records and
  arrays included. Such a rewrite is now an invalid result: the bridge fails open with
  no decision and emits `hookError`.

- Bind the Claude browser-tools decline to session disposal. After `stop()`,
  `kill()`, or PTY exit the decline is no longer attempted, and one already in flight
  settles as a cancellation, so a closed session no longer emits a late
  `startup_prompt` / `startup_prompt_write_failed`. The keystroke itself is bound too:
  the non-trust automation barrier waits for render settlement, and a write parked there
  is interrupted immediately on disposal, releases its observation timer, and never
  delivers a stale Escape to a dead PTY. Trust automation already had this lifetime.

- Preserve Claude hook decisions and lifecycle progress when observational listeners
  throw or return rejecting Promises, with one bounded `hook_observer_failed` warning
  per affected invocation. Pending observers do not delay hook replies; diagnostic
  retention is capped at 1,024 registrations per emitter. Promise constructor/species
  metadata must permit native reaction attachment; attachment throws are reported
  and remain retryable. Warning payloads are
  frozen before delivery. Incoming
  Claude hook events are deeply frozen before observation, and throwing observers
  no longer truncate subsequent hook-scoped status or transcript notifications.

- Snapshot Claude hook responses before validation so later mutations or custom accessors cannot replace validated rewrites on the wire. Capture wire output and blocking decisions before activity listeners run.

- Preserve Claude `StopFailure` hooks with missing or changed diagnostic fields. Those
  fields are now typed as optional `unknown`, matching ingress. Browser logs show a
  bounded rejection reason instead of unrelated assistant text or a blank summary.

- Route Codex tool-keyed hooks from own properties only. A `PreToolUse` map is a
  plain object, so a tool name matching an inherited member (anything on
  `Object.prototype`, or a key on a caller-supplied prototype) used to resolve to a
  function the caller never registered for that tool and run it against the hook
  event. Both the exact-name and `unknown` lookups now require an own property,
  matching Claude routing.
- Hold the cross-process update lease for an aborted updater's surviving process
  group. An update probe that was aborted without confirming its process group had
  exited used to release the lease anyway, so another Elwood host could start a
  competing installer while the first updater's descendants were still running.
- Bound the cleanup of an aborted version, capability, or update probe to one
  extra second: retry process-group termination, fall back to the direct child,
  and keep an unresolved group on an asynchronous reaper that never extends host
  shutdown or retains captured output. A process group is signaled only while its
  leader is unreaped, so a reissued group id is never killed. An update probe whose
  group stays unconfirmed now reports that group in its typed error details.
- Serialize `listModels`/`setModel` through the session input queue: a model
  operation owns the queue until its picker flow settles, so overlapping model
  calls, queued commands, and messages can no longer be typed into a picker while
  the operation that opened it is running. `compact`'s delayed recovery Enter is
  cancelled once a later operation takes the composer, rather than queued behind it.
- A Codex `setModel` interrupted by session termination waits for the CLI process
  to exit before restoring `config.toml`, bounded at five seconds so a process that
  never reports an exit cannot hold the shared config lock. Session status alone
  (`stopped`, `killed`, `torn_down`) no longer releases the restore, since teardown
  records those even when its signal did not take. The wait now applies whether the
  switch succeeded or failed: the question is whether the dying CLI can still write
  `config.toml`, not whether Elwood's automation worked.
- A Codex `setModel` still waiting for its `config.toml` lock rejects
  with `session_not_running` as soon as its own session closes, instead of staying
  pending until the session ahead of it finishes its transaction and exit wait. A
  cancelled call never runs its switch when the lock frees.
- Stop non-trust startup automation from writing into a trust gate that arrived while
  the previous screen was still rendering. The Codex update skip (including its retries)
  and the Claude browser-tools decline now observe all received PTY output and re-check
  the settled frame before writing, the guarantee queued caller input already had. A
  withheld write is silent and stays retryable; the trust responder is unaffected and
  still answers trust gates itself.
- Hold queued input on an unrecognized gate behind a recognized native header
  prefix (`Do you`, `Is this`, `Trust the`, ... — PRD §5.4 lists them): a reworded
  question with selectable options and a frame-ending native footer, and no
  conversation above, now blocks for a human with the attention label
  `<agent>-unknown_gate-prompt` under every `autotrust` value and is never answered
  automatically; previously readiness could type the queued message and Enter
  into it. Gates outside that grammar (other leading words, other footers) are
  still not held. Dialogs that already block keep their existing labels.
- Bound Codex in-TUI update skipping to one attempt per appearance of the update
  screen: an exhausted retry no longer restarts on the next frame of the same
  screen, and a stale attempt's late completion cannot start an overlapping retry
  loop or report success or a write failure for the newer screen. A skip write
  rejected after the update screen already cleared no longer fails a healthy
  headless run as `blocked_prompt`. A reappearing update screen is still skipped again.
- Emit the `attention` activity for a blocking prompt that painted while the
  session was still `starting`. Such a session already became `blocked`, but
  without the human-decision event, so a headless `elwood` run never reported
  `blocked_prompt`.
- A failed `listModels`/`setModel` now cancels the model dialog it left open
  before releasing queued input, and holds queued messages, commands, and `/login`
  while a dialog it could not cancel stays visible. Picker text quoted in a reply
  is never cancelled, so cleanup cannot interrupt a running turn.
- `setModel` no longer resolves on the partially painted frame that precedes
  Claude's cache warning (it reported success without confirming the switch), and
  queued input stays held while a Claude switch dialog is still painting.
- Model-picker cleanup also covers a dialog that paints up to a second after the
  failure (a late picker, Codex's reasoning level, Claude's cache warning). A model
  operation now rejects without writing when model picker text is already visible.
- `compact`'s recovery Enter can no longer be typed into a model picker opened by
  a concurrent `listModels`/`setModel` (where Enter saves the highlighted model as
  the default): it now waits for the picker operation to release the input queue.
- Snapshot image bytes and relative paths when facade methods are called, including
  turns queued behind another response or waiting for session startup. Facade copies
  count against the same 200 MiB per-session ceiling as sends on the raw `session`.
- Reject FIFO state/config files without hanging.
- Runtime cleanup drains received terminal output before disposing the renderer —
  for up to one second, including output that arrives while it drains — so the
  final `terminal:data` tail is delivered (possibly after `terminal:exit`) instead
  of dropped. `--head` now mirrors through cleanup, so the agent's final frames
  (for example its last words before an unexpected exit) are no longer cut off.
- Bind automatic trust approvals to the active dialog and revalidate every write,
  preventing quoted transcript headers or unknown intervening titles from
  authorizing unrelated permissions. Cancel stale trust attempts quietly while
  keeping readiness and queued input gated until the native dialog clears. Retry
  early numbered trust writes that the CLI has not yet consumed. Bound both
  navigation styles to the session and current dialog generation; unsupported or
  exhausted trust automation becomes a recoverable block after five seconds.
  Image attachment is held by the same trust gate as text input.
- Require a trust dialog's native explanatory copy before any automatic approval:
  a bare allowlisted header with affirmative options is held, never typed into,
  and becomes answerable only once its native body paints (recoverable `blocked`
  after five seconds otherwise). Skill, plugin, and MCP gates are unchanged.
- Release the cross-process update lease atomically. A second Elwood process polling
  at the instant the owner released could recover the half-removed lease as stale
  and run a duplicate `autoupdate` right after the first.
- Publish the cross-process update lease atomically. An Elwood process killed
  while claiming the lease could leave a partial owner record that made every
  later `autoupdate` on that machine skip its update until the cache was removed
  by hand.
- Queued input now renders and observes all PTY output already received before
  each write, so a trust or permission dialog that was received but not yet
  rendered still holds the paste, its Enter, and recovery Enters. The compact
  recovery Enter follows the same rule and is cancelled once a later queued
  operation dispatches. On the terminal handle, `settled()` now also covers output
  received while waiting (it still never rejects), and the new read-only
  `renderFailed` property reports a failed render, after which queued input stays
  withheld.
- Keep text CLI output limited to agent responses by default. Use
  `--show-session-id` to print the retained session ID on stderr, or find it
  with `elwood sessions`. Session retention and JSON/JSONL records are unchanged.
- Batch terminal rendering, improving throughput across parallel sessions:
  adjacent PTY chunks share one render and one `terminal:data` event (at most
  64 KiB, flushed within 4 ms), so event chunk boundaries and intermediate frames
  are no longer guaranteed. Direct terminal disposal settles pending writes
  immediately. Real PTY reads pause when unrendered output reaches 1 MiB and resume
  below 512 KiB, so a runaway producer cannot grow the render backlog without bound;
  a paused PTY resumes as soon as its child exits, so a draining backlog cannot
  strand unread tail output.
- Recognize only native Codex warning banners, keeping quoted private prompt text
  out of warning events by requiring the current native welcome region.
- Validate all concrete Claude tool input fields and typed hook fields, constrain
  permission rewrites to tool-specific handlers, and accept nullable Codex descriptions.
- Bound the wait for another Elwood process's `autoupdate` to 60 seconds. A
  contender that is still waiting then skips its update and continues with the
  installed CLI, reporting `agent_update_failed` with `errorCode: "update_active"`
  instead of waiting indefinitely; the active owner's lease is never evicted.
- Match Claude task identifiers and plan permission objects to the native hook
  schemas so valid task and plan inputs reach their handlers.
- Contain clipboard pipe failures during Codex image attachment, and retain the
  clipboard lock until the restore process exits.

## [0.1.3] - 2026-09-14

- Keep live session warnings quiet in text and JSON CLI output, including model
  discovery; enable them with `--verbose` or `--debug`. JSONL warning events and
  fatal errors remain available as before.

- List both Claude and Codex catalogs in bare `elwood models`, with agent
  associations, partial failure diagnostics, and one shared timeout budget.
  Explicit `--agent` keeps the single-agent output contract.

- Preserve new CLI sessions by default so they can be listed and resumed; use
  `--ephemeral` to remove new or resumed Elwood state after the run.

## [0.1.2] - 2026-09-13

- Preserve the inherited PATH when an interactive login shell exits successfully
  without returning the PATH probe.

- Keep permission dialogs blocking across cursor movement and hold slash-command
  input and recovery Enter while a decision is pending; cancel expired picker submissions.
- Reject planted state-directory and generated-file links before permission changes or writes.
- Forward `highTrust` on start-or-resume, wait for model-discovery readiness,
  and resolve session listings independently of agent-specific environment defaults.
- Align foreground interactive launches with login-shell agent detection.
- Correct trust and IPC-persistence documentation, include linked package references,
  and revalidate mutable website sprites using fresh URLs for previously cached clients.

## [0.1.1]

First usable public release.

0.1.0 was published from a checkout that sat 18 commits behind `main`. It
shipped without the `resume`, `sessions`, `interactive` and `models`
subcommands, without `--high-trust`, without agent auto-detection, and with a
stale README. Nothing was wrong with 0.1.0's own code; it was simply built from
the wrong commit. 0.1.1 is the same work published from `main`, and is the
version to install.

### Added

- **The `elwood` CLI now explains and cleanly overrides its effective behavior.**
  `--no-stream` and `--no-verbose` reverse inherited boolean defaults,
  `--no-defaults` bypasses saved config and `ELWOOD_*` run settings, and
  `elwood config effective` reports validated launch/output values with their
  provenance without starting an agent. Routine warnings now reach stderr for
  text and JSON runs, `--verbose` is a concise elapsed progress view, and
  `--debug` retains full sanitized event detail. JSONL records include elapsed
  timing plus tool-call correlation IDs when available. Help, validation errors,
  resume/persona/ephemeral wording, and the new scripting guide now make defaults,
  recovery actions, and lifecycle effects explicit. (§5.8/§12A,
  C-API-48/C-CLI-02/03/08/10/11/14/19/20)
- **The `elwood` CLI can now mirror the live agent TUI in the current terminal.**
  `--head` sends the agent's ordered raw VT/ANSI stream to terminal stderr while
  preserving the final text or JSON result on stdout, including cursor-addressed
  redraws, alternate screens, colors, spinners, and OSC title changes. It follows
  terminal resizes, restores terminal modes on every handled outcome, and treats
  Ctrl-C like the existing interrupt lifecycle. The display is intentionally
  view-only and cannot be combined with `--stream`, `--verbose`, or JSONL.
  Pending terminal writes are bounded by bytes and frame count, so a stalled
  terminal becomes a clean run failure instead of an unbounded memory queue.
  An argument-free `elwood` invocation now prints help instead of waiting for a
  prompt. (§12A.1/§12A.6, C-CLI-02/C-CLI-18)
- **The `elwood` CLI gained `sessions`, `resume`, `interactive`, and `models`
  commands.** `elwood sessions` lists Elwood-owned session records (id, agent,
  workspace, `createdAt`/`lastUsedAt`, `resumable`, socket-presence `live`) as an
  aligned table or one `{"type":"sessions"}` JSON document without starting an
  agent. `elwood resume <id> [prompt...]` is a parse-time rewrite of
  `run --resume <id>`. `elwood interactive [id]` runs the real `claude`/`codex`
  TUI in the foreground with Elwood's resolved agent, model, effort, workspace,
  and posture passed as the agent's own flags — no PTY, automation, observation,
  or state — resuming a stored session's own conversation when given an id.
  `elwood models` starts the agent briefly, reads its model picker through the
  public `listModels` operation, tears the session down, and prints a table or a
  `{"type":"models"}` document of `AgentModelOption` rows. The adapters' launch
  flag mapping now lives in shared `claudeLaunchArguments`/`codexLaunchArguments`
  builders so interactive and headless launches cannot drift. (§12A.7–§12A.10,
  C-CLI-23 through C-CLI-26)

- Claude Code and Codex CLI adapters that run the real interactive CLI in a
  PTY, launched through the user's login shell, and observe it through a
  headless xterm.js model. macOS only; Claude Code 2.1.144+ and Codex CLI
  0.124.0+ with a `strictVersionCheck` option to fail closed on unparseable
  versions.
- `ClaudeSession` / `CodexSession` classes as the primary API: synchronous
  construction, lazy start on first use, `send(prompt)` returning the turn's
  assistant text, `stream(prompt)` yielding typed `text` / `thinking` /
  `tool_call` / `tool_result` events, and `close()`. Turns end on a
  deterministic transcript boundary, with no whole-turn timeout unless
  `timeoutMs` is passed. The eager `startClaude` / `startCodex` factories are
  deprecated but remain available.
- The full control surface on every session: `sendMessage`, `sendPrompt`,
  `sendGuidance`, `sendKeys` (string or raw `Uint8Array`), `resize`,
  `interrupt`, `compact`, `listModels`, `setModel`, `waitForStatus`,
  `waitForActivity`, `stop`, `kill`, and `teardown`, plus the exported
  `ElwoodAgentSession` type for code generic over either adapter.
- Typed hook handlers for Claude and Codex hook events, delivered over a
  local, token-protected IPC bridge with runtime validation. Handlers fail
  open; failures surface as `hookError`.
- A unified `activity` event stream (messages, reasoning, tool calls and
  results, web searches, hooks, warnings, lifecycle) with normalized
  `toolName` / `toolInput` / `toolOutput` / `turnId` fields, alongside `hook`,
  `hook:<Name>`, `warning`, `loop`, `status`, `terminal:data`,
  `terminal:exit`, and Codex-only `codex:transcript`.
- Raw `terminal:data` output for host-rendered terminals, with a 128 KB
  replay buffer for late subscribers and exactly-once `terminal:exit`.
- Persisted, resumable sessions: a minimal session record under
  `<cwd>/.elwood` or a caller `stateDir`, `resumeClaude` / `resumeCodex`, and
  `startOrResumeClaude` / `startOrResumeCodex`, which fall back to a fresh
  start only on `state_not_found`, `resume_unavailable`, or
  `adapter_mismatch`. Resume restores the persisted launch posture and
  reaches readiness in about one second.
- Recurring loops (`createLoop`, `listLoops`, `cancelLoop`, and the opt-in
  `parseLoopCommand` helper) with fixed or idle cadence, per-session limits,
  seven-day expiry, a redacted `loop` event, and a private sidecar that
  survives stop and resume.
- Image attachment on `send`, `stream`, and every send method via `images`
  (`{ path }` or `{ data, format }`), validated and bounded before submission
  and confirmed by the CLI's `[Image #N]` chip. Codex attachment drives the
  macOS clipboard under a process-wide lock.
- Model control: `listModels` / `setModel` through the adapter's `/model`
  picker without touching the user's saved defaults, `model` and
  `reasoningEffort` start options on both adapters, and the standalone
  `listClaudeModels` / `listCodexModels` probes.
- Claude login recovery: `claude_not_authenticated` at startup, a live
  `login_expired` warning mid-session, and `ClaudeSession.login()` to drive
  `/login` with a human-supplied authorization code.
- A `persona` start option delivered as the guaranteed first user message,
  and an optional best-effort `autoupdate` preflight that never fails a start
  when the installed CLI already meets the minimum version.
- Automatic answers for a narrow allowlist of startup prompts: workspace trust
  (opt-in `autotrust`), Codex hook-trust and update dialogs, and Claude's
  browser-tools onboarding. Any other dialog leaves the session `blocked`.
- The `elwood` executable: one headless turn with text, `--output json`, or
  `--output jsonl` protocols, `--stream`, `--verbose`, `--debug`, stdin and
  ordered `--image` input, `--timeout`, `--persona`, model and posture flags,
  `--keep` / `--resume` / `--ephemeral` continuation, signal-safe cleanup, and
  stable exit statuses (`0`, `1`, `2`, `124`, `130`).
- `--head` mode that mirrors the live agent TUI in the current terminal on
  stderr while keeping the final result on stdout, view-only, with terminal
  state restored on every outcome.
- `elwood config` with one strict global JSON file, typed keys, `ELWOOD_*`
  environment overrides, flag > environment > config > built-in precedence,
  `--no-defaults`, and `config effective` to explain resolved values and their
  sources without starting an agent.
- CLI agent auto-detection: with no `--agent`, `ELWOOD_AGENT`, or config
  `agent`, a new run tries `claude` then `codex` in the login shell and fails
  with `no_agent_found` (status 2) when neither resolves. Error records
  emitted before an agent was selected report `agent: null`.
- An agent-neutral "never ask for permissions" switch: `--high-trust` /
  `--no-high-trust`, `ELWOOD_HIGH_TRUST`, the `highTrust` config key, and
  `highTrust?: boolean` on both session classes and both resume functions. It
  expands to Claude `permissionMode: "bypassPermissions"` or Codex
  `sandbox: "danger-full-access"` with `approvalPolicy: "never"` before the
  posture is persisted and the process spawned. Combining it with an explicit
  per-agent posture is rejected: the CLI names both sources as a usage error and
  the library throws `claude_high_trust_conflict` / `codex_high_trust_conflict`.
  `config effective` reports `highTrust` and attributes the posture it decided
  to the high-trust source. Claude's one-time "running in Bypass Permissions
  mode" acceptance dialog is an allowlisted trust prompt answered under
  `autotrust` (`startup_prompt` label `bypass_permissions`).

### Changed

- Published as `@with-logic/elwood` under the MIT license.
- The published package runs no install scripts. `dist/` is built before publish
  (`prepublishOnly`) and shipped in the tarball, so `npm install -g
  @with-logic/elwood` needs no build step and raises no npm allow-scripts
  prompt for Elwood itself. Working from a checkout now requires an explicit
  `npm run build` before `npm link`.
- Warnings are live-only events. Nothing is persisted, replayed, or counted;
  there is no `session.warnings` property.
- The persisted session record holds only schema version, `elwoodSessionId`,
  adapter, `cwd`, and per-adapter resume state. Terminal size is not
  persisted; pass `initialSize` on resume.
- Codex `tool_call` activity reports the bare exec command as `toolInput`
  rather than the CLI's JavaScript harness wrapper.
- `ClaudeEventMap`, `ClaudeEventName`, and `ClaudeEventHandler` are the
  primary names for the Claude session event map; `ElwoodEventMap`,
  `ElwoodEventName`, and `ElwoodEventHandler` remain as deprecated aliases.
- An object-form Codex `PreToolUse` handler's `unknown` entry now receives only
  `mcp__*` / `unknown:*` tools; a `Bash` / `apply_patch` event with no per-tool
  handler yields no decision.
- The local dev apps are no longer compiled into `dist/`, and their `ws` and
  browser xterm dependencies moved to `devDependencies`, so consumers install
  only what the library uses.

### Fixed

- **Headed runs no longer suspend themselves or leave the invoking terminal unusable.**
  Interactive version and capability probes now run in an isolated process session,
  preventing their shell-managed commands from stealing the real terminal's foreground
  process group. `--head` can therefore restore cooked input and display modes before
  returning to an interactive shell, without a cleanup-time `SIGTTOU` stop or leaked
  terminal-protocol replies. Its defensive restore now also pops the Kitty keyboard
  enhancement mode used by current agent TUIs, so subsequent shell keystrokes remain
  ordinary text instead of encoded key-event sequences. (§12A.6, C-CLI-18)
- **Codex's startup update dialog no longer wedges headed or headless runs.**
  Codex 0.153.x can paint its numbered update menu before its input loop accepts
  the first safe Skip hotkey. Elwood now retries that hotkey for a bounded interval
  only after revalidating the complete current update dialog, and the CLI no longer
  mistakes the responder-owned dialog's replayed blocking edge for a human prompt.
  A persistent or unanswerable update dialog now fails and cleans up boundedly even
  without `--timeout`; no retry can escape into the composer or another dialog.
  (§5.5/§12A.2, C-CODEX-12/C-CLI-05)
- **Headless turns now survive real-CLI startup, resume, and teardown races.**
  Codex 0.153.3 can accept the 10-second fallback paste into its cold-start
  placeholder, swallow it during a later boot repaint, and appear to finish an
  empty turn; ergonomic turns now require positive submission evidence, replay
  an unaccepted prompt at most twice, and fail explicitly instead of reporting
  false success. A resumed Claude turn no longer treats its stale composer as
  an immediate end before real work paints. The headless owner also ignores
  transient attention from trust prompts it is already authorized to answer,
  and macOS teardown retries the short-lived post-exit `EPERM` process-group
  window instead of surfacing `cleanup_failed`. (§5.3/§5.8/§12A, C-API-48,
  C-TURN-03, C-CLI-05/09)
- **Claude model switches now complete through model/effort cache warnings.**
  Claude 2.1.258 may interpose `Switch model?` or `Change effort level?` after
  Elwood applies a session-only picker choice; Elwood previously treated that
  dialog as successful picker closure and returned while the session was still
  waiting. Elwood now recognizes numbered and unnumbered variants, navigates
  from the rendered cursor to the affirmative action, confirms the built-in
  cache warning, and waits for the idle composer before resolving `setModel`.
  Recognition is scoped to the bottom-most live dialog and revalidated before
  Enter, so transcript text cannot spoof a cache warning or composer. Hook-requested
  `PreModelSwitch` confirmations remain blocking and human-controlled. (§5.3,
  C-API-24/C-ATTN-04)
- **Concurrent Codex starts no longer race global npm updates.** Codex's live
  update dialog is now input-blocking until its rendered frame clears, so queued
  persona/caller input cannot press Enter on the default "Update now" action when
  a prompt layout is partial or drifts. Elwood still skips every recognized safe
  option automatically. Separately, `autoupdate` now holds an atomic per-user,
  per-adapter cross-process lease around the global updater; another Elwood host
  waits asynchronously, skips its duplicate install, and validates the resulting
  binary. The lease uses a stable account cache across differing `TMPDIR` values,
  records its owner/generation so live or successor updates cannot be evicted,
  and recovers dead owners safely. Failed partial installs also invalidate version
  and capability caches before validation. Coal Harbor and other consumers need
  no API or configuration changes. (§5.5/§9.2, C-CODEX-12/C-PERF-04/C-LIFE-09)
- **Claude's current cursor-style workspace trust prompt is auto-approved again.**
  Claude 2.1.252 replaced the older numbered, affirmative-first layout with an
  unnumbered menu that defaults to `No, exit`; the responder recognized its header
  but found no numbered affirmative, wrote nothing, and the readiness fallback
  could report `ready` over the still-visible gate. Elwood now supports both
  layouts, navigates cursor menus to the affirmative before Enter, keeps their
  entire option region out of header recognition, and verifies the real trust
  screen clears before readiness. The gate remains independent of Claude's
  `bypassPermissions` / `--dangerously-skip-permissions` policy. (§5.1/§5.3,
  C-CLAUDE-10/C-CLAUDE-14/C-E2E-09)
- **Modern Codex final replies now carry their text on `assistant_message`
  activity.** Codex 0.149.1 writes replies as assistant `message` response items
  with `phase: "final_answer"` and `content[].output_text`; Elwood previously
  expected a plain string (or a legacy `agent_message` duplicate), so consumers
  received a textless event and could silently discard the reply. Elwood now
  extracts the full final-answer text—including `@mentions`—while keeping
  commentary and user/developer transcript records out of assistant activity.
  (§5.4/§7A.4, C-API-12/C-CODEX-16)
- **Claude's `Not logged in · Run /login` sign-out is now detected mid-session.**
  A ready Claude session that gets logged out mid-run renders `Not logged in`
  (paired with a `run /login` hint) — a different wording than the `Login expired`
  / `Session expired` / `OAuth token revoked` banners Elwood already recognized.
  That form previously went undetected mid-session, so no `login_expired` warning
  fired. It now surfaces the same content-free `login_expired` warning (+ `warning`
  activity), leaving the session alive to recover via `session.login()`. (§5.3/§5.7,
  C-CLAUDE-17/18)
- **Codex's in-TUI update prompt is now re-skipped on the restart loop.** Elwood
  always skips Codex's interactive "update available" prompt (it never selects
  "Update now"; the real update is the `autoupdate` preflight). The skip was latched
  once per session, so if Codex restarted and the SAME update screen reappeared — the
  update did not take — the session got stuck looping on it. The skip is now
  edge-triggered: it re-arms when the update screen leaves the frame and re-skips the
  reappearance. (§5.5, C-CODEX-12)
- **Autoupdate is now best-effort and never fails a start on its own.** When
  `autoupdate: true` and `claude update` / `codex update` fails (a flaky network,
  a partial native-installer download, contention during a fleet launch), Elwood no
  longer rejects `startClaude`/`startCodex` with `claude_update_failed` /
  `codex_update_failed`. If the INSTALLED CLI still meets the minimum version, the
  session starts from it and Elwood emits a live `agent_update_failed` warning (safe
  diagnostics only: installed version, an allowlisted error code, bounded stderr).
  Startup fails only when the installed version is actually below the minimum. The
  warning is zero-burden — a consumer that does not subscribe to `warning` is
  unaffected and the session still reaches `ready`. (§9.2, C-LIFE-11)
- **A failed shared update no longer poisons the process.** A once-per-process
  update/probe cache that rejected was retained and replayed, so one failed
  `claude update` could reject every concurrent roster start AND every later start
  until the process restarted. Cached probes (autoupdate, version read, capability
  detection) now never retain a rejected result: concurrent callers share one attempt
  and a later caller re-attempts rather than inheriting the failure. (§9.2,
  C-LIFE-09/11)

- Trust, update, and model-switch dialogs on current Claude and Codex releases
  are recognized and answered; unrecognized dialogs block instead of guessing.
- Hook payloads are measured identically on both sides of the bridge, and
  multibyte characters split across socket chunks are decoded correctly.
- Cleanup is retryable: a failed `stop` / `kill` / `teardown` never latches,
  and post-exit `stop` / `kill` reject with the typed `termination_failed`
  rather than a bare `Error`.
- Headed CLI runs restore the invoking terminal's input and keyboard modes.
- `startOrResumeClaude` / `startOrResumeCodex` forward `reasoningEffort` (and
  every other resume option) on the resume path; a resumed session no longer
  silently loses the requested effort.
- A hook event other than `Stop` arriving after `Stop` (for example
  `Notification` or `FileChanged`) no longer clears the turn-completeness
  oracle, so late assistant text cannot leak into the next `send` / `stream`
  turn.
- Codex sessions no longer emit a false `transcript_records_dropped`
  (`unread_backlog`) warning on every turn after roughly 256 turns; each `Stop`
  now reads the transcript with a bounded per-pass scan.
- `terminal:data` replay never begins with U+FFFD; the 128 KB replay buffer
  trims on a UTF-8 code-point boundary.
- `compact()` no longer sends a stray Enter when the `/compact` write resolves
  after the compact timeout has already rejected.
- `send` / `stream` bind a turn to the first event that carries a `turnId`
  (Codex) rather than the first event of any kind.
- A transcript truncation or rotation discards the old file's buffered partial
  line instead of gluing it onto the new file's first record.
- A `PostToolUse` handler returning `{}` is accepted as "no decision" instead of
  failing open with a spurious `invalid_response` `hookError`.
- The per-hook `timeout` written into generated Claude settings and Codex
  overrides is now `hookTimeoutMs` rounded up plus five seconds, so the CLI
  never kills a hook before Elwood's fail-open reply arrives.
- `ClaudeSession.login()` no longer accumulates abort listeners and pending
  promises over a long polling flow.
- Codex `setModel` restores `config.toml` atomically (temp file plus rename,
  symlink written through, mode preserved); a crash can no longer leave the
  user's config empty. When no `config.toml` existed before the switch, the
  `codex_default_model_persisted` warning now says the picker created the file
  and Elwood left it in place.
- `setModel` reports "Could not locate the picker cursor." (still
  `model_automation_failed`) when rows parse but no cursor is rendered.
- Session records and the loop sidecar are read without following symlinks and
  are rejected as `state_corrupt` unless they are private (`0600`) regular
  files owned by the current user. Socket homes are keyed on the resolved
  `stateDir`, so relative spellings of one state directory share one home.
- A loop cancelled before its submission rejects with the typed
  `loop_submission_failed` error (with `details.loopId`) instead of a bare
  `Error`.
- A CLI version or update probe that times out or overflows now kills its whole
  process group, so a grandchild cannot outlive the bound or pin the event
  loop.
- Hook-bridge decisions larger than about 64 KiB are no longer truncated on
  macOS.
- The node-pty spawn helper's executable bit is checked before it is set, and a
  failed `chmod` is tolerated on read-only installs.
- `elwood` structured error records emitted before an agent was selected report
  `agent: null` instead of a hard-coded `"codex"`; auto-detection probes both
  agents concurrently; a login shell that cannot run the probe fails with
  `no_agent_found` naming the shell and errno; adapter-option conflicts with an
  auto-detected agent say so and suggest `--agent <other>`; config write
  failures name the path and errno; text-mode error diagnostics are suppressed
  only when stderr has closed, not stdout.
