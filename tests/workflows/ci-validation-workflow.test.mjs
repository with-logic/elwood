/** Check the PR and main-push runner matrices and their coverage gates (PRD §12). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");

const jobs = workflow.split(/^ {2}(?:test|validate|check):$/mu);
const [, shards, validation, check] = jobs;

test("validation and coverage use the shard platforms while site checks run on Ubuntu", () => {
  assert.match(shards, /^ {8}os: &platforms /mu);
  assert.match(validation, /^ {8}os: \*platforms$/mu);
  assert.match(check, /^ {8}os: \*platforms$/mu);
  const site = readFileSync(
    new URL("../../.github/workflows/site-ci.yml", import.meta.url),
    "utf8",
  );
  assert.match(site, /^ {2}site-check:\n {4}runs-on: ubuntu-latest$/mu);
});

test("a platform check fails if a test shard or validation job fails or is skipped", () => {
  assert.equal(jobs.length, 4);
  assert.match(
    check,
    /^ {4}name: check \(\$\{\{ matrix\.os \}\}\)\n {4}needs: \[test, validate\]\n(?: {4}#[^\n]*\n)* {4}if: always\(\)$/mu,
  );
  assert.match(
    check,
    /- name: Require successful tests and validation\n {8}if: needs\.test\.result != 'success' \|\| needs\.validate\.result != 'success'\n {8}run: exit 1\n/u,
  );
});

test("typechecks and workflow tests run independently of the test shards", () => {
  assert.doesNotMatch(shards, /^ {4}needs:/mu);
  assert.doesNotMatch(shards, /name: (?:Typecheck, lint and line cap|Workflow tests)/u);
  assert.doesNotMatch(validation, /^ {4}needs:/mu);
  assert.match(
    validation,
    /- name: Typecheck, lint and line cap\n {8}run: npm run typecheck && npm run lint && npm run check:lines\n/u,
  );
  assert.match(
    validation,
    /- name: Workflow tests\n {8}run: node --test tests\/workflows\/\*\.test\.mjs\n/u,
  );
});

test("platform reports merge on Linux after testing and validation on each native runner", () => {
  const nativeRunner = /^ {4}runs-on: \$\{\{ matrix\.os \}\}$/mu;
  assert.match(shards, nativeRunner);
  assert.match(validation, nativeRunner);
  assert.match(check, /^ {4}runs-on: ubuntu-latest$/mu);
  assert.match(check, /pattern: vitest-\$\{\{ matrix\.os \}\}-\*/u);
});
