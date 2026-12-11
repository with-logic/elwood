# Claude Code 2.1.341 model picker

Captured on macOS on 2026-12-10 with a private Claude home and bypass
permissions. The session opened `/model`; no model turns ran. Each file keeps
every visible row from the terminal snapshot, with the private working
directory replaced by `/tmp/example`.

Claude 2.1.341 adds `↑/↓ to navigate` to the start of the picker's key hints,
writes the hints in lower case (`enter to expand`), and names the current model
in its fast-mode notice (`Use /fast to turn on fast mode (Fable 5.2).`).

Raw keys (`/model`, Enter, Down arrows, Escape) opened and moved these:

- `tall-opening`: the picker as it opens at 100×24, Fable 5.2 current.
- `short-opening`: the same at 100×12, with the key hints cut below the
  fast-mode notice.
- `tall-expanded-selected`: `More models` just expanded and still selected,
  with `↑/↓ to navigate · enter to collapse · esc to cancel`.
- `tall-opus-5`: the picker as it opens in a session started on
  `claude-opus-5`. Opus 5 moves into the first group as row 6, and the notice
  reads `(Opus 5).`, with no minor version.

`session.listModels()` walked the picker for these two:

- `tall-disclosure`: `More models` selected, collapsed, with
  `↑/↓ to navigate · enter to expand · esc to cancel`.
- `tall-expanded-scrolled`: after expanding it, the eleventh model selected
  and three more below.

In a separate 2.1.341 session that had completed a turn on Sonnet, the native
picker changed to medium effort with Right and `s`. `after-session-effort.txt`
keeps the final four composer rows of that 189×48 capture, clipped to 100
columns for use with the later 100×40 model-and-effort captures.
