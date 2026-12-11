/** Claude's readiness backstop reports an unknown input target without delivering a message. */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { backstopMs, paste, start, unknown } from "./backstop-harness.ts";

test("C-API-76 a held Claude message is delivered only on the recognized composer", async () => {
  const h = await start({ initialSize: { cols: 200, rows: 40 } });
  const sent = h.session.sendMessage("held Claude message", { sendId: "held" });
  void sent.catch(() => {});
  await h.paint(unknown);
  await vi.advanceTimersByTimeAsync(backstopMs + 35_000);
  expect(h.writes()).toEqual([]);
  expect(h.warnings.map(({ code }) => code)).toEqual([
    "screen_unrecognized",
    "initial_ready_backstop",
  ]);
  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.writes()).toEqual([paste("held Claude message"), "\r"]);
  await vi.advanceTimersByTimeAsync(35_000);
  expect(h.warnings.map(({ code }) => code)).not.toContain("backstop_input_unconfirmed");
});
