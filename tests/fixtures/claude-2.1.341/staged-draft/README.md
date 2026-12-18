# Claude Code 2.1.341 drafts at the drawn caret

Captured on macOS on 2026-12-18 from one Elwood session in manual permission
mode, against a loopback provider, in a 189x48 terminal. The project path is
normalized to `/tmp/ELWOOD_CAPTURE/project` and trailing spaces are removed.

The hardware cursor stayed hidden (`CSI ? 25 l`) in all three frames. In each,
the only reverse-video cell on the screen was a space at the cursor: Claude's
drawn caret. Trimming trailing spaces removed that cell, so tests repaint it
with `drawnCaretOutput` in `tests/fixtures/claude-drawn-caret.ts`.

- `empty.json`: the idle composer after startup, caret at column 2.
- `one-line.json`: after a raw bracketed paste of `first message`, caret at
  column 15, right after the text.
- `three-lines.json`: after one completed turn, a raw bracketed paste of three
  lines. Claude shows the text, not a paste pill, with the caret after
  `line three` at column 12.
