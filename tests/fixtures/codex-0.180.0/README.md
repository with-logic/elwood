# Codex 0.180.0 captures

`display-name-composer.txt` is an idle composer captured from a live Codex 0.180.0 session at 189 columns on December 22, 2026. The directory and thread title were replaced with neutral text. Codex 0.180 writes the model's display name with a space (`GPT-6.3 Astra`). Earlier versions used a hyphen (`GPT-6.3-Astra`). The rule above and below the composer counts only at the drawn width.

`approved-command-100.txt` is an idle composer captured from a live Codex 0.180.0 session at 100 columns on December 23, 2026, after a person approved one shell command. The message above it wraps onto a second row. Codex draws `✔ You approved codex to run …` between the turn's summary and its reply. The directory was replaced with neutral text of the same length.

`signals/approval.jsonl` holds the hooks up to one open approval request, recorded by the signal survey (`tests/e2e/signal-survey-codex.e2e.ts`) on Codex 0.180.0 on December 23, 2026. The survey then cancels the request, so its command never runs. The survey replaces text with its length and IDs with labels. The other recorded rows were removed. The `PermissionRequest` has no `tool_use_id`, and its input adds `description` and `sandbox_permissions` to the input of the `PreToolUse` before it.
