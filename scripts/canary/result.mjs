/** Require one executed test per PRD §12 canary worker. A skipped or empty batch cannot pass. */
// biome-ignore lint/style/noDefaultExport: Node loads test reporters from the module's default export.
export default async function report(events) {
  let ran = false;
  for await (const { type, data } of events) {
    if (type === "test:summary" && data.file) ran = data.success && data.counts.passed === 1;
  }
  if (!ran) process.exitCode = 1;
}
