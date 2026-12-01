// The languages Nimium colors besides Nim, bundled into
// src/web/vendor/codemirror-langs.js, which src/web/languages.js loads the
// first time a tab or a Markdown code block needs one. Only the Language
// objects (highlighting, indentation, folding, comment tokens): no
// completion sources, no keymaps (completion is nimsuggest's, on Ctrl+Space
// only). The packages this shares with the core bundle (@codemirror/state,
// view, language, autocomplete, @lezer/common, @lezer/highlight) are not in
// it: build.mjs points them at ./codemirror.js, so both bundles use one copy
// (two copies of @codemirror/state break CodeMirror).
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { wast } from "@codemirror/legacy-modes/mode/wast";

export {
  javascriptLanguage, typescriptLanguage, jsxLanguage, tsxLanguage,
} from "@codemirror/lang-javascript";
export { pythonLanguage } from "@codemirror/lang-python";
export { jsonLanguage } from "@codemirror/lang-json";
export { cssLanguage } from "@codemirror/lang-css";
export { htmlLanguage } from "@codemirror/lang-html";
// markdown() is a builder: languages.js makes the language with its own code
// block languages (and no keymap).
export { markdown, markdownLanguage } from "@codemirror/lang-markdown";
export { yamlLanguage } from "@codemirror/lang-yaml";
export { cppLanguage } from "@codemirror/lang-cpp";
export { rustLanguage } from "@codemirror/lang-rust";
export { xmlLanguage } from "@codemirror/lang-xml";

// No official package: CodeMirror 5's modes through StreamLanguage.
export const shellLanguage = StreamLanguage.define(shell);
export const tomlLanguage = StreamLanguage.define(toml);
export const wastLanguage = StreamLanguage.define(wast);
