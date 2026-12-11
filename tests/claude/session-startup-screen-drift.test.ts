/** Claude startup under changed composer and denylist text (PRD §5.3, §5.4, C-ATTN-14). */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

const capture = (name: string) => capturedFrame(`claude-2.1.339/startup/${name}`).trimEnd();
const message = "reply after startup";

test.each([
  "off",
  "on",
] as const)("C-API-76 C-ATTN-15 a changed Claude composer marker reports the failed screen check with Code Mode %s", async (mode) => {
  const h = await start({ initialSize: { cols: 200, rows: 30 } });
  const queued = h.session.sendMessage(message);
  void queued.catch(() => undefined);
  const modes = startupPasteModes(`claude-2.1.341/signals/plain-turn.code-mode-${mode}`);
  const composer = claudeTty(claudeComposer).replace("❯", "➤");
  await h.draw(modes + composer);
  const frame = h.session.terminal.snapshot();
  expect(frame.lines[frame.cursorY]).toMatch(/^➤/);

  await vi.advanceTimersByTimeAsync(backstopMs - 100);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  expect(h.warnings).toContainEqual(
    expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
  );

  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([]);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await queued;
});

test("C-ATTN-14 moving Claude's text-style heading across a line holds input and reports the backstop", async () => {
  const h = await start({ initialSize: { cols: 200, rows: 30 } });
  const queued = h.session.sendMessage(message);
  void queued.catch(() => undefined);
  const style = capture("text-style-40").replace(
    "Choose the text style",
    "Choose the\n text style",
  );
  await h.paint(style);

  await vi.advanceTimersByTimeAsync(backstopMs + 100);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");

  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await queued;
});
