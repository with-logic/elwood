/** Cache decoding per cursor while rechecking current descriptor bytes (§7A.4, C-CODEX-23). */
import { closeSync, fstatSync, openSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { CodexRolloutHeader } from "../../src/codex/transcript/rollout-header.ts";
import { tempDirForUnit } from "./helpers.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readSync: vi.fn(fs.readSync) };
});

function file(id: string) {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  const header = (value: string) =>
    JSON.stringify({ type: "session_meta", payload: { id: value } });
  const write = (value: string) =>
    writeFileSync(path, `${header(value)}\n${" ".repeat(512 * 1024)}`);
  write(id);
  const fd = openSync(path, "r");
  onTestFinished(() => closeSync(fd));
  const size = () => fstatSync(fd).size;
  return { fd, size, write, header };
}

test("unchanged headers reuse a small buffer and reread only the committed header", () => {
  const { fd, size, header, write } = file("native");
  const parse = vi.spyOn(JSON, "parse");
  const reads = vi.mocked(readSync);
  onTestFinished(() => parse.mockRestore());
  reads.mockClear();
  const reader = new CodexRolloutHeader();
  expect(reader.matches(fd, size(), "native")).toBe(true);
  expect(reader.matches(fd, size(), "other")).toBe(false);
  expect(parse).toHaveBeenCalledTimes(1);
  expect(reads.mock.calls).toHaveLength(2);
  const [first, second] = reads.mock.calls;
  expect(first![1]).toBe(second![1]);
  expect((first![1] as Buffer).length).toBeLessThanOrEqual(16 * 1024);
  expect(reads).toHaveBeenNthCalledWith(
    2,
    fd,
    first![1],
    0,
    Buffer.byteLength(header("native")) + 1,
    0,
  );

  write("second");
  expect(reader.matches(fd, size(), "native")).toBe(false);
  expect(reader.matches(fd, size(), "second")).toBe(true);
  expect(parse).toHaveBeenCalledTimes(2);
  // A different cursor obtains its own storage and parsed ID.
  expect(new CodexRolloutHeader().matches(fd, size(), "second")).toBe(true);
  expect(parse).toHaveBeenCalledTimes(3);
  expect(reads.mock.lastCall![1]).not.toBe(first![1]);
});

test("a longer rewritten header grows the buffer and caches its new end", () => {
  const { fd, size, write, header } = file("short");
  const reader = new CodexRolloutHeader();
  expect(reader.matches(fd, size(), "short")).toBe(true);
  const longer = "z".repeat(20 * 1024);
  write(longer);
  expect(reader.matches(fd, size(), longer)).toBe(true);
  const reads = vi.mocked(readSync);
  const grown = reads.mock.lastCall![1] as Buffer;
  reads.mockClear();
  expect(reader.matches(fd, size(), longer)).toBe(true);
  expect(reads.mock.calls).toHaveLength(1);
  expect(reads.mock.lastCall![1]).toBe(grown);
  expect(reads).toHaveBeenLastCalledWith(fd, grown, 0, Buffer.byteLength(header(longer)) + 1, 0);
});
