/**
 * Native input-loop readiness decides over the screen's words (PRD §5.3, C-API-28, C-ATTN-15):
 * Codex 0.180's captured composer with its model, effort and tier renamed reaches `ready` on the
 * recorded bracketed-paste enable and warns once, on start and on resume, while a numbered choice
 * at the caret and the boot composer, its hint renamed or not, still hold. Every other readiness
 * path still needs the recognized composer, so the deadline and a requested effort's wait behave
 * as on any unrecognized screen.
 */
import { expect, test, vi } from "vitest";
import { resumeCodex } from "../../src/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { observeBackstopSession, startupScreenReports } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady, ptys, tempDir } from "./helpers.ts";

const modes = startupPasteModes("codex-0.175.0/signals/plain-turn");
const captured = capturedFrame("codex-0.180.0/display-name-composer").trimEnd();
const cols = [...captured.split("\n")[0]!].length;
const initialSize = { cols, rows: 12 };
const renamed = captured.replace("GPT-6.3 Astra high", "Foo-9 Bar turbo hyperfast");
const startupComposer = expect.objectContaining({
  code: "screen_unrecognized",
  check: "startup_composer",
  source: "terminal",
});

test("C-API-28 C-ATTN-15 Codex 0.180 with a renamed model, effort and tier is ready on the native input loop", async () => {
  const h = await start({ initialSize });
  await h.paint(modes + codexTty(renamed));
  await vi.advanceTimersByTimeAsync(400);
  expect(h.session.status).not.toBe("ready");
  await vi.advanceTimersByTimeAsync(200);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual([startupComposer]);
  expect(JSON.stringify(h.warnings)).not.toContain("Foo-9");
  expect(startupScreenReports(h.activities)).toEqual([]);
});

test("C-API-28 C-ATTN-11 without the native signal the renamed composer is judged at the deadline", async () => {
  const h = await start({ initialSize });
  await h.paint(codexTty(renamed));
  await vi.advanceTimersByTimeAsync(9_999);
  expect(h.session.status).not.toBe("ready");
  expect(h.warnings).toEqual([]);
  await vi.advanceTimersByTimeAsync(2);
  expect(h.session.status).toBe("blocked");
  expect(startupScreenReports(h.activities)).toEqual(["initial_ready_deadline"]);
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

/** A resumed session, observed like the backstop harness, on its own fake PTY. */
async function resumed() {
  const cwd = tempDir();
  const first = await start({ cwd, initialSize });
  vi.useRealTimers();
  await becomeReady(first.session.elwoodSessionId, cwd);
  await first.session.stop();
  const session = await resumeCodex({
    cwd,
    elwoodSessionId: first.session.elwoodSessionId,
    initialSize,
  });
  try {
    return { session, ...(await observeBackstopSession(session, () => ptys[1]!)) };
  } catch (error) {
    await session.teardown();
    throw error;
  }
}

test("C-API-28 a resumed Codex session is ready on the native input loop with a renamed composer", async () => {
  const h = await resumed();
  await h.paint(modes + codexTty(renamed));
  await vi.advanceTimersByTimeAsync(600);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).toEqual([startupComposer]);
});

test("C-API-28 a resumed session showing work with a renamed footer is not ready on its composer", async () => {
  const h = await resumed();
  const working = capturedFrame("codex-0.175.0/composer/working-guidance")
    .trimEnd()
    .replace("GPT-6-Luna low", "Foo-9 Bar turbo");
  await h.paint(modes + codexTty(working));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.session.status).not.toBe("ready");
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

const boot = capturedFrame("codex-0.174.0/composer/boot-70").trimEnd();
test.each([
  ["its captured hint", boot],
  ["a renamed hint", boot.replace("? for shortcuts", "Help with keyboard shortcuts")],
])("C-API-28 Codex's boot composer with %s holds a native input loop", async (_name, frame) => {
  const h = await start({ initialSize: { cols: 70, rows: 30 } });
  await h.paint(modes + codexTty(frame));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.session.status).not.toBe("ready");
  expect(h.warnings).toEqual([]);
});

test("C-API-28 a requested effort holds a renamed footer, which the deadline then judges as unrecognized", async () => {
  const h = await start({ initialSize, reasoningEffort: "low" });
  await h.paint(modes + codexTty(renamed));
  await vi.advanceTimersByTimeAsync(9_000);
  expect(h.session.status).not.toBe("ready");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.session.status).toBe("blocked");
  expect(startupScreenReports(h.activities)).toEqual(["initial_ready_deadline"]);
});

test("C-API-28 C-ATTN-11 a native signal after the deadline's block leaves it to a recognized composer or the backstop", async () => {
  const h = await start({ initialSize });
  await h.paint(codexTty(renamed));
  await vi.advanceTimersByTimeAsync(11_000);
  expect(h.session.status).toBe("blocked");
  await h.draw(modes);
  await h.paint(codexTty(renamed));
  await vi.advanceTimersByTimeAsync(600);
  // Leaving `blocked` still needs a verified composer.
  expect(h.session.status).toBe("blocked");
  expect(h.warnings).toEqual([startupComposer]);
});
