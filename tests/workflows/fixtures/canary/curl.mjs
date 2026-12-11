#!/usr/bin/env node
// biome-ignore-all lint/suspicious/noMisplacedAssertion: This executable fixture asserts its process boundary.
import assert from "node:assert/strict";
/** Offline CLI installer fixture for the PRD §12 canary. */
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
const url = process.argv.at(-1);
const content = "#!/bin/sh\necho '2.0.1 (Claude Code)'\n";
const hash = createHash("sha256").update(content).digest("hex");
const variants = ["linux", "darwin"].flatMap((os) =>
  ["arm64", "x64"].flatMap((arch) =>
    ["", "-musl"].map((suffix) => [`${os}-${arch}${suffix}`, { checksum: hash }]),
  ),
);
assert.ok(url.startsWith("https://downloads.claude.ai/claude-code-releases/2.0.1/"));
if (url.endsWith("manifest.json")) {
  console.log(JSON.stringify({ version: "2.0.1", platforms: Object.fromEntries(variants) }));
} else {
  const corrupt = existsSync(new URL("./corrupt", import.meta.url));
  writeFileSync(process.argv[process.argv.indexOf("--output") + 1], corrupt ? "corrupt" : content);
}
