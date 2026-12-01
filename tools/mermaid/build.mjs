// Builds src/web/vendor/mermaid.js, Mermaid's browser build with its license
// on top, for the diagrams in the Markdown preview (diagrams.js). See
// README.md here.
//
//   node tools/mermaid/build.mjs <mermaid.min.js> <LICENSE> <version>

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [jsPath, licensePath, version] = process.argv.slice(2);
if (!jsPath || !licensePath || !version) {
  console.error("usage: node tools/mermaid/build.mjs <mermaid.min.js> <LICENSE> <version>");
  process.exit(1);
}

const js = readFileSync(jsPath, "utf8").replace(/\r\n?/g, "\n");
// diagrams.js runs the file as a classic script inside its sandbox, where
// this line leaves `mermaid` as a global.
if (!js.includes(`globalThis["mermaid"]`)) {
  console.error("not Mermaid's IIFE build (dist/mermaid.min.js): no global `mermaid`");
  process.exit(1);
}

const license = readFileSync(licensePath, "utf8").trim().split(/\r?\n/).map((l) => ` * ${l}`.trimEnd()).join("\n");
const out = `/*!
 * Mermaid ${version} (https://github.com/mermaid-js/mermaid), dist/mermaid.min.js.
 * Made by tools/mermaid/build.mjs; don't edit by hand. diagrams.js loads it
 * into its sandboxed frame only when a preview has a mermaid block.
 *
 * MIT license:
${license}
 */
${js.endsWith("\n") ? js : js + "\n"}`;

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
writeFileSync(join(root, "src", "web", "vendor", "mermaid.js"), out);
console.log(`wrote src/web/vendor/mermaid.js (Mermaid ${version}, ${out.length} chars)`);
