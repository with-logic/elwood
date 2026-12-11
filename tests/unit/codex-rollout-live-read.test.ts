/** Verified forward reads stay bounded on idle polls and commit after descriptor cleanup (C-CODEX-30). */
import { appendFileSync, closeSync, openSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CodexLiveCursor } from "../../src/codex/transcript/live-cursor.ts";
import { tempDirForUnit } from "./helpers.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync), closeSync: vi.fn(fs.closeSync) };
});
afterEach(() => vi.clearAllMocks());

function attach() {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  const header = JSON.stringify({ type: "session_meta", payload: { id: "native" } });
  writeFileSync(path, `${header}\n`);
  const stat = statSync(path, { bigint: true });
  const cursor = new CodexLiveCursor(path, Number(stat.size), stat, {
    nativeSessionId: "native",
    headerPending: false,
  });
  return { path, cursor };
}

test("C-CODEX-30 unchanged EOF needs no descriptor opens", () => {
  const { cursor, path } = attach();
  cursor.readLiveChunk();
  cursor.readLiveChunk();
  expect(openSync).not.toHaveBeenCalled();
  appendFileSync(path, "new record\n");
  expect(cursor.readLiveChunk().text).toBe("new record\n");
  expect(openSync).toHaveBeenCalledTimes(1);
  cursor.readLiveChunk();
  expect(openSync).toHaveBeenCalledTimes(1);
});

test("C-CODEX-30 retries the same bytes when closing their descriptor fails", async () => {
  const { cursor, path } = attach();
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  appendFileSync(path, "new record\n");
  vi.mocked(closeSync).mockImplementationOnce((fd) => {
    fs.closeSync(fd);
    throw Object.assign(new Error("close failed"), { code: "EIO" });
  });
  expect(() => cursor.readLiveChunk()).toThrow(expect.objectContaining({ code: "EIO" }));
  expect(cursor.readLiveChunk().text).toBe("new record\n");
  expect(cursor.readLiveChunk().text).toBe("");
});

test("C-CODEX-30 a no-follow open failure retires status authority and reports once", () => {
  const { cursor, path } = attach();
  expect(cursor.verified).toBe(true);
  const report = vi.fn();
  cursor.onReadError = report;
  appendFileSync(path, "public record\n");
  vi.mocked(openSync).mockImplementationOnce(() => {
    throw Object.assign(new Error("no-follow open"), { code: "ELOOP" });
  });
  expect(cursor.readLiveChunk().text).toBe("public record\n");
  cursor.readLiveChunk();
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "ELOOP" }));
  expect(cursor.verified).toBe(false);
});

test("C-CODEX-30 a truncated rollout must match its native session again", () => {
  const { cursor, path } = attach();
  const drop = vi.fn();
  cursor.onHeaderDrop = drop;
  writeFileSync(path, "");
  cursor.readLiveChunk();
  expect(cursor.verified).toBe(false);
  const header = JSON.stringify({ type: "session_meta", payload: { id: "other" } });
  writeFileSync(path, header.slice(0, 20));
  cursor.readLiveChunk();
  expect(cursor.verified).toBe(false);
  expect(drop).not.toHaveBeenCalled();
  appendFileSync(path, `${header.slice(20)}\n`);
  cursor.readLiveChunk();
  expect(drop).toHaveBeenCalledExactlyOnceWith("session_mismatch");
  expect(cursor.rejectedForBoundaries).toBe(true);
});
