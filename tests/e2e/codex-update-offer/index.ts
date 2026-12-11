/** Guard a real pinned Codex update offer in the canary (PRD §12, C-CODEX-12). */
import { currentPtyFactory, setPtyFactoryForTests } from "../../../src/runtime/seams.ts";
import { writeCodexUpdateCheck } from "../codex-update-check.ts";
import { isTerminalProtocolReply } from "../terminal-protocol-reply.ts";
import {
  configuredComposerShown,
  offerSkipDigit,
  screenMirror,
  updateOfferVisible,
} from "./screen.ts";

const offeredVersion = "99.0.0";

export type CodexUpdateOffer = {
  readonly refusals: number;
  readonly writeErrors: number;
  readonly skips: number;
  allowComposerWrites(): void;
  dispose(): void;
};

/** Seed a private home and judge writes against a separate mirror of the native PTY. */
export function codexUpdateOffer(home: string): CodexUpdateOffer {
  writeCodexUpdateCheck(home, offeredVersion);
  const factory = currentPtyFactory();
  const mirrors: ReturnType<typeof screenMirror>[] = [];
  let refusals = 0;
  let writeErrors = 0;
  let skips = 0;
  let callerInputAllowed = false;
  setPtyFactoryForTests((options) => {
    const pty = factory(options);
    const mirror = screenMirror(options.size);
    mirrors.push(mirror);
    let exited = false;
    let configuredComposerSeen = false;
    let writeQueue = Promise.resolve();
    // Register the mirror before Elwood subscribes to the same native output.
    pty.onData(mirror.draw);
    pty.onExit(() => {
      exited = true;
    });
    return {
      ...pty,
      resize(size) {
        mirror.resize(size);
        return pty.resize(size);
      },
      write(data) {
        const input = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
        const pendingScreen = mirror.read();
        writeQueue = writeQueue.then(async () => {
          const screen = await pendingScreen;
          const offerVisible = updateOfferVisible(screen);
          const skip = skips === 0 && input === offerSkipDigit(screen);
          configuredComposerSeen ||=
            skips === 1 && !offerVisible && configuredComposerShown(screen);
          const callerInput =
            callerInputAllowed && configuredComposerSeen && !offerVisible && !/^\d$/.test(input);
          if (!(isTerminalProtocolReply(input) || skip || callerInput)) {
            refusals++;
            return;
          }
          try {
            pty.write(data);
            if (skip) skips++;
          } catch {
            if (!exited) writeErrors++;
          }
        });
      },
    };
  });
  return {
    get refusals() {
      return refusals;
    },
    get writeErrors() {
      return writeErrors;
    },
    get skips() {
      return skips;
    },
    allowComposerWrites() {
      callerInputAllowed = true;
    },
    dispose() {
      for (const mirror of mirrors) mirror.dispose();
      setPtyFactoryForTests(factory);
    },
  };
}
