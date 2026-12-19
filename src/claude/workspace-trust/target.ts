/** Capture and revalidate the physical scope associated with a checked Claude launch (PRD §5.1). */
import { lstatSync, statSync } from "node:fs";
import { lstat, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { type DirectoryIdentity, sameDirectoryIdentity } from "../../core/directory-identity.ts";
import { boundedTrustEvidence } from "../../core/trust/evidence-deadline.ts";
import { canonicalTrustPath } from "../../core/trust/git-paths.ts";
import type { CheckedLaunchDirectory } from "../../runtime/session/launch-directory.ts";
import { claudeRepositoryTarget, nearestGitMarker } from "./repository.ts";

type ClaudeWorkspaceTrustScope = {
  readonly physicalLaunchPath: string;
  readonly targetPath: string;
  readonly targetScope: "folder" | "repository";
};
export type ClaudeLaunchTrustEvidence = {
  /** Launch-time scope. Revalidate with isCurrent before exposing or using it. */
  readonly scope: ClaudeWorkspaceTrustScope;
  /**
   * A completed check that cannot verify the captured scope revokes it for this launch.
   * A canceled check returns false and preserves the capture for a later check.
   */
  readonly isCurrent: (signal?: AbortSignal) => Promise<boolean>;
  /** Recheck both captured directories immediately before a synchronous trust write. */
  readonly sameDirectories: () => boolean;
};

/**
 * Capture the launch and target identities. The caller controls cancellation
 * through the signal. Startup uses captureClaudeStartupTrustEvidence to bound the wait.
 */
export async function captureClaudeLaunchTrustEvidence(
  directory: CheckedLaunchDirectory,
  signal?: AbortSignal,
): Promise<ClaudeLaunchTrustEvidence | undefined> {
  const captured = await verifyWorkspaceTarget(directory, signal);
  if (!captured) return undefined;
  const { scope, key, targetIdentity } = captured;
  let current = true;
  return {
    scope,
    sameDirectories: () => {
      try {
        const launch = statSync(scope.physicalLaunchPath, { bigint: true });
        const target = lstatSync(scope.targetPath, { bigint: true });
        return (
          current &&
          !!directory.identity &&
          launch.isDirectory() &&
          target.isDirectory() &&
          sameDirectoryIdentity(launch, directory.identity) &&
          sameDirectoryIdentity(target, targetIdentity)
        );
      } catch {
        return false;
      }
    },
    isCurrent: async (signal) => {
      if (!current) return false;
      const verified = await verifyWorkspaceTarget(directory, signal);
      if (signal?.aborted) return false;
      if (verified?.key !== key || !sameDirectoryIdentity(verified.targetIdentity, targetIdentity))
        current = false;
      return current;
    },
  };
}

/** Capture within the startup deadline. Expiry cancels the capture and yields undefined. */
export function captureClaudeStartupTrustEvidence(directory: CheckedLaunchDirectory) {
  return boundedTrustEvidence((signal) => captureClaudeLaunchTrustEvidence(directory, signal));
}

async function verifyWorkspaceTarget(
  { cwd, identity: launchIdentity }: CheckedLaunchDirectory,
  signal: AbortSignal | undefined,
) {
  if (!launchIdentity) return undefined;
  try {
    if (!(await isLaunchDirectory(cwd, launchIdentity, signal))) return undefined;
    const scope = await resolveClaudeWorkspaceTrustTarget(cwd, signal);
    if (!scope) return undefined;
    signal?.throwIfAborted();
    const targetIdentity = await lstat(scope.targetPath, { bigint: true });
    if (!targetIdentity.isDirectory()) return undefined;
    if (!(await isLaunchDirectory(scope.physicalLaunchPath, launchIdentity, signal)))
      return undefined;
    if (scope.physicalLaunchPath !== cwd && !(await isLaunchDirectory(cwd, launchIdentity, signal)))
      return undefined;
    signal?.throwIfAborted();
    const key = [scope.physicalLaunchPath, scope.targetPath, scope.targetScope].join("\0");
    return { scope, key, targetIdentity };
  } catch {
    return undefined;
  }
}

async function isLaunchDirectory(
  path: string,
  identity: DirectoryIdentity,
  signal: AbortSignal | undefined,
) {
  signal?.throwIfAborted();
  const current = await stat(path, { bigint: true });
  return current.isDirectory() && sameDirectoryIdentity(current, identity);
}

/** Determine the directory Claude would trust from its workspace path and current Git metadata. */
export async function resolveClaudeWorkspaceTrustTarget(
  launchCwd: string,
  signal?: AbortSignal,
): Promise<ClaudeWorkspaceTrustScope | undefined> {
  if (!isAbsolute(launchCwd)) return undefined;
  try {
    const physicalLaunchPath = await canonicalTrustPath(launchCwd, signal);
    signal?.throwIfAborted();
    if (!(await lstat(physicalLaunchPath)).isDirectory()) return undefined;
    const marker = await nearestGitMarker(physicalLaunchPath, signal);
    if (!marker)
      return { physicalLaunchPath, targetPath: physicalLaunchPath, targetScope: "folder" };
    const uid = process.getuid?.();
    const gid = process.getgid?.();
    if (uid === undefined || gid === undefined) return undefined;
    const user = { uid, gid };
    const targetPath = await claudeRepositoryTarget(marker, user, signal);
    return targetPath === undefined
      ? undefined
      : { physicalLaunchPath, targetPath, targetScope: "repository" };
  } catch {
    // Inaccessible, disappearing, or unsupported Git metadata cannot attest a trust target.
    return undefined;
  }
}
