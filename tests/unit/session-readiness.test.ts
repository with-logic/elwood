/**
 * The readiness blocking gate (PRD §5.3, C-API-28): a blocking dialog on screen defers
 * EVERY readiness source — including the starvation DEADLINE — so the queue is never
 * released into the dialog, and readiness fires on a verified idle composer after the dialog clears. Covers
 * the "hold a dialog beyond the deadline" case the resume-readiness review required.
 *
 * Uses `initialReady` directly so the deadline can be short; `createReadinessGate`
 * composes this primitive with the per-frame resume-composer mark (both adapters wire
 * it), and its default deadline is the production 10s.
 */

import { describe, expect, test } from "vitest";
import { initialReady } from "../../src/runtime/readiness/initial-ready.ts";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import { noStartupScreens } from "../helpers/startup-screens.ts";

describe("C-API-28 readiness blocking gate + deadline", () => {
  test("a dialog held PAST the deadline does not release readiness until it clears", async () => {
    let ready = 0;
    let blocked = true;
    const r = initialReady(
      () => ready++,
      10,
      () => blocked,
    ); // 10ms deadline
    r.armDeadline();
    // The deadline fires while the dialog is STILL up: it must NOT drain into the dialog.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ready).toBe(0);
    r.retryWhenReleased(true); // a redraw, still blocked
    expect(ready).toBe(0);
    // The dialog clears: the deferred deadline-readiness fires now.
    blocked = false;
    r.retryWhenReleased(false);
    expect(ready).toBe(1);
    r.retryWhenReleased(false); // idempotent
    expect(ready).toBe(1);
  });

  test("with no dialog, the deadline releases readiness normally", async () => {
    let ready = 0;
    const r = initialReady(() => ready++, 10); // never blocked
    r.armDeadline();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ready).toBe(1); // deadline fired: nothing blocked it
  });
});

const facts = (composer_visible: boolean, blocking_prompt_visible = false) => ({
  composer_visible,
  blocking_prompt_visible,
});

/** An adapter whose configured-composer check accepts every frame. */
const configured = { ...noStartupScreens, configured: () => true, onBackstop: () => {} };

describe("C-API-28 createReadinessGate per-frame", () => {
  test("on RESUME the configured composer marks ready — but NOT while a dialog is up", () => {
    let ready = 0;
    const gate = createReadinessGate(() => ready++, true, configured); // resumed
    gate.observeReadinessFrame(facts(true, true), false, ""); // composer caret IS a dialog: no mark
    expect(ready).toBe(0);
    gate.observeReadinessFrame(facts(true, false), false, ""); // genuine quiet composer: ready
    expect(ready).toBe(1);
  });

  test("before readiness writes wait until a configured composer is seen; readiness does not", () => {
    let shown = false;
    const gate = createReadinessGate(() => {}, false, {
      ...noStartupScreens,
      configured: () => shown,
      onBackstop: () => {},
    });
    expect(gate.holdsWrites(false)).toBe(true); // no frame yet
    gate.observeReadinessFrame(facts(true, false), false, "");
    expect(gate.holdsWrites(false)).toBe(true); // a composer marker the adapter did not confirm
    expect(gate.holdsReadiness()).toBe(false); // a readiness hook may still mark ready
    shown = true;
    expect(gate.holdsWrites(false)).toBe(false);
    shown = false; // the operation's own draft or picker is no configured composer
    expect(gate.holdsWrites(false)).toBe(false);
    gate.observeReadinessFrame(facts(true, true), false, "");
    expect(gate.holdsWrites(false)).toBe(true); // a dialog still holds every write
    gate.ready.cancel();
  });

  test("before readiness a gate without adapter evidence holds every write", () => {
    const gate = createReadinessGate(() => {}, false);
    gate.observeReadinessFrame(facts(true, false), false, "");
    expect(gate.holdsWrites(false)).toBe(true);
    gate.ready.cancel();
  });

  test("on RESUME without configured-composer evidence the marker never marks ready", () => {
    let ready = 0;
    const gate = createReadinessGate(() => ready++, true);
    gate.observeReadinessFrame(facts(true, false), false, "");
    expect(ready).toBe(0);
  });

  test("a cold-start frame never marks ready off the composer alone", () => {
    let ready = 0;
    const gate = createReadinessGate(() => ready++, false); // cold start
    gate.observeReadinessFrame(facts(true, false), false, ""); // composer is a boot placeholder: no mark
    expect(ready).toBe(0);
  });

  test("automation-owned trust defers both a hook and resume composer without human blocking", () => {
    let ready = 0;
    const gate = createReadinessGate(() => ready++, true, configured);
    gate.observeReadinessFrame(facts(true), true, "");
    gate.ready.mark();
    expect(ready).toBe(0);
    gate.observeReadinessFrame(facts(true), false, "");
    expect(ready).toBe(1);
  });
});

test("C-API-28 work without a prior blocking dialog keeps cold-start hook readiness", () => {
  let ready = 0;
  const gate = createReadinessGate(() => ready++, false);
  gate.observeReadinessFrame({ ...facts(true), working_visible: true }, false, "");
  gate.ready.mark();
  expect(ready).toBe(1);
});

test("C-API-28 a deferred hook stays held through blank and working frames until idle", () => {
  let ready = 0;
  const gate = createReadinessGate(() => ready++, false);
  gate.observeReadinessFrame(facts(true, true), false, "");
  gate.ready.mark();
  gate.observeReadinessFrame(facts(false), false, "");
  expect(ready).toBe(0);
  gate.observeReadinessFrame({ ...facts(true), working_visible: true }, false, "");
  expect(ready).toBe(0);
  gate.observeReadinessFrame(facts(false), false, "");
  expect(ready).toBe(0);
  gate.observeReadinessFrame(facts(true), false, "");
  expect(ready).toBe(1);
});

test("C-API-28 the current frame hold updates before deferred readiness is reconciled", () => {
  let ready = 0;
  const gate = createReadinessGate(() => ready++, false);
  gate.observeFrameHold(facts(true, true), false, "");
  gate.ready.mark();
  expect(gate.holdsReadiness()).toBe(true);
  expect(ready).toBe(0);
  gate.observeFrameHold(facts(true), false, "");
  expect(gate.holdsReadiness()).toBe(false);
  expect(ready).toBe(0);
  gate.observeReadinessFrame(facts(true), false, "");
  expect(ready).toBe(1);
});
