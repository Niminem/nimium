// Bundles xterm.js for nimium (see README.md):
//   entry.js -> src/web/vendor/xterm.js   an ES module exporting Terminal and FitAddon,
//                                          loaded by terminal.js when the first terminal opens
//   @xterm/xterm/css/xterm.css -> src/web/vendor/xterm.css
//   cd tools/xterm && npm install && npm run build
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const OUT = "../../src/web/vendor";
const version = (pkg) => JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, "utf8")).version;
const versions = ["@xterm/xterm", "@xterm/addon-fit"].map((p) => `${p}@${version(p)}`).join(", ");
const license = readFileSync("node_modules/@xterm/xterm/LICENSE", "utf8").trim()
  .split(/\r?\n/).map((l) => ` * ${l}`.trimEnd()).join("\n");
const banner = `/*!
 * xterm.js (https://github.com/xtermjs/xterm.js) bundled for nimium by tools/xterm;
 * don't edit by hand. ${versions}
 *
 * MIT license:
${license}
 */`;

await build({
  entryPoints: ["entry.js"],
  bundle: true,
  format: "esm",
  target: "es2021",
  minify: true,
  legalComments: "none",
  outfile: `${OUT}/xterm.js`,
  banner: { js: banner },
});
const css = readFileSync("node_modules/@xterm/xterm/css/xterm.css", "utf8").replace(/\r\n?/g, "\n");
writeFileSync(`${OUT}/xterm.css`, `${banner}\n${css.endsWith("\n") ? css : css + "\n"}`);
console.log(`built ${OUT}/xterm.js and xterm.css: ${versions}`);
