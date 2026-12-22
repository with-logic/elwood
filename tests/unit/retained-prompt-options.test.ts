/** Retained prompt options belong to explicitly Codex sessions (C-API-81). */
import { expectTypeOf, test } from "vitest";
import type {
  CodexSendPromptOptions,
  ElwoodAgentSession,
  SendPromptOptions,
} from "../../src/index.ts";

test("C-API-81 only a session typed as Codex exposes retained prompt options", () => {
  expectTypeOf<Parameters<ElwoodAgentSession["sendPrompt"]>[1]>().toEqualTypeOf<
    SendPromptOptions | undefined
  >();
  expectTypeOf<Parameters<ElwoodAgentSession<"claude">["sendPrompt"]>[1]>().toEqualTypeOf<
    SendPromptOptions | undefined
  >();
  expectTypeOf<Parameters<ElwoodAgentSession<"codex">["sendPrompt"]>[1]>().toEqualTypeOf<
    CodexSendPromptOptions | undefined
  >();
});
