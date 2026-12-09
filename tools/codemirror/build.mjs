// Bundles CodeMirror for nimium (see README.md):
//   entry.js -> src/web/vendor/codemirror.js        the core, loaded with the page
//   langs.js -> src/web/vendor/codemirror-langs.js  the languages besides Nim, loaded
//                                                   when a tab or code block needs one
// The language bundle doesn't carry its own copy of the packages it shares
// with the core (SHARED): its imports of them point at ./codemirror.js, and
// the core exports every name they use, worked out here from a first build
// of langs.js, so neither list is kept by hand.
//   cd tools/codemirror && npm install && npm run build
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const SHARED = [
  "@codemirror/state", "@codemirror/view", "@codemirror/language", "@codemirror/autocomplete",
  "@lezer/common", "@lezer/highlight",
];
const OUT = "../../src/web/vendor";

const version = (pkg) => JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, "utf8")).version;
const versions = (pkgs) => pkgs.map((p) => `${p}@${version(p)}`).join(", ");
const common = { bundle: true, format: "esm", target: "es2020" };

// The MIT notice at the top of both bundles: @codemirror/state's LICENSE,
// with one copyright line for every package bundled (@codemirror/*, @lezer/*,
// style-mod, w3c-keyname, crelt, @marijn/find-cluster-break); their own
// lines differ only in their years (and @lezer/json's second author).
const license = readFileSync("node_modules/@codemirror/state/LICENSE", "utf8").trim()
  .replace(/^Copyright .*$/m, "Copyright (C) 2016-2024 by Marijn Haverbeke <marijn@haverbeke.berlin> and others")
  .split(/\r?\n/).map((l) => ` * ${l}`.trimEnd()).join("\n");
if (!license.includes("Permission is hereby granted")) throw new Error("@codemirror/state's LICENSE isn't MIT");
const banner = (title, pkgs) => `/*!
 * ${title}
 * ${versions(pkgs)}
 *
${license}
 */`;

// 1. Which names the languages import from the shared packages.
const probe = await build({ ...common, entryPoints: ["langs.js"], external: SHARED, write: false });
const probeText = probe.outputFiles[0].text;
const needed = new Map();   // package -> Set of names
for (const m of probeText.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?$/gm)) {
  const names = needed.get(m[2]) ?? new Set();
  for (const part of m[1].split(",")) if (part.trim()) names.add(part.trim().split(/\s+as\s+/)[0]);
  needed.set(m[2], names);
}
const leftover = probeText.match(/^import\s+(?!\{).*$/m) || probeText.match(/\bimport\s*\(/);
if (leftover) throw new Error(`langs.js: an import build.mjs can't follow: ${leftover[0]}`);
const owner = new Map();    // name -> package; one flat namespace in the core
for (const [pkg, names] of needed) {
  if (!SHARED.includes(pkg)) throw new Error(`langs.js imports ${pkg}, which isn't bundled`);
  for (const n of names) {
    if (owner.has(n) && owner.get(n) !== pkg) throw new Error(`${n} is in both ${owner.get(n)} and ${pkg}`);
    owner.set(n, pkg);
  }
}

// 2. The core: entry.js plus those names.
const coreSource = [
  'export * from "./entry.js";',
  ...[...needed].map(([pkg, names]) => `export { ${[...names].sort().join(", ")} } from "${pkg}";`),
].join("\n");
const corePkgs = ["@codemirror/state", "@codemirror/view", "@codemirror/commands", "@codemirror/language",
  "@codemirror/search", "@codemirror/autocomplete", "@codemirror/lint", "@codemirror/merge"];
await build({
  ...common,
  stdin: { contents: coreSource, resolveDir: ".", sourcefile: "core.js" },
  minify: true,
  legalComments: "eof",
  outfile: `${OUT}/codemirror.js`,
  banner: { js: banner("CodeMirror 6 (https://codemirror.net) bundled for nimium by tools/codemirror.", corePkgs) },
});

// 3. The languages, importing the shared packages from the core.
const langPkgs = ["@codemirror/lang-javascript", "@codemirror/lang-python", "@codemirror/lang-json",
  "@codemirror/lang-css", "@codemirror/lang-html", "@codemirror/lang-markdown", "@codemirror/lang-yaml",
  "@codemirror/lang-cpp", "@codemirror/lang-rust", "@codemirror/lang-xml", "@codemirror/legacy-modes"];
const shared = new RegExp(`^(?:${SHARED.map((p) => p.replace(/[/]/g, "\\/")).join("|")})$`);
await build({
  ...common,
  entryPoints: ["langs.js"],
  minify: true,
  legalComments: "eof",
  outfile: `${OUT}/codemirror-langs.js`,
  plugins: [{
    name: "use-the-core",
    setup(b) { b.onResolve({ filter: shared }, () => ({ path: "./codemirror.js", external: true })); },
  }],
  banner: { js: banner("CodeMirror 6 languages (https://codemirror.net) bundled for nimium by tools/codemirror;\n * needs ./codemirror.js from the same build.", langPkgs) },
});
console.log(`built ${OUT}/codemirror.js: ${versions(corePkgs)}`);
console.log(`built ${OUT}/codemirror-langs.js: ${versions(langPkgs)}`);
console.log(`the core exports for it: ${[...owner.keys()].sort().join(", ")}`);
