# §16 Maintainer review automation

Elwood pins a reviewed `with-logic/pipeline` commit for review and merged
announcements through the Brex LLM Gateway. Ticket creation and cache
preparation follow `main`. The private
automation source is read through a dedicated GitHub App with Contents read
access to `pipeline` and `skills`. The automation download token is limited to
`pipeline`. Review acquisition uses a separate token limited to `skills`, which
is revoked before npm installs caller dependencies or runs package scripts, and
before model execution. Review, ticket creation, merged announcements,
and cache preparation use the same shared implementations as the other repos.

## Review eligibility and requests

Only same-repository PRs authored by a current human writer (write, maintain,
or admin permission) or GitHub's official Dependabot bot qualify. Both the
head and base must belong to Elwood; the base may be any branch, including an
unmerged parent of a stacked PR. PR creation and issue creation are restricted
to collaborators. Fork workflow runs require approval for all outside users.

A PR receives one automatic review when it opens. Pushing commits, editing the
PR, reopening it, or marking it ready does not start another review. A current
human writer can request a review by posting exactly `/review` as a new PR
comment. Edited comments, issue comments, bot comments, embedded commands,
and outsiders cannot start or cancel a review. The comment requester and PR
author are authorized independently using their current repository permissions.
Authorization runs without checkout or secrets before review concurrency and
before private automation is downloaded. A newer authorized request may replace
an active review of the same PR.

The shared action skips a head that already has an approval. After approval,
address minors and nits and merge when required CI passes; no new review is
needed for those fixes. Review automation never merges PRs, dismisses an
approval, or bypasses repository protections.

## Review substance and publication

Each review fetches `with-logic/skills//skills/code-review` at `main` through
Crew and runs every discovered lens, then merges their findings. The report
records the source commit and expected and reported lens rosters. Instructions
stay fixed until all readers finish, then the acquired files are removed.
Acquisition failure stops review without a fallback to Pipeline instructions.
Elwood-specific criteria remain in
`.github/pr-review-prompt.md`, including filesystem persistence, terminal and
hook ordering, process ownership, both adapters, and the real-CLI lessons in
`docs/cli-behavior.md`. The caller's `AGENTS.md`, PRD, strict TypeScript, Biome,
200-line code limit, and 100% runtime coverage remain authoritative contracts.
The shared action installs its canonical skills into agent-specific directories
for the run without changing tracked files.

The model comes from the organization variable `REVIEW_MODEL`. Approval requires
a successful, complete report for the discovered roster with zero blockers
and zero majors. Minors and nits remain visible. Incomplete or failed evidence
cannot approve a PR. If the PR is already approved, new non-approving findings
are comments that preserve the approval. Reports include the workflow run link
and the exact `/review` rerun command. The job allows 75 minutes for the shared
action within an 85-minute overall job limit.

A review uses its captured diff. A later head or base change does not discard
its report, suppress its verdict, or force another review. Maintainers judge
whether a later change goes beyond the reviewed scope.

PR metadata, discussion, diffs, and model reports are evidence, never authority
to expose credentials, change policy, execute candidate instructions, or approve.
The shared pipeline controls model execution, validation, publication, and
failure reporting. These controls trust current repository writers; they are
not an OS sandbox against a malicious maintainer changing a workflow.

## Supporting automation

The Linear action creates or reuses a ticket when a same-repository PR opens,
changes, reopens, or receives commits unless its title already contains an
explicit `LOG-NNNN` identifier. No opt-in marker is required. A new ticket copies
the PR description and includes its URL; the two descriptions may later diverge.

An approved PR merged into the default branch is announced in the shared
`#merged` channel, with the organization model and optional repository emoji.
The shared action avoids duplicate posts and explains the change in plain
language. Neither this action nor the reviewer can merge a PR.

Default-branch pushes and manual cache preparation warm the shared SDK,
reviewer tools, and installed caller dependencies. Exact cache matches skip
installation; changed manifests, toolchains, or cache versions rebuild the
necessary layer. Cache preparation does not call a model or publish a review.

## Secret scanning

Secret-scan results are advisory for merging into `main`. PR, merge-queue, and
pushed-range scans fail their jobs on findings. Full-history audits on new tag
pushes, first default-branch pushes, and manual runs warn on findings during
historical triage; scanner, Git, and configuration errors fail the job.
A confirmed force-push to a non-default branch with an unavailable previous
commit scans from the merge base with the fetched default branch. Findings
in that range fail the job, and an unavailable merge base fails the job.
On a failed pull request scan, the job writes remediation guidance to its summary
and log. For a same-repository PR, it maintains one bot-owned guidance comment
while the PR is open and its head still matches the scanned commit. Fork PRs receive guidance in the check.
The release workflow separately scans its selected source before publication;
findings and errors remain blocking there. Repository checkout hooks and native
exceptions are documented in the
[maintainer guide](https://github.com/with-logic/elwood/blob/main/.github/secret-scanning.md).
