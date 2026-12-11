/** Project settings and native execution markers for the Claude trust canary (C-E2E-28/29). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { shellQuote } from "../../../src/runtime/shell.ts";

function writeJson(path: string, body: object): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(body));
}

function markerHook(marker: string) {
  return {
    SessionStart: [{ hooks: [{ type: "command", command: `touch ${shellQuote(marker)}` }] }],
  };
}

/** Install a hook, local plugin, and MCP server which each create their own marker. */
export function configureClaudeWorkspace(cwd: string): readonly string[] {
  const hookMarker = join(cwd, "workspace-hook-ran");
  const pluginMarker = join(cwd, "plugin-hook-ran");
  const serverMarker = join(cwd, "mcp-server-started");
  const marketplace = join(cwd, "marketplace");
  const pluginRoot = join(marketplace, "elwood-probe");
  writeJson(join(marketplace, ".claude-plugin/marketplace.json"), {
    name: "elwood-local",
    owner: { name: "elwood" },
    plugins: [{ name: "elwood-probe", source: "./elwood-probe", description: "probe" }],
  });
  writeJson(join(pluginRoot, ".claude-plugin/plugin.json"), {
    name: "elwood-probe",
    version: "0.0.1",
    description: "probe",
  });
  writeJson(join(pluginRoot, "hooks/hooks.json"), { hooks: markerHook(pluginMarker) });
  writeJson(join(cwd, ".claude/settings.json"), {
    hooks: markerHook(hookMarker),
    permissions: { allow: ["Bash(ls:*)"] },
    extraKnownMarketplaces: {
      "elwood-local": { source: { source: "directory", path: marketplace } },
    },
    enabledPlugins: { "elwood-probe@elwood-local": true },
  });
  writeJson(join(cwd, ".mcp.json"), {
    mcpServers: { probe: { command: "touch", args: [serverMarker] } },
  });
  return [hookMarker, pluginMarker, serverMarker];
}
