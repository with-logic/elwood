# Claude Code 2.1.341 drafts at the drawn input cursor

Captured on macOS on 2026-12-18 from one Elwood session in manual permission
mode, against a loopback provider, in a 189x48 terminal. The project path is
normalized to `/tmp/ELWOOD_CAPTURE/project` and trailing spaces are removed.

The hardware cursor stayed hidden (`CSI ? 25 l`) in all three frames. In each,
the only reverse-video cell on the screen was a space at the cursor: Claude's
drawn input cursor. Trimming trailing spaces removed that cell, so tests repaint
it with `drawnCursorOutput` in `tests/fixtures/claude-drawn-cursor.ts`.

- `empty.json`: the idle composer after startup, cursor at column 2.
- `one-line.json`: after a raw bracketed paste of `first message`, cursor at
  column 15, right after the text.
- `three-lines.json`: after one completed turn, a raw bracketed paste of three
  lines. Claude shows the text, not a paste pill, with the cursor after
  `line three` at column 12.
