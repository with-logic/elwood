/** Codex readiness under changed composer, boot, effort and sign-in text: the native input loop
 * decides on a changed composer, while boot, effort and sign-in screens still hold (PRD §5.3, §5.4). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { startupScreenReports } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";
import { effortLow, initialSize } from "./effort-footer.ts";

const capture = (name: string) => capturedFrame(name).trimEnd();
const modes = startupPasteModes("codex-0.175.0/signals/plain-turn");
const idle = capture("codex-0.174.0/composer/idle-70");
const message = "reply after startup";

test("C-API-28 C-ATTN-15 a changed Codex hint is ready on the native input loop and warns once", async () => {
  const h = await start({ initialSize: { cols: 70, rows: 30 } });
  const queued = h.session.sendMessage(message);
  void queued.catch(() => undefined);
  await h.paint(modes + codexTty(idle.replace("? for shortcuts", "Help with keyboard shortcuts")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.session.status).toBe("ready");
  expect(h.warnings.map((warning) => ("check" in warning ? warning.check : warning.code))).toEqual([
    "startup_composer",
  ]);
  expect(startupScreenReports(h.activities)).toEqual([]);
  // Queued writes still check their own target, so the message waits for a recognized composer.
  expect(h.writes()).toEqual([]);
  await h.paint(codexTty(idle));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await queued;
});

test.each([
  {
    // Use the first painted header before the rest of the recorded boot frame.
    group: "boot banner",
    frame: capture("codex-0.164.0/boot/boot-composer")
      .split("\n", 3)
      .join("\n")
      .replace(">_ OpenAI Codex", ">_ Codex Terminal"),
    configured: codexComposer,
    size: { cols: 189, rows: 48 },
  },
  {
    group: "requested effort",
    frame: effortLow.trimEnd().replace("Luna low", "Luna light"),
    configured: effortLow,
    size: initialSize,
    reasoningEffort: "low",
  },
] as const)("C-API-28 C-API-76 C-ATTN-15 a changed $group warns and holds input until composer recognition", async (item) => {
  const h = await start({
    initialSize: item.size,
    ...("reasoningEffort" in item && { reasoningEffort: item.reasoningEffort }),
  });
  const queued = h.session.sendMessage(message);
  void queued.catch(() => undefined);
  await h.paint(modes + codexTty(item.frame));

  await vi.advanceTimersByTimeAsync(backstopMs - 100);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  expect(h.warnings).toContainEqual(
    expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
  );

  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([]);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  await h.paint(codexTty(item.configured));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await queued;
});

test("C-ATTN-06 C-ATTN-14 a wrapped Codex sign-in heading remains private and refuses queued input", async () => {
  const h = await start({ initialSize: { cols: 70, rows: 40 } });
  const queued = h.session.sendMessage(message);
  void queued.catch(() => undefined);
  const signIn = capture("codex-0.175.0/startup/sign-in-40")
    .replace("Welcome to Codex, OpenAI's", "Welcome to Codex,\n OpenAI's")
    .replace("Sign in with ChatGPT", "Sign in with\n ChatGPT");
  await h.paint(modes + tty(signIn));

  await vi.advanceTimersByTimeAsync(backstopMs + 100);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  const reports = h.activities.filter(({ kind }) => kind === "unrecognized_startup");
  expect(reports.map(({ label, text }) => [label, text])).toEqual([
    ["initial_ready_deadline", "[REDACTED: start showed a sign-in screen]"],
    ["initial_ready_backstop", "[REDACTED: start showed a sign-in screen]"],
  ]);

  await h.paint(codexTty(idle));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await queued;
});
