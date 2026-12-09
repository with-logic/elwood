/** Chunked backstop confirmation keeps Claude's exact composer comparison (C-API-77). */
import { createHash, Hash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { claudeAcceptanceSignal } from "../../src/claude/accepted-turn.ts";
import {
  claudeDigestChunkCodeUnits,
  digestClaudePastedPayload,
  normalizeClaudePastedPayload,
} from "../../src/claude/input-text.ts";
import { claudePasteEnvelope } from "../fixtures/claude-paste.ts";

const digestOf = (text: string) =>
  createHash("sha256").update(normalizeClaudePastedPayload(text), "utf16le").digest("hex");

test.each([
  ["CRLF", "\r\n"],
  ["less-than escape", "<\\"],
  ["fullwidth less-than escape", "＜\\"],
  ["surrogate pair", "😀"],
  ["lone surrogates", "\ud800\t\udfff"],
])("C-API-77 Claude hashes %s at a chunk boundary like its composer", (_name, pair) => {
  const text = `${"x".repeat(claudeDigestChunkCodeUnits - 1)}${pair}\tinside\r\n\uFEFF\t`;
  expect(digestClaudePastedPayload(text)).toBe(digestOf(text));
});

test("C-API-77 Claude digests a tab-heavy paste and its native envelope in bounded chunks", () => {
  const text = `\t${"\t".repeat(claudeDigestChunkCodeUnits * 3)}z `;
  const expected = digestOf(text);
  const hook = {
    hook_event_name: "UserPromptSubmit" as const,
    prompt: claudePasteEnvelope(text, "c26a"),
    session_id: "claude-1",
  };
  const update = vi.spyOn(Hash.prototype, "update");
  try {
    expect(claudeAcceptanceSignal.pastedDigest(text)).toBe(expected);
    expect(claudeAcceptanceSignal.submittedDigest(hook)).toBe(expected);
    const largest = Math.max(...update.mock.calls.map(([chunk]) => chunk.length));
    expect(largest).toBeLessThanOrEqual(4 * (claudeDigestChunkCodeUnits + 1));
  } finally {
    update.mockRestore();
  }
});

test("C-API-77 Claude hashes all trailing whitespace as empty", () => {
  expect(digestClaudePastedPayload("\r\n\uFEFF\t")).toBe(digestOf(""));
});
