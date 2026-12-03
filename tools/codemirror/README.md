# CodeMirror bundles

CodeMirror 6, bundled into two ES modules with esbuild. Both are committed,
so running Nimium never needs npm.

| Bundle | Entry | Size | Loaded |
|---|---|---|---|
| `src/web/vendor/codemirror.js` | `entry.js` | 436 KB | with the page |
| `src/web/vendor/codemirror-langs.js` | `langs.js` | 477 KB | by `src/web/languages.js`, the first time a tab or a Markdown code block needs a language besides Nim |

The core bundle includes `@codemirror/merge` (its unified merge view,
for reviewing Claude's edits in editor.js; 21 KB).

The language bundle holds JavaScript / TypeScript (JSX, TSX), Python,
JSON, CSS, HTML, Markdown, YAML, C / C++, Rust and XML from the official
`@codemirror/lang-*` packages, and Shell, TOML and WebAssembly text from
`@codemirror/legacy-modes`. The grammars make up most of it (C++ 101 KB,
Rust 81 KB, JavaScript 76 KB). It exports only Language objects; which
files and code fences use which one is `LANGS` in `src/web/languages.js`.

The two bundles share one copy of the packages both need
(`@codemirror/state`, `view`, `language`, `autocomplete`, `@lezer/common`,
`@lezer/highlight`; two copies of `@codemirror/state` break CodeMirror):
the language bundle imports them from `./codemirror.js`. `build.mjs`
builds `langs.js` once to see which names it uses and adds exactly those
to the core's exports, so neither list is kept by hand. The two files must
come from the same build.

To change what either exports or update CodeMirror:

```sh
cd tools/codemirror
npm install
npm run build
```

To add a language: install its package (`npm install --save-dev
@codemirror/lang-<name>`, or a mode from `@codemirror/legacy-modes`
through `StreamLanguage.define`), export its Language from `langs.js`,
rebuild, and add an entry to `LANGS` in `src/web/languages.js`. New
highlight tags may need a row in its `SYNTAX` table (a `syn-*` class in
`style.css`).

Commit `package.json`, `package-lock.json`, and both rebuilt bundles;
`node_modules/` is ignored.
