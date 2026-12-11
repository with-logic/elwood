/** Diagnostic simulation. A renamed credential menu has no recognized sign-in phrase. */
import { expect, test, vi } from "vitest";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

test("C-API-76 the backstop keeps queued input off a fully reworded Codex sign-in menu", async () => {
  const h = await start({ initialSize: { cols: 70, rows: 40 } });
  const queued = h.session.sendMessage("fixture only");
  void queued.catch(() => undefined);
  await h.paint(
    tty(
      capturedFrame("codex-0.175.0/startup/sign-in-40")
        .trimEnd()
        .replace("Welcome to Codex, OpenAI's", "Codex account setup")
        .replace("Sign in with ChatGPT", "Use your ChatGPT login"),
    ),
  );
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(h.writes()).toEqual([]);
  const configured = capturedFrame("codex-0.174.0/composer/idle-70").trimEnd();
  await h.paint(codexTty(configured));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("fixture only"), "\r"]);
  await queued;
});
