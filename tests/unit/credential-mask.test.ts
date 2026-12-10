/**
 * Masking whole credential values in a startup screen (PRD §5.4, C-ATTN-06): a run between
 * whitespace, box-drawing and block-element characters, a part of one between ASCII punctuation
 * however much of it the run holds, or runs a value wraps across, at most 16 rows; never a part
 * or an elision. Only strings of a reported value's length in bytes are tested, each once.
 */
import { describe, expect, test } from "vitest";
import {
  type CredentialTest,
  maskCredentialValues,
} from "../../src/core/activity/credential-mask.ts";

const key = "azk-elwood-fake-0123456789abcdef";
const sock = "/private/tmp/com.apple.launchd.fake/Listeners";

/** The test of `values`, as a launch that reported them gives it, counting what it is asked. */
function credentialsOf(values: readonly string[]) {
  const set = new Set(values);
  const asked: string[] = [];
  const credentials: CredentialTest = {
    byteLengths: [...new Set(values.map((value) => Buffer.byteLength(value)))],
    matches: (candidate) => {
      asked.push(candidate);
      return set.has(candidate);
    },
  };
  return { credentials, asked };
}
const values = [key, sock, "q.r.s.t.u.v.w.x.y.z", "12345678", "pässwörd-fake"];
const mask = (screen: string) => maskCredentialValues(screen, credentialsOf(values).credentials);
const punctuation = (count: number) => Array.from({ length: count }, (_, index) => `k${index}=`);

describe("C-ATTN-06 masking the launch's credential values", () => {
  test.each([
    ["alone", key, "[REDACTED]"],
    ["in a box", `│ ${key} │`, "│ [REDACTED] │"],
    ["beside a block element", `▐${key}▌`, "▐[REDACTED]▌"],
    ["in an assignment", `export OPENAI_API_KEY="${key}";`, 'export OPENAI_API_KEY="[REDACTED]";'],
    ["before a full stop", `key: ${key}.`, "key: [REDACTED]."],
    ["twice in a row", `${key} ${key}`, "[REDACTED] [REDACTED]"],
    [
      "as a path",
      `socket ${sock} but /private/tmp stays`,
      "socket [REDACTED] but /private/tmp stays",
    ],
    ["with punctuation inside", "z q.r.s.t.u.v.w.x.y.z", "z [REDACTED]"],
    ["of exactly eight bytes", "pin=12345678;", "pin=[REDACTED];"],
    ["of more bytes than characters", "pw:pässwörd-fake!", "pw:[REDACTED]!"],
    [
      "after many punctuation marks in its run",
      `{${punctuation(20).join(",")},"api_key":"${key}"}`,
      `{${punctuation(20).join(",")},"api_key":"[REDACTED]"}`,
    ],
    [
      "before many punctuation marks in its run",
      `key=${key};${punctuation(20).join(";")}`,
      `key=[REDACTED];${punctuation(20).join(";")}`,
    ],
    [
      "in a long URL's query",
      `https://gw.example.com/openai/deployments/gpt-5/chat/completions?api-version=2025-01-01&api-key=${key}&x=1`,
      "https://gw.example.com/openai/deployments/gpt-5/chat/completions?api-version=2025-01-01&api-key=[REDACTED]&x=1",
    ],
  ])("masks a whole value %s", (_, screen, masked) => {
    expect(mask(screen)).toBe(masked);
  });

  test.each([
    ["a part of it", "part azk-elwood-fake-0123456789 only"],
    ["an elision", `${key}…`],
    ["a value inside a longer word", `x${key}y`],
    ["a value cut inside a character", "pw:pässwörd-fak€"],
    ["no value at all", "nothing here\n\n  at all"],
  ])("leaves %s", (_, screen) => {
    expect(mask(screen)).toBe(screen);
  });

  test("asks about each string once, and only strings of a value's length", () => {
    const { credentials, asked } = credentialsOf([key]);
    expect(maskCredentialValues(`${key} ${key} a.b`, credentials)).toBe(
      "[REDACTED] [REDACTED] a.b",
    );
    expect(asked).toEqual([key]);
  });

  test("masks each row's part of a value wrapped in a box", () => {
    expect(mask(`│ ${key.slice(0, 18)} │\n│ ${key.slice(18)}     │\n│ after │`)).toBe(
      "│ [REDACTED] │\n│ [REDACTED]     │\n│ after │",
    );
  });

  test("follows a wrap while a row holds only the value's run", () => {
    const screen = `label ${key.slice(0, 10)}\n${key.slice(10, 20)}\n${key.slice(20)} and more`;
    expect(mask(screen)).toBe("label [REDACTED]\n[REDACTED]\n[REDACTED] and more");
  });

  test("does not follow a wrap past a row with another run, nor past a blank row", () => {
    expect(mask(`${key.slice(0, 10)}\n${key.slice(10, 20)} x\n${key.slice(20)}`)).toBe(
      `${key.slice(0, 10)}\n${key.slice(10, 20)} x\n${key.slice(20)}`,
    );
    expect(mask(`${key.slice(0, 16)}\n\n${key.slice(16)}`)).toBe(
      `${key.slice(0, 16)}\n\n${key.slice(16)}`,
    );
  });

  test("follows a wrap across at most 16 rows, two characters per row", () => {
    const { credentials } = credentialsOf(["v".repeat(16 * 2), "w".repeat(17 * 2)]);
    const rows = (letter: string, count: number) =>
      new Array(count).fill(letter.repeat(2)).join("\n");
    expect(maskCredentialValues(rows("v", 16), credentials)).toBe(
      new Array(16).fill("[REDACTED]").join("\n"),
    );
    expect(maskCredentialValues(rows("w", 17), credentials)).toBe(rows("w", 17));
  });

  test("follows a wrap no further than the longest value can reach", () => {
    const { credentials, asked } = credentialsOf([key]);
    const screen = `${key}\n${"x".repeat(40)}\n${"y".repeat(40)}`;
    expect(maskCredentialValues(screen, credentials)).toBe(
      `[REDACTED]\n${"x".repeat(40)}\n${"y".repeat(40)}`,
    );
    expect(asked.filter((candidate) => candidate.includes("y"))).toEqual([]);
  });

  test("gives up on a screen with more strings that could be a value than it tests", () => {
    // A full screen of pseudo-random punctuation, and values of 64 lengths.
    let seed = 1;
    const punctuation = "!#$%&*+,-./:;=?@^_|~";
    const character = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return punctuation[seed % punctuation.length];
    };
    const screen = Array.from({ length: 48 }, () =>
      Array.from({ length: 189 }, character).join(""),
    );
    const credentials: CredentialTest = {
      byteLengths: Array.from({ length: 64 }, (_, index) => 20 + index),
      matches: () => false,
    };
    expect(maskCredentialValues(screen.join("\n"), credentials)).toBeUndefined();
  });

  test("merges values that overlap or touch into one mask", () => {
    const { credentials } = credentialsOf(["fake-one-value", "one-value-two!", "fake-one"]);
    expect(maskCredentialValues("x fake-one-value-two! y", credentials)).toBe("x [REDACTED] y");
  });
});
