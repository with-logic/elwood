/** A deeply nested JSON rollout still reaches the public and isolated private listeners (§7A.4). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { onSessionActivity } from "../../src/core/activity/session-observation.ts";
import { startCodex } from "../../src/index.ts";
import { becomeReady, installFakes, resetFakes, rolloutHeader, tempDir } from "./helpers.ts";

afterEach(resetFakes);

function leaf(value: unknown): { message: unknown } {
  let item = value;
  while (Array.isArray(item)) item = item[0];
  if (!item || typeof item !== "object" || !("message" in item)) throw new Error("Missing leaf");
  return item;
}

test("C-CODEX-23 public mutation of a deeply nested record leaves its private value intact", async () => {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader());
  const session = (await startCodex({ cwd })) as CodexSessionImpl;
  const seen: unknown[] = [];
  session.on("codex:transcript", ({ item }) => {
    const value = leaf(item);
    value.message = "public edit";
    seen.push(value.message);
  });
  const off = onSessionActivity(session, (event) => {
    if (event.source === "transcript") seen.push(leaf(event.raw).message);
  });
  try {
    await becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
    const depth = 8_000;
    appendFileSync(path, `${"[".repeat(depth)}{"message":"original"}${"]".repeat(depth)}\n`);
    session.scanTranscript();
    expect(seen).toEqual(["public edit", "original"]);
  } finally {
    off();
    await session.teardown();
  }
});
