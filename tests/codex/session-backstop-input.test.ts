/** Codex's readiness backstop reports an unknown input target without delivering a prompt. */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { backstopMs, paste, start, unknown } from "./backstop-harness.ts";

test("C-API-76 a direct Codex prompt waits for the recognized composer past the backstop", async () => {
  const h = await start();
  const sent = h.session.sendPrompt("held Codex prompt", { sendId: "held" });
  void sent.catch(() => {});
  await h.paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(backstopMs + 35_000);
  expect(h.writes()).toEqual([]);
  expect(h.warnings.map(({ code }) => code)).toEqual([
    "screen_unrecognized",
    "initial_ready_backstop",
  ]);
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.writes()).toEqual([paste("held Codex prompt"), "\r"]);
  await vi.advanceTimersByTimeAsync(35_000);
  expect(h.warnings.map(({ code }) => code)).not.toContain("backstop_input_unconfirmed");
});
