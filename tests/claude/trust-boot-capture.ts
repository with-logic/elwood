import { readFileSync } from "node:fs";

type Chunk = { readonly atMs: number; readonly data: string };

function isChunk(value: unknown): value is Chunk {
  return (
    typeof value === "object" &&
    value !== null &&
    "atMs" in value &&
    typeof value.atMs === "number" &&
    "data" in value &&
    typeof value.data === "string"
  );
}

export function loadTrustBootCapture(): readonly Chunk[] {
  const fixture = new URL(
    "../fixtures/claude-2.1.310/trust-slow-boot/folder-trust-to-composer.json",
    import.meta.url,
  );
  const parsed: unknown = JSON.parse(readFileSync(fixture, "utf8"));
  if (!(Array.isArray(parsed) && parsed.every(isChunk)))
    throw new Error("the capture fixture must be an array of { atMs, data } chunks");
  return parsed;
}
