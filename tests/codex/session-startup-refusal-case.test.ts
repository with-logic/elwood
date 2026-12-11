/** Case changes on native Codex sign-in and API-key screens (PRD §5.4, C-ATTN-06/14). */
import { expect, test, vi } from "vitest";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

const idle = capturedFrame("codex-0.174.0/composer/idle-70").trimEnd();

test.each([
  "sign-in-40",
  "api-key-page-40",
])("C-ATTN-06 C-ATTN-14 Codex reports a private hold when %s changes case", async (name) => {
  const h = await start({ initialSize: { cols: 70, rows: 40 } });
  const message = "after sign in";
  const pending = h.session.sendMessage(message);
  void pending.catch(() => undefined);
  const screen = capturedFrame(`codex-0.175.0/startup/${name}`).trimEnd();
  expect(screen).toContain("Welcome to Codex, OpenAI's");
  await h.paint(
    tty(
      screen
        .replace("Welcome to Codex, OpenAI's", "WELCOME TO CODEX, OPENAI'S")
        .replace("Sign in with ChatGPT", "SIGN IN WITH CHATGPT"),
    ),
  );

  await vi.advanceTimersByTimeAsync(backstopMs + 500);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  const reports = h.activities.filter(({ kind }) => kind === "unrecognized_startup");
  expect(reports.map(({ label, text }) => [label, text])).toEqual([
    ["initial_ready_deadline", "[REDACTED: start showed a sign-in screen]"],
    ["initial_ready_backstop", "[REDACTED: start showed a sign-in screen]"],
  ]);

  await h.paint(codexTty(idle));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste(message), "\r"]);
  await pending;
});
