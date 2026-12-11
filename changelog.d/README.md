# Changelog fragments

For each consumer-facing PR, add one Markdown file here. Use the ticket ID
(for example, `LOG-1234.md`) or a unique descriptive name such as
`codex-resume-input.md`. A descriptive name works when the ticket is assigned
after the PR opens. Skip internal refactors and test-only changes.

Write a single Markdown bullet describing what changes for the consumer. You
can wrap a long bullet onto indented continuation lines.

```markdown
- Codex accepts the next message after a user interrupts a question
  during a resumed session.
```

Release maintainers collect the fragments when
[preparing a release PR](../CONTRIBUTING.md#preparing-a-release-pr).
