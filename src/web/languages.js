// languages.js - which language colors a file or a Markdown code block, and
// the colors, the same for the editor (editor.js) and the Markdown preview
// (markdown.js).
//
// LANGS maps file names, extensions and code fence names (the first word of
// the info string, lowercased) to a language. Nim (nim-mode.js) is always
// here. The others come from vendor/codemirror-langs.js (477 KB; built by
// tools/codemirror from its langs.js: CodeMirror's lang-* packages, and
// CodeMirror 5's modes for Shell, TOML and WebAssembly text), imported the
// first time a tab or a code block needs one of them; until it arrives the
// text shows plain, then colors. Only the Language objects are used (colors,
// indentation, folding, comment tokens), never a package's completions or
// keymaps. A file or fence not in LANGS stays plain text, never Nim colored
// (text, console, mermaid, no info string, ...). GDScript is colored as
// Python, as it is (decided 2026-11-30). Markdown tabs color their fenced
// code by the same table.
//
// One highlighter for both sides: `highlighter` gives each token a `syn-*`
// class (SYNTAX; style.css colors them from the `--syn-*` variables), so a
// code block in the preview looks like the same code in a tab. The editor
// uses it through `syntaxHighlighting`; `colorCode` runs a language's parser
// over a block's text and `highlightTree`.

import { tags as t, tagHighlighter, highlightTree } from "./vendor/codemirror.js";
import { nimLanguage } from "./nim-mode.js";

// [tags, class]: a token gets the class of its most specific tag here
// (`t.function(t.propertyName)` before `t.propertyName`).
const SYNTAX = [
  [[t.keyword, t.self, t.modifier, t.tagName], "syn-kw"],
  [t.operatorKeyword, "syn-opkw"],
  [t.comment, "syn-comment"],
  [[t.docComment, t.quote], "syn-doc"],
  [[t.string, t.character, t.attributeValue], "syn-string"],
  [[t.special(t.string), t.regexp, t.monospace], "syn-raw"],
  [t.escape, "syn-escape"],
  [[t.number, t.bool, t.null, t.atom, t.unit, t.color], "syn-number"],
  [[t.meta, t.processingInstruction, t.macroName, t.annotation, t.documentMeta], "syn-pragma"],
  [[t.typeName, t.className, t.namespace], "syn-type"],
  [[t.definition(t.variableName), t.function(t.variableName), t.special(t.variableName),
    t.function(t.propertyName), t.definition(t.propertyName), t.labelName, t.link], "syn-fn"],
  [[t.propertyName, t.attributeName], "syn-prop"],
  [[t.operator, t.definitionOperator], "syn-op"],
  [t.punctuation, "syn-punct"],
  [t.heading, "syn-heading"],
  [t.strong, "syn-strong"],
  [t.emphasis, "syn-em"],
  [t.strikethrough, "syn-strike"],
  [t.url, "syn-url"],
];

export const highlighter = tagHighlighter(SYNTAX.map(([tag, cls]) => ({ tag, class: cls })));

// name: for the status bar. get(m): the language from the bundle's module,
// or `language` for one that is always here.
const LANGS = [
  { name: "Nim", exts: ["nim", "nims", "nimble"], fences: ["nim", "nims", "nimble"], language: nimLanguage },
  { name: "JavaScript", exts: ["js", "mjs", "cjs"], fences: ["js", "javascript", "mjs", "cjs", "node"], get: (m) => m.javascriptLanguage },
  { name: "JavaScript JSX", exts: ["jsx"], fences: ["jsx"], get: (m) => m.jsxLanguage },
  { name: "TypeScript", exts: ["ts", "mts", "cts"], fences: ["ts", "typescript", "mts", "cts"], get: (m) => m.typescriptLanguage },
  { name: "TypeScript JSX", exts: ["tsx"], fences: ["tsx"], get: (m) => m.tsxLanguage },
  { name: "Python", exts: ["py", "pyw", "pyi"], fences: ["py", "python", "python3", "py3", "pyi"], get: (m) => m.pythonLanguage },
  { name: "GDScript", exts: ["gd"], fences: ["gdscript", "gd"], get: (m) => m.pythonLanguage },
  { name: "JSON", exts: ["json", "jsonc"], fences: ["json", "jsonc"], get: (m) => m.jsonLanguage },
  { name: "CSS", exts: ["css"], fences: ["css"], get: (m) => m.cssLanguage },
  { name: "HTML", exts: ["html", "htm"], fences: ["html", "htm"], get: (m) => m.htmlLanguage },
  { name: "Markdown", exts: ["md", "markdown"], fences: ["md", "markdown"], get: (m) => markdownLanguage(m) },
  {
    name: "Shell", exts: ["sh", "bash", "zsh"], fences: ["sh", "bash", "shell", "zsh", "shellscript"],
    names: [".bashrc", ".bash_profile", ".bash_aliases", ".bash_logout", ".profile", ".zshrc", ".zprofile", ".zshenv"],
    get: (m) => m.shellLanguage,
  },
  { name: "YAML", exts: ["yaml", "yml"], fences: ["yaml", "yml"], get: (m) => m.yamlLanguage },
  { name: "TOML", exts: ["toml"], fences: ["toml"], get: (m) => m.tomlLanguage },
  { name: "C", exts: ["c", "h"], fences: ["c", "h"], get: (m) => m.cppLanguage },
  {
    name: "C++", exts: ["cpp", "cc", "cxx", "c++", "hpp", "hh", "hxx", "h++", "ipp", "inl"],
    fences: ["cpp", "c++", "cxx", "cc", "hpp"], get: (m) => m.cppLanguage,
  },
  { name: "Rust", exts: ["rs"], fences: ["rust", "rs"], get: (m) => m.rustLanguage },
  { name: "WebAssembly text", exts: ["wat", "wast"], fences: ["wat", "wast", "wasm"], get: (m) => m.wastLanguage },
  {
    name: "XML", exts: ["xml", "xsd", "xsl", "xslt", "xhtml", "plist", "xaml", "rss", "atom"],
    fences: ["xml", "xsd", "xsl", "xslt", "xhtml", "plist"], get: (m) => m.xmlLanguage,
  },
  { name: "SVG", exts: ["svg"], fences: ["svg"], get: (m) => m.xmlLanguage },
];

const byName = new Map(), byExt = new Map(), byFence = new Map();
for (const lang of LANGS) {
  for (const n of lang.names ?? []) byName.set(n, lang);
  for (const e of lang.exts) byExt.set(e, lang);
  for (const f of lang.fences) byFence.set(f, lang);
}

// The language for a file path, or null (plain text).
export function languageForPath(path) {
  const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return byName.get(base) ?? (dot > 0 ? byExt.get(base.slice(dot + 1).toLowerCase()) : null) ?? null;
}

// The language for a code fence's info string ("python", "ts title=x"), or null.
export function languageForFence(info) {
  const word = (info || "").trim().split(/\s+/)[0].toLowerCase();
  return byFence.get(word) ?? null;
}

let bundle = null;       // vendor/codemirror-langs.js, once loaded
let bundleLoad = null;   // the import, while it runs

// The CodeMirror Language for `lang` if it is ready, else null.
export function loadedLanguage(lang) {
  return lang.language ?? (bundle ? lang.get(bundle) : null);
}

// The CodeMirror Language for `lang`, loading the bundle first if needed;
// null if the bundle can't be loaded (tried again next time).
export async function loadLanguage(lang) {
  const ready = loadedLanguage(lang);
  if (ready) return ready;
  bundleLoad ??= import("./vendor/codemirror-langs.js")
    .then((m) => { bundle = m; })
    .catch((e) => { console.warn("Languages not loaded:", e); bundleLoad = null; });
  await bundleLoad;
  return loadedLanguage(lang);
}

// Markdown, with its fenced code colored by this table (no keymap, no tag
// completion: only the language is used).
let markdownLang = null;
function markdownLanguage(m) {
  markdownLang ??= m.markdown({
    base: m.markdownLanguage,
    codeLanguages: (info) => {
      const lang = languageForFence(info);
      return lang ? loadedLanguage(lang) : null;
    },
    addKeymap: false,
    completeHTMLTags: false,
  }).language;
  return markdownLang;
}

// Fills `codeEl` with a Markdown code block's text, colored when the fence
// names a language in LANGS. A language that isn't loaded yet colors the
// same element a moment later (same text, so nothing moves).
export function colorCode(codeEl, info, text) {
  codeEl.textContent = text;
  const lang = languageForFence(info);
  if (!lang) return;
  const ready = loadedLanguage(lang);
  if (ready) { colorInto(codeEl, ready, text); return; }
  loadLanguage(lang).then((language) => {
    if (language && codeEl.textContent === text) colorInto(codeEl, language, text);
  });
}

function colorInto(codeEl, language, text) {
  let tree;
  try { tree = language.parser.parse(text); } catch (e) { console.warn("Code block not colored:", e); return; }
  const frag = document.createDocumentFragment();
  let pos = 0;
  highlightTree(tree, highlighter, (from, to, cls) => {
    if (from > pos) frag.append(text.slice(pos, from));
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = text.slice(from, to);
    frag.append(span);
    pos = to;
  });
  if (pos < text.length) frag.append(text.slice(pos));
  codeEl.replaceChildren(frag);
}
