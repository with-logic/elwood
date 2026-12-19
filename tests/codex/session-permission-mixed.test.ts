/** A verified ending must not publish readiness while another request holds input (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor, CodexToolEvent } from "../../src/codex/hooks/index.ts";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

const approval =
  "Would you like to run the following command?\r\n› 1. Yes\r\n  2. No\r\nPress enter to confirm or esc to cancel";
const root = boundaries("esc-interrupt");
const idle = codexTty(capturedFrame("codex-0.174.0/composer/idle-70"));
for (const variant of ["plain", "menu", "startup"] as const) {
  const startup = variant === "startup";
  const menu = variant !== "plain";
  test.each([
    ["rollout", false],
    ["rollout", true],
    ["Stop", false],
    ["Stop", true],
    ["scan", true],
    ["tool", true],
  ] as const)(`C-ATTN-02 %s with another private hold: %s (${variant})`, async (source, other) => {
    const h = await launch();
    const { session } = h;
    if (!startup) await h.attach();
    await h.paint(idle);
    const attention: string[] = [];
    session.on("activity", (event) => {
      if (event.kind === "attention") attention.push(event.label);
    });
    const pty = ptys[0]!;
    const common = { session_id: "codex-1", cwd: h.cwd, transcript_path: h.path };
    const turn_id = root.start.payload.turn_id;
    async function tool(hook_event_name: CodexToolEvent["hook_event_name"], id: string) {
      const result = await pty.dispatchHook(session.elwoodSessionId, {
        ...common,
        hook_event_name,
        turn_id: id,
        tool_name: "Bash",
        tool_use_id: id,
        tool_input: { command: "pwd" },
      } satisfies CodexToolEvent);
      expect(result.exitCode).toBe(0);
    }
    const first = session.sendPrompt("first", {
      inputTarget: "unchecked",
      sendId: "first",
      ...(startup && { startupWaitMs: 0 }),
    });
    await vi.advanceTimersByTimeAsync(250);
    await first;
    if (startup) {
      await h.paint(approval);
      await h.attach();
    }
    const stops: string[] = [];
    const off = onNativeBoundary(session, (edge) => {
      if (edge.kind === "stop") stops.push(edge.kind);
    });
    const statuses: string[] = [];
    session.on("status", ({ status }) => statuses.push(status));
    if (other) {
      await tool("PermissionRequest", "other");
      await h.stopHook(turn_id);
      expect(statuses).not.toContain("ready");
      expect(stops).toEqual([]);
    }
    await pty.dispatchHook(session.elwoodSessionId, {
      ...common,
      turn_id,
      hook_event_name: "UserPromptSubmit",
      prompt: "first",
    } satisfies CodexHookEventFor<"UserPromptSubmit">);
    h.append(root.start);
    await h.poll();
    if (!startup) expect(attention).toEqual([]);
    await tool("PermissionRequest", turn_id);
    expect(attention).toEqual(["codex-approval-dialog"]);
    if (menu) await h.paint(approval);
    expect(session.status).toBe("blocked");
    const before = pty.writes.length;
    const next = session.sendPrompt("next", { inputTarget: "unchecked" });
    void next.catch(() => undefined);
    await h.poll();
    expect(pty.writes.slice(before)).toEqual([]);
    if (source === "tool") await tool("PostToolUse", turn_id);
    if (source !== "Stop") h.append({ ...root.end, timestamp: new Date().toISOString() });
    const decisionOffset = session.statusDecisions().length;
    const stop = source === "Stop" || source === "scan";
    if (stop) await h.stopHook(turn_id);
    await h.poll();
    if (menu) {
      expect(session.status).toBe("blocked");
      expect(statuses).not.toContain("ready");
      expect(pty.writes.slice(before)).toEqual([]);
      await h.paint(idle);
    }
    if (other) {
      expect(statuses).not.toContain("ready");
      expect(session.status).toBe("running");
      expect(stops).toEqual([]);
      expect(pty.writes.slice(before)).toEqual([]);
      const decisions = session.statusDecisions().slice(decisionOffset);
      if (source === "tool")
        expect(decisions.filter((d) => d.evidence === "rollout_turn_ended")).toHaveLength(1);
      if (stop)
        expect(decisions).toContainEqual(
          expect.objectContaining({
            evidence: "hook_turn_ended",
            to: undefined,
            reason: expect.stringContaining("permission"),
          }),
        );
      await tool("PostToolUse", "other");
      if (source === "Stop") {
        expect(statuses).not.toContain("ready");
        await h.stopHook(turn_id);
      }
      await h.poll();
    }
    expect(stops).toEqual(source === "Stop" ? ["stop"] : []);
    off();
    expect(statuses).toContain("ready");
    await vi.advanceTimersByTimeAsync(750);
    expect(pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
    await next;
  });
}
