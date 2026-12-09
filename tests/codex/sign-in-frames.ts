/**
 * Codex's sign-in screen, whose text startup activity never carries, and the same capture
 * with its sign-in phrases changed: a long screen Elwood does not know, whose text it does
 * carry (PRD §5.4, C-ATTN-06, C-ATTN-11).
 */
import { capturedFrame } from "../helpers/captured-frames.ts";

export const signIn = capturedFrame("codex-0.171.0/startup/sign-in").trimEnd();
export const notSignIn = signIn
  .replace("Welcome to Codex, OpenAI's", "Welcome to Codex, someone's")
  .replace("Sign in with ChatGPT", "Sign in with a badge");
