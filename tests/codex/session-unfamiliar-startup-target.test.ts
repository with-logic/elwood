/** Hold and expire input on a reworded Codex first-launch chooser (C-API-76). */
import { expect, test, vi } from "vitest";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

const unfamiliarMenu = tty(
  capturedFrame("codex-0.175.0/startup/sign-in-40")
    .trimEnd()
    .replace("Welcome to Codex, OpenAI's", "Codex account setup")
    .replace("Sign in with ChatGPT", "Use your ChatGPT login"),
);

test("C-API-76 the backstop keeps queued input off a fully reworded Codex sign-in menu", async () => {
  const h = await start({ initialSize: { cols: 70, rows: 40 } });
  const queued = h.session.sendMessage("fixture only");
  void queued.catch(() => undefined);
  await h.paint(unfamiliarMenu);
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(h.writes()).toEqual([]);
  const configured = capturedFrame("codex-0.174.0/composer/idle-70").trimEnd();
  await h.paint(codexTty(configured));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("fixture only"), "\r"]);
  await queued;
});

test("C-API-76 an unfamiliar Codex startup target expires a queued message", async () => {
  const h = await start({ initialSize: { cols: 70, rows: 40 } });
  const sent = h.session.sendMessage("expired on Codex startup");
  const settled = vi.fn();
  void sent.then(settled, settled);
  const expired = expect(sent).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "none" },
  });
  await h.paint(unfamiliarMenu);
  await vi.advanceTimersByTimeAsync(119_999);
  const codes = () => h.warnings.map(({ code }) => code);
  expect(codes()).toEqual(["screen_unrecognized", "initial_ready_backstop"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(codes()).toEqual(["screen_unrecognized", "initial_ready_backstop", "screen_unrecognized"]);
  vi.advanceTimersByTime(479_999);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expired;
  expect(h.writes()).toEqual([]);
});

test("C-API-76 startup opt-in warns once and holds the original send past ten minutes", async () => {
  const h = await start({ initialSize: { cols: 70, rows: 40 }, inputTargetTimeout: "never" });
  const message = "the original queued message";
  const sent = h.session.sendMessage(message);
  const settled = vi.fn();
  void sent.then(settled, settled);
  await h.paint(unfamiliarMenu);
  vi.advanceTimersByTime(660_000);
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).not.toHaveBeenCalled();
  expect(h.writes()).toEqual([]);
  // One warning from the backstop and one from the continuous two-minute hold.
  expect(h.warnings.filter(({ code }) => code === "screen_unrecognized")).toHaveLength(2);
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd()));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.writes()).toEqual([paste(message), "\r"]);
});
