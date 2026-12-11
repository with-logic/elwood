# Verifying a CLI release

From a checkout with dependencies installed, run `npm run canary`. It selects Claude Code's
native `latest` release and the `latest` npm release of `@openai/codex`, installs temporary
copies, and reports their versions. Run on macOS with zsh as the login shell and credentials
for the CLIs you select. The cases start real sessions and consume model quota.

To verify a particular candidate, set its exact version and select its CLI. For example:

```sh
ELWOOD_CANARY_CLAUDE_VERSION=2.1.345 npm run canary -- --agent claude
```

The [extended test inventory](../tests/e2e/extended-suite.md) lists the optional real-CLI tests
and candidates for fixture replay.

The complete survey and its decision smoke checks must pass on that version before raising
`newestVerifiedVersions`. Record the version, date and run next to the constant. Both Code Mode
settings are part of Claude verification. To reproduce one reported failure, pass its case ID,
for example `npm run canary -- --case codex/plain-turn`. A single case or shard is partial evidence.

The `codex/startup-trust` case opens the API key page in a signed-out session at 40 columns
and checks that the field shows the entire dummy key supplied by its private zsh profile.
It checks that a separate high-trust launch reaches an idle composer using a private home and
an offline model catalog. That session never submits a turn. The trust survey then declines
Folder access, checks for Agent Command Center, and starts a new session in
the same workspace to check the affirmative answer.

The plain-turn cases verify that the CLI saved trust for the fresh workspace.
After the turn, Claude must show its bypass-permissions footer and Codex must
show its idle composer after resizing to 100 columns and six rows.

The `model-and-effort` cases reopen the picker after a session model switch. They check the current
model and the private home's saved defaults. Claude also changes effort after a turn in both Code Mode
settings. Both CLIs compact the same two-turn conversation and must deliver `PostCompact`. Claude
must also deliver `PreCompact`.

The Claude resume case starts in Auto Mode with the setup offer due. It checks that Escape
snoozes the offer in Claude's private configuration, that Enter submits the draft that was
visible under the offer, and that the snooze survives the resumed turn. The draft includes
a unique value that the assistant must recall after resume.

The Claude startup-trust case checks that the session name appears in the composer after trust clears.
The Codex resume case also asks for a value supplied before the restart. Both resume cases
compare Elwood’s version warning with the pinned CLI version. The initial launch uses that
version as its threshold and stays quiet. Resume uses a lower threshold and must emit one warning. The Codex tool-call case
reads a unique value from a file in its private workspace and checks the tool events and reply.

The Codex resume case begins with an 18-line startup persona. The Claude permission case
checks the same first-turn submission in a separate project, then resumes that conversation
with its saved tool restrictions. Both must see the whole persona before the first Stop.

Each case runs in a separate process. This isolates the environment changes used to pin binaries
and switch Code Mode. The real-CLI helpers allocate private CLI homes, including Codex daemon
state and Claude transcripts, and a fresh project and Elwood state directory. Each session has
its own hook socket. Codex tool commands can read the scratch workspace and required system files.
Their named permissions profile excludes CLI homes and Elwood state. Each worker checks a
readable workspace file and an unreadable private marker before its first prompt. Workers can share an installed binary and read the source login concurrently.

On Claude 2.1.329 and later, `claude/startup-trust/off` also checks project code
and MCP consent. A model probe must leave the workspace hook, plugin hook and MCP
server dormant. All three markers must still be absent while a regular session
waits for workspace trust. Trusting the same project must start all three and persist MCP
consent for the named server alone. In both Code Modes, the Claude model-and-effort
case closes the picker with Escape, checks composer clearance at 10, 9 and 8 rows,
then reopens the picker to confirm the selected model.

The Claude plain-turn case with Code Mode off checks that transcript and temp files
land in its private home. It interrupts a separate fullscreen launch and checks the
renderer and strike count when Claude restarts with the raw and scrubbed records.
The Codex startup-trust case checks the process group of the shell snapshot and
verifies that disposing a private home stops its app-server daemon and updater.

## Scheduled runs

GitHub Actions runs the canary daily at 08:17 UTC on the default branch. It resolves both versions
once, then distributes the cases across four runner shards per CLI. Each shard runs its cases in
parallel. A failed case reports its ID and the missing observation when known, or the stage that failed.
Installation failures identify the failed operation. An unsuccessful or interrupted run sends the
resolved versions and run link to `#eng-alerts`. If version lookup fails, the alert identifies the unavailable version.

Add these three repository secrets under **Settings → Secrets and variables → Actions**. A run
with missing secrets lists their names in the preparation job and skips verification.

| Repository secret | How to create it |
| --- | --- |
| `ELWOOD_CANARY_CLAUDE_TOKEN` | Run `claude setup-token` with the canary's Claude account, finish browser sign-in and save the resulting long-lived token. [Claude Code authentication](https://code.claude.com/docs/en/authentication) |
| `ELWOOD_CANARY_CODEX_AUTH_JSON` | Create an OpenAI API project key with access to the survey's models. In a fresh temporary `CODEX_HOME`, run `codex -c 'cli_auth_credentials_store="file"' login --with-api-key`, supplying the key on stdin. Store that directory's complete `auth.json` as the secret. An API-key login can be copied to all workers without competing for an OAuth refresh. [Codex authentication](https://developers.openai.com/codex/auth) |
| `ELWOOD_CANARY_SLACK_WEBHOOK` | In the Slack app's settings, enable Incoming Webhooks, choose **Add New Webhook to Workspace**, select **#eng-alerts** and authorize. Store the resulting channel-specific URL. [Slack incoming webhooks](https://api.slack.com/messaging/webhooks) |

For a local run, the existing real-CLI helpers use your local logins. The hosted run supplies the
Claude token only on Claude shards and seeds each Codex shard from its credential file. The Slack
webhook is available only to the hosted notification step.
