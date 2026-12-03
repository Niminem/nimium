// The parts of CodeMirror 6 that Nimium's page uses, re-exported from one
// module. Add an export here and rebuild (see README.md) to use more.
// build.mjs adds what the language bundle (langs.js) needs from the core.
export {
  EditorState, EditorSelection, Compartment, StateEffect, StateField, Prec, Text,
} from "@codemirror/state";
export {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  highlightSpecialChars, drawSelection, dropCursor, rectangularSelection,
  crosshairCursor, ViewPlugin, Decoration, showPanel,
} from "@codemirror/view";
export {
  defaultKeymap, history, historyKeymap, indentWithTab, undo, redo,
} from "@codemirror/commands";
export {
  StreamLanguage, HighlightStyle, syntaxHighlighting, indentOnInput, indentUnit,
  bracketMatching, foldGutter, foldKeymap, LanguageSupport,
} from "@codemirror/language";
export {
  searchKeymap, highlightSelectionMatches, search, openSearchPanel, closeSearchPanel,
  SearchQuery, getSearchQuery, setSearchQuery, findNext, findPrevious, selectMatches,
  replaceNext, replaceAll,
} from "@codemirror/search";
export {
  closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap, acceptCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
export {
  setDiagnostics, lintGutter, forEachDiagnostic,
} from "@codemirror/lint";
export { tags, Tag, tagHighlighter, highlightTree } from "@lezer/highlight";
export {
  unifiedMergeView, acceptChunk, rejectChunk, getChunks, getOriginalDoc, originalDocChangeEffect,
  updateOriginalDoc, goToNextChunk, goToPreviousChunk,
} from "@codemirror/merge";
