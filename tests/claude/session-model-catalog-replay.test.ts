/** Claude's recorded catalog walks through public discovery, launch, list, and set (PRD §5.3, C-API-23/24/41). */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  type ClaudeSessionApi,
  listClaudeModels,
  startClaude,
  startOrResumeClaude,
} from "../../src/index.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import type { CapturedWalk } from "../helpers/captured-frames.ts";
import { asScreen } from "../helpers/model-pickers.ts";
import { catalog, fromTop, openedScrolled } from "../unit/claude-picker-walk-replay.ts";
import { type FakePty, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { tallCatalogWalk } from "./tall-catalog-walk.ts";

// The list closes after reaching row 13; the capture includes one subsequent manual Up.
const topListing = { ...fromTop, steps: fromTop.steps.slice(0, 12) };
const expanded = tallCatalogWalk.steps.at(-1)!.frame;
const nativeSessionId = "claude-1";
const sessions: ClaudeSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  vi.restoreAllMocks();
  resetFakes();
});

function ready(pty: FakePty, elwoodSessionId: string, cwd: string, stateDir?: string) {
  return pty.dispatchHook(
    elwoodSessionId,
    {
      hook_event_name: "InstructionsLoaded",
      session_id: nativeSessionId,
      cwd,
      file_path: "/tmp/CLAUDE.md",
      memory_type: "Project",
      load_reason: "session_start",
    },
    stateDir,
  );
}

/** Feed a recorded paint only after its corresponding key reaches the fake PTY. */
async function replayPicker(pty: FakePty, offset: number, walk: CapturedWalk, finish = "\u001b") {
  if (!vi.isFakeTimers()) vi.useFakeTimers();
  let index = offset;
  const next = async (key: string) => {
    await advanceUntil(() => pty.writes.length > index);
    const received = pty.writes[index++];
    if (received !== key)
      throw new Error(`Expected ${JSON.stringify(key)}, got ${JSON.stringify(received)}`);
  };
  await next("/model");
  await next("\r");
  pty.emitData(asScreen(walk.opening));
  for (const { key, frame } of walk.steps) {
    await next(key);
    pty.emitData(asScreen(frame));
  }
  await next(finish);
  pty.emitData(asScreen("❯ "));
  await vi.advanceTimersByTimeAsync(500);
  vi.useRealTimers();
}

/** The public model probe owns a throwaway state directory and session per request. */
async function probe(cwd: string, parent: string, walk: CapturedWalk = tallCatalogWalk) {
  const spawned = Promise.withResolvers<FakePty>();
  const push = vi.spyOn(ptys, "push").mockImplementationOnce((pty) => {
    push.mockRestore();
    spawned.resolve(pty);
    return ptys.push(pty);
  });
  const listing = listClaudeModels({ cwd, stateDir: parent });
  void listing.catch(spawned.reject);
  const pty = await spawned.promise;
  const stateDir = join(parent, readdirSync(parent)[0]!);
  const elwoodSessionId = readdirSync(join(stateDir, "sessions"))[0]!;
  // The probe finishes asynchronous filesystem and socket startup before it opens the picker.
  const opened = Promise.withResolvers<void>();
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementationOnce((data) => {
    vi.useFakeTimers();
    write(data);
    opened.resolve();
  });
  void listing.catch(opened.reject);
  await Promise.all([ready(pty, elwoodSessionId, cwd, stateDir), opened.promise]);
  await replayPicker(pty, 0, walk);
  return listing;
}

test("C-API-41 repeated standalone probes return every model in Claude's captured order", async () => {
  installFakes({ version: "2.1.345" });
  const cwd = tempDir();
  const stateDir = join(cwd, "probes");
  const models = await probe(cwd, stateDir);
  const labels = [...expanded.matchAll(/^\s*(\d+)\.\s+(.+?)\s{2,}/gm)].map(([, , label]) =>
    label!.replace(" (recommended)", "").replace(" ✔", ""),
  );
  expect(labels).toHaveLength(14);
  expect(models.map((model) => model.label)).toEqual(labels);
  expect(models.filter(({ isCurrent }) => isCurrent).map(({ id }) => id)).toEqual([
    "claude-sonnet-5-5",
  ]);
  expect(models.filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual(["default"]);
  for (let repeat = 0; repeat < 2; repeat++) expect(await probe(cwd, stateDir)).toEqual(models);

  const startup = await startClaude({ cwd, model: models.find(({ isDefault }) => isDefault)!.id! });
  sessions.push(startup);
  const pty = ptys.at(-1)!;
  expect(pty.options.args.join(" ")).toContain("--model 'default'");
  await ready(pty, startup.elwoodSessionId, cwd);
  const listing = startup.listModels();
  void listing.catch(() => undefined);
  await replayPicker(pty, 0, tallCatalogWalk);
  expect(await listing).toEqual(models);
});

test("C-API-23 C-API-24 round-trip launch selectors and walk a catalog opened on a legacy model", async () => {
  installFakes({ version: "2.1.310" });
  const cwd = tempDir();
  const discovered = await probe(cwd, join(cwd, "probes"), topListing);
  const target = discovered.find(({ label }) => label === "Opus 4.6")!;
  expect(target.id).toBe("claude-opus-4-6");
  const started = await startOrResumeClaude({ cwd, model: target.id! });
  sessions.push(started.session);
  expect(started.resumed).toBe(false);
  const session = started.session;
  const pty = ptys.at(-1)!;
  expect(pty.options.args.join(" ")).toContain(`--model '${target.id}'`);
  await ready(pty, session.elwoodSessionId, cwd);
  const list = async (walk: CapturedWalk) => {
    const offset = pty.writes.length;
    const listing = session.listModels();
    void listing.catch(() => undefined);
    await replayPicker(pty, offset, walk);
    return listing;
  };
  const current = await list(openedScrolled);
  expect(current.map(({ id }) => id)).toEqual(catalog);
  expect(current.filter(({ isCurrent }) => isCurrent).map(({ id }) => id)).toEqual([target.id]);
  expect(current.filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual(["default"]);
  expect(await list(openedScrolled)).toEqual(current);
  const last = current.at(-1)!;
  const offset = pty.writes.length;
  const setting = session.setModel(last.id!);
  void setting.catch(() => undefined);
  await replayPicker(
    pty,
    offset,
    { opening: openedScrolled.opening, steps: openedScrolled.steps.slice(0, 1) },
    "s",
  );
  await setting;
});

test("C-API-23 C-API-24 an uppercase model label selects the captured legacy row for this session", async () => {
  installFakes({ version: "2.1.310" });
  const cwd = tempDir();
  const session = await startClaude({ cwd });
  sessions.push(session);
  const pty = ptys[0]!;
  await ready(pty, session.elwoodSessionId, cwd);
  const listing = session.listModels();
  void listing.catch(() => undefined);
  await replayPicker(pty, 0, topListing);
  const initial = await listing;
  const target = initial.find(({ label }) => label === "Opus 4.6")!;
  expect(target.id).toBe("claude-opus-4-6");
  const offset = pty.writes.length;
  const setting = session.setModel(target.label.toUpperCase());
  void setting.catch(() => undefined);
  await replayPicker(
    pty,
    offset,
    { opening: fromTop.opening, steps: fromTop.steps.slice(0, 11) },
    "s",
  );
  await setting;
  const after = pty.writes.length;
  const relisted = session.listModels();
  void relisted.catch(() => undefined);
  await replayPicker(pty, after, openedScrolled);
  const result = await relisted;
  expect(result.map(({ id }) => id)).toEqual(initial.map(({ id }) => id));
  expect(result.find(({ isCurrent }) => isCurrent)?.id).toBe(target.id);
  expect(result.find(({ isDefault }) => isDefault)?.id).toBe(
    initial.find(({ isDefault }) => isDefault)?.id,
  );
});
