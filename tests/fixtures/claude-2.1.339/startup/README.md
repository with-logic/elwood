# Claude 2.1.339 startup screens

Captured from the real `claude` 2.1.339 binary in a PTY (node-pty and `@xterm/headless`), with a
throwaway config dir, HOME and project for each run, launched without arguments, on 2026-12-08.
Trailing spaces are trimmed. No key was sent except one Enter on the text-style picker, to reach
the screen after it, and, for `terminal-setup-*`, one Enter on the security notes. They are the evidence for Claude's startup denylist (PRD §5.4, C-ATTN-14).

- `mcp-servers-*`: a trusted project whose `.mcp.json` lists two unapproved stdio servers. Both
  are checked by default; the footer reads `Space to select · Esc to reject all`.
- `api-key-*`: `ANTHROPIC_API_KEY` set to a fake key Claude had not seen. The default is
  `No (recommended)`; the key is masked to its last 20 characters.
- `login-method-100`: after the picker on a config with no login. Enter would start a sign-in.
- `security-notes-100`: after the picker with a login. Enter only continues onboarding, so this
  screen is not on the list.
- `text-style-40`: the picker at 40 columns, where its title wraps.
- `terminal-setup-*`: after the picker and the security notes, at 100 and 40 columns, with
  `ALACRITTY_WINDOW_ID`, `ALACRITTY_SOCKET` and `ALACRITTY_LOG` set and a fake
  `ANTHROPIC_API_KEY` pre-approved in the throwaway config. The default is
  `1. Yes, use recommended settings`, whose Enter edits the terminal's own configuration; no key
  was sent on it.
