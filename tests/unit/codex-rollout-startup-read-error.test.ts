/** A transient private startup read failure leaves the verified forward reader live (§7A.4). */
import { appendFileSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/watcher.ts";
import { tempDirForUnit } from "./helpers.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readSync: vi.fn(fs.readSync) };
});

test.each([
  { code: "EIO", continues: true },
  { code: "ESTALE", continues: false },
])("C-CODEX-30 classifies a $code startup read failure", ({ code, continues }) => {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, '{"type":"session_meta","payload":{"id":"native"}}\n', { mode: 0o600 });
  const deliver = vi.fn();
  const onReadError = vi.fn();
  const split = vi.fn();
  const watcher = new CodexTranscriptWatcher("local", deliver, { onReadError });
  onTestFinished(() => watcher.finish());

  vi.mocked(readSync).mockImplementationOnce(() => {
    throw Object.assign(new Error("private read error"), { code });
  });
  expect(watcher.observe(path, "native", true, split)).toEqual({ state: "hold" });
  const item = { type: "event_msg", payload: { type: "task_started", turn_id: "new" } };
  appendFileSync(path, `${JSON.stringify(item)}\n`);
  watcher.scan();

  expect(onReadError.mock.calls).toEqual([
    [{ elwoodSessionId: "local", path, lastErrorCode: code }],
  ]);
  expect(split).not.toHaveBeenCalled();
  if (continues)
    expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ item }), false, true);
  else expect(deliver).not.toHaveBeenCalled();
});
