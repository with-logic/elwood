/**
 * Codex's picker commands bypass the readiness queue, so before readiness they wait on the write
 * hold. The backstop's release ends it, command and Enter alike, but never on a screen on the
 * startup denylist, and Codex's API key page never takes a paste or its Enter (PRD §5.3, §5.4,
 * C-API-76).
 */
import { expect, test, vi } from "vitest";
import type { CodexSessionApi } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, signIn, start, unknown } from "./backstop-harness.ts";

/** Codex 0.174.0's API key page, where Enter saves the pasted text as the key. */
const apiKeyPage = capturedFrame("codex-0.174.0/startup/api-key-page-100").trimEnd();

const timeoutMs = 120_000;

test.each([
  ["listModels", (session: CodexSessionApi) => session.listModels({ timeoutMs })],
  ["setModel", (session: CodexSessionApi) => session.setModel("gpt-5.4", { timeoutMs })],
] as const)("C-API-76 Codex's %s goes at the backstop's release with its Enter, never onto a listed screen", async (_, run) => {
  const { session, paint, writes } = await start();
  void run(session).catch(() => {});
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual([]);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual(["/model", "\r"]);
});

test("C-API-76 Codex's API key page never takes the held paste or its pending Enter", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("not a key");
  await paint(tty(apiKeyPage));
  await vi.advanceTimersByTimeAsync(45_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
  await paint(tty(unknown));
  expect(writes()).toEqual([paste("not a key")]);
  await paint(tty(apiKeyPage));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([paste("not a key")]);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("not a key"), "\r"]);
});
