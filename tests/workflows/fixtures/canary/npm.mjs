#!/usr/bin/env node
// biome-ignore-all lint/suspicious/noMisplacedAssertion: This executable fixture asserts its process boundary.
import assert from "node:assert/strict";
/** Offline CLI installer fixture for the PRD §12 canary. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

assert.equal(process.argv.at(-1), "@openai/codex@latest");
assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
assert.equal(process.env.GITHUB_OUTPUT, undefined);
assert.equal(process.env.SLACK_WEBHOOK_URL, undefined);
const bin = join(process.cwd(), "node_modules", ".bin");
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, "codex"), "#!/bin/sh\necho codex-cli 0.1.2\n", { mode: 0o700 });
process.stderr.write("private output marker");
