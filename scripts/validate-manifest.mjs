import forgeManifest from "@forge/manifest";

const { FullValidationProcessor } = forgeManifest;
const processor = new FullValidationProcessor({});
const result = await processor.process("manifest.yml");

const errors = result?.errors ?? [];
const warnings = result?.warnings ?? [];

console.log(
  "Forge Manifest FullValidationProcessor: success=" +
    Boolean(result?.success) +
    ", errors=" +
    errors.length +
    ", warnings=" +
    warnings.length
);

for (const w of warnings) {
  console.warn("WARN:", w.message, w.line ? "(line " + w.line + ")" : "");
}
if (!result?.success || errors.length > 0) {
  for (const e of errors) {
    console.error("ERR:", e.message, e.line ? "(line " + e.line + ")" : "");
  }
  process.exit(1);
}
