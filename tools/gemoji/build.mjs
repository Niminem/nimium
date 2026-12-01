// Builds src/web/vendor/gemoji.js, the `:name:` -> emoji map for the Markdown
// preview (markdown.js), from github/gemoji's db/emoji.json and LICENSE.
// See README.md here.
//
//   node tools/gemoji/build.mjs <emoji.json> <LICENSE> <commit>

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [jsonPath, licensePath, commit] = process.argv.slice(2);
if (!jsonPath || !licensePath || !commit) {
  console.error("usage: node tools/gemoji/build.mjs <emoji.json> <LICENSE> <commit>");
  process.exit(1);
}

const entries = JSON.parse(readFileSync(jsonPath, "utf8"));
const map = {};
for (const e of entries) {
  if (typeof e.emoji !== "string" || !Array.isArray(e.aliases)) continue;
  for (const alias of e.aliases) {
    if (/^[a-z0-9_+-]+$/.test(alias) && !(alias in map)) map[alias] = e.emoji;
  }
}

const license = readFileSync(licensePath, "utf8").trim().split(/\r?\n/).map((l) => `// ${l}`.trimEnd()).join("\n");
const names = Object.keys(map).sort();
const body = names.map((k) => `${JSON.stringify(k)}:${JSON.stringify(map[k])}`).join(",\n");
const out = `// GitHub's emoji shortcodes (\`:rocket:\` -> 🚀): every alias in github/gemoji's
// db/emoji.json at ${commit}, ${names.length} names.
// Made by tools/gemoji/build.mjs; don't edit by hand. Loaded by markdown.js
// only when a preview has a \`:name:\` in it.
//
// gemoji (https://github.com/github/gemoji), MIT license:
${license}

export default {
${body},
};
`;
const target = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "web", "vendor", "gemoji.js");
writeFileSync(target, out);
console.log(`${names.length} names -> ${target}`);
