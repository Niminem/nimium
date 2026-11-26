// Bundles entry.js into src/web/vendor/codemirror.js (one ES module).
//   cd tools/codemirror && npm install && npm run build
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const pkgs = ["state", "view", "commands", "language", "search", "autocomplete", "lint"];
const versions = pkgs.map((p) => {
  const v = JSON.parse(readFileSync(`node_modules/@codemirror/${p}/package.json`, "utf8")).version;
  return `@codemirror/${p}@${v}`;
}).join(", ");

await build({
  entryPoints: ["entry.js"],
  bundle: true,
  format: "esm",
  minify: true,
  target: "es2020",
  legalComments: "eof",
  outfile: "../../src/web/vendor/codemirror.js",
  banner: { js: `// CodeMirror 6 (MIT, https://codemirror.net) bundled for nimium by tools/codemirror.\n// ${versions}` },
});
console.log("built src/web/vendor/codemirror.js:", versions);
