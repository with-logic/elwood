# Codex 0.174.0 update offer and skip, standalone install

Captured on 2026-12-07 on macOS at 100×30 from a copy of the standalone Codex 0.174.0
release placed in a private `CODEX_HOME`'s `packages/standalone/releases/`, so the binary
offers its own install action, launched with Elwood's Codex flags and rendered through
`@xterm/headless`. Only Esc was sent: nothing chose `Update now`. The macOS
temporary-folder id and the random capture suffix were replaced with text of the same
length, so the wrapped status row breaks where Codex broke it. Trailing spaces were removed;
each file keeps all 30 rows.

- `offer-100x30.txt`: the offer, with the cursor hidden. It is unchanged from 0.172.0.
- `start-boot-composer.txt`: the boot composer Codex repaints after the skip, between its
  two `─` rules over `? for shortcuts`, with no status row (C-CODEX-27, C-CODEX-29).
- `start-skipped-composer.txt`: the configured composer that follows, under Codex's boxed
  update notice, with its status row wrapped onto a continuation row.
