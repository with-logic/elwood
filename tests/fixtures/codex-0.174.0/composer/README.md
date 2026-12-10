# Codex 0.174.0 composer between rule rows

Captured on 2026-12-07 on macOS from the standalone Codex 0.174.0 release, run by
its release path with a private `CODEX_HOME`, `model = "gpt-6.2-sol"` and
`model_reasoning_effort = "low"`, and rendered through `@xterm/headless`. The
`working`, `streaming`, `after-turn`, `interrupted` and `typed` captures were
launched with Elwood's Codex flags (`--dangerously-bypass-hook-trust`,
`features.hooks=true`, `hookTrust="trust-all"`), which is why they show a warnings
badge. The macOS temporary-folder id and the random capture suffix were replaced
with text of the same length, so every row length and wrap point is as Codex drew
it. Trailing spaces and blank rows at the top and bottom were removed. Each file's
name ends in the terminal's width in columns.

Codex 0.174.0 draws a row of `─` across the terminal directly above the composer
and directly beneath it. Codex 0.173.0 draws neither and leaves the row beneath
the composer blank (C-CODEX-29).

- `boot-70`: the first frame with a composer, before the status row paints. Only
  the `? for shortcuts` hint is beneath the rule.
- `idle-70`, `idle-50`: the configured composer before any turn. The status row
  wraps the directory onto a continuation row.
- `typed-70`: an unsent draft. Codex hides the hint row and keeps the badge.
- `working-70`: a turn before its reply. The working row
  `• Working (0s • esc to interrupt)` is above the rule; the hint row is unchanged.
- `streaming-70`, `streaming-40`: a reply streaming. There is no working row; the
  hint row reads `← for agents · esc to interrupt`. At 40 columns the warnings
  badge is shortened to `⚠ 3`.
- `after-turn-70`, `after-turn-40`: idle after a turn. The status row carries the
  thread title and wraps onto two continuation rows at 70 columns.
- `interrupted-70`: idle after Esc, under `■ Conversation interrupted`.
- `interrupted-question-70`: idle after Esc on a Plan-mode question Codex asked before it
  wrote anything, so only the banner sits beneath the wrapped prompt. Captured at
  reasoning effort `medium`.
