/** Offline PRD §12 canary cases, ordered to exercise sharding and a full worker queue. */
export const canaryCases = [
  { id: "claude/one/on", agent: "claude" },
  { id: "claude/startup-trust/off", agent: "claude" },
  { id: "codex/one", agent: "codex" },
  { id: "codex/two", agent: "codex" },
  { id: "codex/three", agent: "codex" },
  { id: "codex/four", agent: "codex" },
  { id: "codex/queued", agent: "codex" },
];
