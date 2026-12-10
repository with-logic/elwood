/** Codex workspace trust matchers for a launch folder or Git root, and reading their target (PRD §5.5). */
import {
  type CodexWorkspaceTrustMatcher,
  createCodexWorkspaceTrustMatcher,
} from "../../src/codex/workspace-trust/target.ts";

export type RowFits = Parameters<CodexWorkspaceTrustMatcher>[1];

export function folder(...launchDirectoryPaths: string[]) {
  return createCodexWorkspaceTrustMatcher({
    launchDirectoryPaths,
    targets: launchDirectoryPaths.map((targetPath) => ({
      target: { targetPath, targetScope: "folder" },
      requiresRepositoryNote: false,
    })),
  });
}

export function repository(
  launchDirectoryPaths: readonly string[],
  repo: string,
  requiresRepositoryNote = false,
) {
  return createCodexWorkspaceTrustMatcher({
    launchDirectoryPaths,
    targets: [{ target: { targetPath: repo, targetScope: "repository" }, requiresRepositoryNote }],
  });
}

export function read(
  resolve: CodexWorkspaceTrustMatcher,
  text: string,
  rowFits: RowFits = () => true,
) {
  return resolve({ lines: text.split("\n") }, rowFits)?.target;
}
