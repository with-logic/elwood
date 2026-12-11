# Extended real-CLI test inventory

PRD §9.2 verifies a candidate CLI with the complete §12 signal survey and decision smoke set. The survey implementations are `signal-survey-claude` and `signal-survey-codex`. The remaining files below are optional tools for investigating a particular release or regression. Names are relative to `tests/e2e/` and omit `.e2e.ts`. This inventory covers the 132 files present when the canary was introduced.

## Candidates for fixture replay

| Files | What to replay or capture |
| --- | --- |
| `auto-mode-decline-claude`, `auto-mode-offer-at-ready-claude`, `auto-mode-offer-claude`, `auto-mode-offer-draft-claude`, `auto-mode-offer-prepaint-claude`, `auto-mode-offer-resize-claude`, `auto-mode-sends-claude` | Replay Claude 2.1.332's offer, setup and staged-after-close captures. Capture partial paint and draft frames where missing. Advance a fake clock through pending sends and resizing. |
| `backstop-release-claude`, `backstop-release-codex`, `claude-live-clearance`, `codex-live-clearance`, `claude-trust-backstop`, `codex-trust-backstop` | Record the trust answer, cursor, first cleared frame and writes. Use the existing backstop unit harness to drive the deadline. |
| `claude-compact-question`, `claude-questions`, `codex-questions`, `codex-question-narrow`, `codex-question-turn-end`, `codex-question-interrupt` | Use the versioned `questions/` frames, hooks and rollout fixtures for option, editor and cancellation states. Capture the closing frame and tool result where absent. |
| `claude-model-selectors`, `claude-model-switch-after-turn`, `model-picker-short-pane-claude`, `codex-model-picker-narrow`, `codex-default-model`, `codex-profile-model-default` | Feed the versioned `model-picker/` frames through the fake PTY, including a post-turn confirmation. Seed profile/default config separately and check restored contents. |
| `codex-effort-lapse-wait`, `codex-footer-model`, `codex-ready-configured`, `codex-ruled-composer`, `codex-separator-wrap-footer`, `resume-ready-codex`, `permission-footer-claude`, `named-session-claude` | Replay boot, configured and wrapped composer rows in sequence. Advance a fake clock past the startup deadline. Use the Codex 0.172 boot and 0.174 composer captures and Claude's mode-footer and named-input captures. |
| `codex-native-startup`, `codex-native-update`, `resume-update-offer-codex`, `start-update-offer-codex`, `update-answer-codex`, `update-dialog-codex` | Replay versioned `update/` and `trust/` frames, including clipped choices. Assert the exact key, ordering against queued input and dialog state. |
| `trust-prompt-claude`, `trust-ready-codex`, `trust-retry-codex`, `trust-caller-input-codex`, `codex-trust-back`, `trust-workspace-hooks-claude`, `trust-workspace-load-rows-claude`, `trust-workspace-permissions-claude` | Drive the captured trust screens through partial paint, delayed clearance, a caller write, or refusal. For workspace-specific decisions, pair frames with their project settings. |
| `unrecognized-startup-claude`, `unrecognized-startup-codex` | Replay a fresh login/onboarding frame and the next paint, using the Claude 2.1.339 startup fixtures and a captured Codex sign-in frame. Assert the session stays held until the expected screen. |
| `attention`, `attention-working`, `delivery-receipt`, `guidance-interrupt-claude`, `guidance-queued-turn-claude`, `guidance-send-id`, `guidance`, `send-during-stop-hooks-claude`, `stop-status-send-claude`, `stop-status-send-codex` | Capture hook, status, draft and delivery order for the affected send. Reproduce delayed hook completion with a controlled promise and assert which message gets the receipt. |
| `codex-commentary`, `exec-command-codex`, `transcript-claude`, `transcript-drop-codex`, `transcript-not-created-claude`, `transcript-removed-codex`, `claude-task-origin` | Feed representative transcript/rollout records and hooks to the reader. For file races, append, truncate or remove a temporary file. Use synthetic text when exact content matters because the survey scrubs it. |
| `osc-title`, `working-title-claude`, `read-screen` | Replay captured OSC title bytes, alternate-buffer entry and terminal text at the recorded pane size. Preserve the final live viewport when adding a missing capture. |
| `turn-failure-codex-provider`, `usage-limit-claude` | Capture the native failure hook, quota fields or failed rollout for each loopback response. Replay synthetic payloads through the parser and count warnings per turn. Retain the live provider test until every response category has a trace. |

## Redundant for daily verification

| Files | Existing proof and remaining use |
| --- | --- |
| `version-newer-than-verified` | The version probe runs on the candidate during the canary. `tests/unit/version-newer-than-verified-preflight.test.ts` and `tests/unit/session-version-newer-than-verified.test.ts` exercise the threshold, delivery and warning fields. Keep the optional live check for changes in probe behavior. |
| `turn-failure-activity-claude`, `turn-failure-activity-codex` | The rejected-turn surveys establish the native rejection signals. `tests/{claude,codex}/session-turn-failure-activity.test.ts` test projection onto the public activity stream. |
| `codex-update-selection` | This test already uses a fixture rendering inside a PTY. `tests/unit/codex-update-selection.test.ts` checks the selection; only the PTY transport adds a distinct assertion. |
| `cli-commands-scratch`, `codex-test-end`, `seed-codex-home` | These assert the test harness's result, disposal and file permissions. Running them on each CLI version adds no compatibility evidence. |

The Codex sign-in privacy cases C-E2E-49 and C-E2E-53 use captured screens in `tests/codex/session-sign-in-privacy-replay.test.ts`. The real shell export is covered in `tests/unit/launch-handoff-credentials.test.ts`. The `codex/startup-trust` canary opens the native key field at 40 columns.

## Keep as optional integration tests

| Files | Boundary that warrants a live check |
| --- | --- |
| `agent-flows`, `simple-ergonomic`, `codex-native-response`, `compact-model`, `tool-turn-claude`, `tool-turn-codex`, `interrupt`, `rejected-turn-claude`, `rejected-turn-codex` | Exercise public send/stream/compact behavior, real hook delivery, recovery and persisted conversation continuation. |
| `cli`, `cli-commands`, `cli-detect`, `cli-session-id`, `runtime-edge-flows`, `long-state` | Exercise compiled command output, paths, persisted state and PTY process behavior from outside the library. |
| `claude-hook-bridge`, `codex-hook-bridge`, `fidelity`, `resume-posture`, `high-trust`, `speed`, `reasoning-effort` | Verify the invoked binary actually honors bridge, permissions, service tier or effort configuration. Some tests observe a local provider's HTTP request. |
| `codex-login-shell-home`, `codex-login-shell-home-cwd`, `codex-login-shell-home-symlink`, `backstop-release-profile-codex`, `probe-slow-profile-claude` | Depend on real shell startup ordering or directory resolution. |
| `codex-config-strings`, `codex-resume-model`, `model-picker`, `config-lock-codex`, `codex-stop-commit` | Check config persistence and restoration, concurrent writers or committed data immediately after a stop. |
| `composer-cleanup`, `images`, `long-persona`, `paste-recovery`, `pasted-content-claude` | Validate how a real composer consumes image, paste, draft and Enter writes. |
| `claude-fullscreen-canary`, `claude-home-guard`, `claude-home-isolation`, `codex-home-isolation`, `codex-ready`, `codex-snapshot-reap`, `scratch-marker-cleanup`, `scratch-processes`, `scratch-sweep`, `teardown-reap` | Check actual processes, writable homes, renderer selection, or cleanup after failure. A recording cannot establish that a process exited. |
| `trust-prompt-claude-concurrent`, `trust-slow-boot-claude`, `codex-autotrust-folder` | Preserve coverage of independently started sessions and exactly which writes an automatically answered native gate accepts. |
