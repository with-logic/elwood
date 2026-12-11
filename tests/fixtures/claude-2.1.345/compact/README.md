# Manual compaction hooks

Recorded on macOS on December 11, 2026 with Claude Code 2.1.345 running Haiku with Code Mode off and on. The legacy `compact-model.e2e.ts` test completed two 300-word exchanges about terminals and then called the public session’s `compact()`. These rows follow the native callback order.

The recording keeps the hook name, source, model, trigger, permission mode, and stop state when present. Session, turn, and prompt identities use stable aliases within each file. Path fields use placeholders. Prompt, response, and summary text use character counts.
