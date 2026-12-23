/**
 * Native input-loop readiness decides over the screen's words (PRD §5.3, C-API-28, C-ATTN-15):
 * Codex 0.180's captured composer with its model, effort and tier renamed reaches `ready` on the
 * recorded bracketed-paste enable and warns once, while a numbered choice under the caret, the
 * boot composer and a requested effort's bounded wait still hold.
 */
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { deadlineClock } from "../../src/core/timers.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { startupScreenReports } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { start } from "./backstop-harness.ts";

const modes = startupPasteModes("codex-0.175.0/signals/plain-turn");
const captured = readFileSync(
  new URL("../fixtures/codex-0.180.0/display-name-composer.txt", import.meta.url),
  "utf8",
).trimEnd();
const cols = [...captured.split("\n")[0]!].length;
const initialSize = { cols, rows: 12 };
const renamed = captured.replace("GPT-6.3 Astra high", "Foo-9 Bar turbo hyperfast");
const checks = (warnings: readonly { code: string }[]) =>
  warnings.map((warning) => ("check" in warning ? `${warning.check}` : warning.code));

test("C-API-28 C-ATTN-15 Codex 0.180 with a renamed model, effort and tier is ready on the native input loop", async () => {
  const h = await start({ initialSize });
  await h.paint(modes + codexTty(renamed));
  await vi.advanceTimersByTimeAsync(400);
  expect(h.session.status).not.toBe("ready");
  await vi.advanceTimersByTimeAsync(200);
  expect(h.session.status).toBe("ready");
  expect(checks(h.warnings)).toEqual(["startup_composer"]);
  expect(startupScreenReports(h.activities)).toEqual([]);
});

test("C-API-28 the same renamed composer without the native signal waits for the deadline's judgment", async () => {
  const h = await start({ initialSize });
  await h.paint(codexTty(renamed));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(h.session.status).not.toBe("ready");
  expect(h.warnings).toEqual([]);
});

test("C-API-28 a native signal before the deadline readies a renamed composer without any block", async () => {
  const h = await start({ initialSize });
  await h.paint(codexTty(renamed));
  await vi.advanceTimersByTimeAsync(8_000);
  await h.draw(modes);
  await vi.advanceTimersByTimeAsync(600);
  expect(h.session.status).toBe("ready");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(h.statuses).not.toContain("blocked");
  expect(startupScreenReports(h.activities)).toEqual([]);
});

test.each([
  ["a numbered choice on the caret", "› 1. Allow\n  2. Deny\n\n  enter confirm · esc back"],
  [
    "a numbered list beneath a plain caret",
    "› Ask Codex to do anything\n  1. Allow once\n  2. Deny",
  ],
  [
    "a numbered list above an unnumbered caret",
    "  9. GPT-5.6-Terra  Legacy\n›     GPT-5.6-Luna  Legacy\n\n  enter select · esc back",
  ],
])("C-API-28 %s holds a native input loop, whatever its wording", async (_name, choice) => {
  const h = await start({ initialSize: { cols: 70, rows: 12 } });
  await h.paint(modes + codexTty(`Choose something new\n\n${choice}`));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.session.status).not.toBe("ready");
  expect(h.warnings).toEqual([]);
});

test("C-API-28 Codex's boot composer, with only its hint under the caret, holds a native input loop", async () => {
  const h = await start({ initialSize: { cols: 70, rows: 30 } });
  await h.paint(modes + codexTty(capturedFrame("codex-0.174.0/composer/boot-70").trimEnd()));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.session.status).not.toBe("ready");
});

test("C-API-28 a requested effort's bounded wait holds a renamed footer until it lapses, then warns", async () => {
  vi.spyOn(deadlineClock, "now").mockImplementation(() => Date.now());
  const h = await start({ initialSize, reasoningEffort: "low" });
  await h.paint(modes + codexTty(renamed));
  await vi.advanceTimersByTimeAsync(45_000);
  expect(h.session.status).not.toBe("ready");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(h.session.status).toBe("ready");
  expect(checks(h.warnings)).toContain("startup_composer");
});
