/** A caller can paste the exact native placeholder without mistaking it for idle input (C-API-56). */
import { expect, test, vi } from "vitest";
import { paste } from "./backstop-harness.ts";
import { capturedComposer, startWorkingSession } from "./working-composer-fixture.ts";

test.each([
  "sendMessage",
  "sendGuidance",
] as const)("C-API-56 %s submits text that exactly matches the working composer placeholder", async (method) => {
  const h = await startWorkingSession();
  const placeholder = "Explain this codebase";
  const empty = capturedComposer().replace("Ask Codex to do anything", placeholder);
  await h.paint(empty);
  const first = h.session[method](placeholder);
  const second = h.session[method]("next");
  void first.catch(() => {});
  void second.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);

  await h.paint(empty);
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste(placeholder)]);
  await h.paint(
    `${capturedComposer({ draft: "Summarize recent commits" })}\x1b[${placeholder.length + 3}G`,
  );
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(placeholder)]);

  await h.paint(capturedComposer({ draft: placeholder }).replace("\x1b[?25h", "\x1b[?25l"));
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(placeholder)]);
  await h.paint(
    capturedComposer({ draft: placeholder, additionalFooterRow: "  Choose an action" }),
  );
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste(placeholder)]);

  await h.paint(capturedComposer({ draft: placeholder }));
  await vi.advanceTimersByTimeAsync(150);
  expect(h.writes()).toEqual([paste(placeholder), "\r"]);
  await first;
  await h.paint(capturedComposer());
  await vi.advanceTimersByTimeAsync(50);
  await h.paint(capturedComposer({ draft: "next" }));
  await vi.advanceTimersByTimeAsync(150);
  await second;
  expect(h.writes()).toEqual([paste(placeholder), "\r", paste("next"), "\r"]);
});
