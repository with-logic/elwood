/** Recovery, cancellation and guidance for blank-line Codex drafts (PRD §5.3, C-API-31/56/76). */
import { expect, test, vi } from "vitest";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { paste } from "./backstop-harness.ts";
import { frame, idle, quoted, shown, stage, startIdle } from "./blank-lines-fixture.ts";
import { composer, startWorkingSession } from "./working-composer-fixture.ts";

test("C-API-31 recovery requires a new paint after Enter and keeps the original payload", async () => {
  const h = await stage(quoted);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(1_300);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.sent;
  await h.draw(frame(shown.with(0, "› different")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(quoted), "\r", "\r"]);
});

test("C-API-56 a cancelled blank-line draft still permits its own clear keys", async () => {
  const h = await startIdle();
  const controller = new AbortController();
  const cancelled = expect(
    h.session.sendMessage(quoted, { signal: controller.signal }),
  ).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "paste" },
  });
  await vi.advanceTimersByTimeAsync(1);
  await h.draw(frame(shown));
  controller.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste(quoted), composerClearKeys]);
  await h.draw(frame([idle]));
  await vi.advanceTimersByTimeAsync(100);
  await cancelled;
  const next = h.session.sendPrompt("next");
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(quoted), composerClearKeys, paste("next"), "\r"]);
  await next;
});

test("C-API-76 a working draft with blank lines keeps the draft clearance deadline", async () => {
  const h = await startWorkingSession();
  await h.draw(composer());
  const first = h.session.sendGuidance(quoted);
  void first.catch(() => {});
  const second = h.session.sendGuidance("next", { inputTargetTimeout: "never" });
  const outcome = second.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(1);
  await h.draw(composer({ draft: quoted.replace(". \n", ".\n") }));
  await vi.advanceTimersByTimeAsync(250);
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
  await first;
  vi.advanceTimersByTime(600_001);
  await vi.advanceTimersByTimeAsync(100);
  expect(h.warnings).toContainEqual(expect.objectContaining({ code: "composer_draft_pending" }));
  expect(await outcome).toMatchObject({ code: "wait_timeout", details: { dispatchStage: "none" } });
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
});

test("C-API-76 recovery cannot restart the next prompt's warning timer", async () => {
  const h = await stage(quoted);
  await h.draw(frame(shown));
  await vi.advanceTimersByTimeAsync(300);
  await h.sent;
  const next = h.session.sendPrompt("next").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(4_500);
  vi.advanceTimersByTime(115_501);
  expect(h.warnings).toContainEqual(
    expect.objectContaining({ code: "screen_unrecognized", check: "input_target" }),
  );
  vi.advanceTimersByTime(480_000);
  await vi.advanceTimersByTimeAsync(100);
  expect(await next).toMatchObject({ code: "wait_timeout" });
  expect(h.writes()).toEqual([paste(quoted), "\r"]);
});
