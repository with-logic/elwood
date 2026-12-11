/** List, re-list and change models on the captured short Claude pickers (PRD §5.3, C-API-23/24). */
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { type AgentModelOption, startClaude } from "../../src/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { asScreen } from "../helpers/model-pickers.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { ready } from "./login-helpers.ts";

afterEach(resetFakes);

type PickerStep = readonly [key: string, nextFrame: number | null];
type ShortPaneWalk = {
  rows: number;
  action: string;
  steps: readonly PickerStep[];
};

const capture: { frames: string[]; walks: ShortPaneWalk[] } = JSON.parse(
  readFileSync(
    new URL("../fixtures/claude-2.1.345/model-picker/short-pane-walks.json", import.meta.url),
    "utf8",
  ),
);
const closed = `\x1b[2J\x1b[H${claudeTty(capturedFrame("claude-2.1.345/model-picker/short-pane-closed-10").trimEnd())}`;
const listing = (options: readonly AgentModelOption[]) =>
  options.map(({ id, label, isCurrent }) => ({ id, label, isCurrent }));

test("C-API-23 C-API-24 Claude lists and switches the last two served models at 100×21 and 100×12", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd, initialSize: { cols: 100, rows: 30 } });
  const pty = ptys[0]!;
  try {
    await ready(cwd, session);
    vi.useFakeTimers();
    const walks = capture.walks.values();
    async function replay<T>(rows: number, action: string, run: () => Promise<T>): Promise<T> {
      const walk = walks.next().value;
      if (!walk || walk.rows !== rows || walk.action !== action)
        throw new Error(`Missing native ${action} recording at 100×${rows}`);
      const offset = pty.writes.length;
      const pending = run();
      void pending.catch(() => undefined);
      for (const [index, [key, next]] of walk.steps.entries()) {
        for (let tick = 0; tick < 20 && pty.writes.length <= offset + index; tick++)
          await vi.advanceTimersByTimeAsync(100);
        expect(pty.writes[offset + index], `${rows} rows, ${action} step ${index}`).toBe(key);
        if (next !== null) pty.emitData(asScreen(capture.frames[next]!));
      }
      pty.emitData(closed);
      await vi.advanceTimersByTimeAsync(1000);
      const result = await pending;
      expect(pty.writes.slice(offset)).toEqual(walk.steps.map(([key]) => key));
      return result;
    }
    const list = (rows: number) => replay(rows, "list", () => session.listModels());
    const served = await list(30);
    expect(served.length).toBeGreaterThan(5);
    const selectors = served.flatMap((model) => model.id ?? []);
    for (const [rows, target] of [
      [21, selectors.at(-2)],
      [12, selectors.at(-1)],
    ] as const) {
      if (!target) throw new Error("The captured served catalog must include two hidden selectors");
      await session.resize({ cols: 100, rows: 30 });
      const tall = listing(await list(30));
      await session.resize({ cols: 100, rows });
      expect(listing(await list(rows))).toEqual(tall);
      expect(listing(await list(rows))).toEqual(tall);
      await replay(rows, `set ${target}`, () => session.setModel(target));
      expect((await list(rows)).filter((row) => row.isCurrent).map((row) => row.id)).toEqual([
        target,
      ]);
    }
    expect(walks.next().done).toBe(true);
  } finally {
    vi.useRealTimers();
    await session.stop();
  }
});
