# Codex 0.174.0 sign-in pages

Captured on 2026-12-08 on macOS from the standalone Codex 0.174.0 release, run by its release
path directly (no login shell) with a minimal environment, a throwaway `HOME` and an empty private
`CODEX_HOME`, and rendered through `@xterm/headless`. Trailing spaces are trimmed. The only keys
sent were `3` and Enter on the sign-in screen, and Enter on the page after it. They are the
evidence for the sign-in flow's entry on Codex's startup refusal list (PRD §5.4, C-ATTN-14).

- `sign-in-other-*`: `3. Sign in another way`. Enter opens its selected choice; 0.174.0 offers an
  OpenAI API key, Amazon Bedrock, Google Cloud Vertex AI and a custom provider (0.173.0 the
  first two).
- `api-key-page-*`: the OpenAI API key page with no `OPENAI_API_KEY`. Pasted text goes into its
  key field, and Enter saves it as the key.
- `api-key-page-detected-70`: the same page with a fake `OPENAI_API_KEY`, which Codex prefills
  and shows unmasked. The fake key is replaced by `sk-[REDACTED]`, padded to its width.

Every page of the flow, the first included, opens with `Welcome to Codex, OpenAI's command-line
coding agent`; no other captured Codex screen does.
