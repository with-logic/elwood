# Claude Code 2.1.341 composers while a turn runs

Captured on macOS on 2026-12-18 from two Elwood sessions in auto mode and a
189x48 terminal, against a loopback provider that held the turn's reply open.
No model was called. `queued-messages.json` comes from the second session.
The project path is normalized to `/tmp/ELWOOD_CAPTURE/project` and trailing
spaces are removed.

The hardware cursor stayed hidden (`CSI ? 25 l`) in all four frames. In each,
the only reverse-video cell on the screen was at the cursor: Claude's drawn
input cursor. The captures store text only, so they lose its reverse video; tests
repaint it with `drawnCursorOutput` in `tests/fixtures/claude-drawn-cursor.ts`.

- `working-empty.json`: the empty composer, cursor at column 2, over the footer
  `⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← for agents`.
  Claude drops `← for agents` a few seconds later.
- `one-line.json`: after a raw bracketed paste of `Steer this turn.`, cursor at
  column 18. Under a draft, Claude hides `· esc to interrupt` and
  `← for agents`, so the footer is the plain mode footer.
- `wrapped.json`: after a raw bracketed paste of 200 `A`s and
  ` wraps across two rows of the composer`. Claude wraps it onto an indented
  second row, with the cursor after its last character at column 55.
- `queued-messages.json`: after a `sendGuidance` that Claude queued. The
  composer holds `❯` U+00A0 `Press up to edit queued messages` over
  `⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt`. The cursor is the
  placeholder's first letter, `P`, in reverse video, at column 2.
