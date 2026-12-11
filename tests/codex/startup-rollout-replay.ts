/** Recorded Codex first-turn screens and inputs (C-CODEX-30). */
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

const prompt = "first terminal prompt";
export const followup = "queued follow-up";
export const submitted = [prompt, "\r"];
export const released = [...submitted, `\x1b[200~${followup}\x1b[201~`, "\r"];
export const first = boundaries("plain-turn");
export const idle = codexTty(capturedFrame("codex-0.174.0/composer/idle-70"));
export const working = codexTty(capturedFrame("codex-0.174.0/composer/working-70"));

export async function queueAfterRawEnter() {
  const h = await launch();
  await h.session.sendKeys(prompt);
  await h.session.sendKeys("\r");
  const delivery = h.session.sendMessage(followup);
  void delivery.catch(() => {});
  return { ...h, delivery };
}
