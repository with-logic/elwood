/** Use the raw Claude 2.1.310 startup paint to exercise the banner fallback (PRD §5.3, §5.4). */
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";

function bootPaint(): string {
  const url = new URL(
    "../fixtures/claude-2.1.310/trust-slow-boot/folder-trust-to-composer.json",
    import.meta.url,
  );
  const capture: unknown = JSON.parse(readFileSync(url, "utf8"));
  if (!Array.isArray(capture)) throw new Error("Expected timed Claude boot chunks");
  for (const row of capture) {
    if (isRecord(row) && typeof row["data"] === "string" && row["data"].includes("v2.1.310"))
      return row["data"];
  }
  throw new Error("Expected the captured Claude boot banner");
}

test("C-ATTN-11 C-ATTN-15 a changed Claude boot name reports the screen and releases on the configured composer", async () => {
  const h = await start({ initialSize: { cols: 200, rows: 30 } });
  const message = "after boot";
  const queued = h.session.sendMessage(message);
  void queued.catch(() => undefined);
  // The captured word begins at column 19 via a cursor positioning escape.
  const banner = bootPaint();
  const changed = banner.replace("Claude\u001b[19GCode", "Claude\u001b[19GDesk");
  expect(changed).not.toBe(banner);
  await h.draw(changed);
  await vi.advanceTimersByTimeAsync(10_500);
  expect(h.session.status).toBe("blocked");
  expect(h.warnings).toContainEqual(
    expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
  );
  expect(h.writes()).toEqual([]);

  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await queued;
});
