// nim-mode.js - Nim syntax highlighting as a CodeMirror StreamLanguage.
//
// Follows the Nim lexer (compiler/lexer.nim) closely enough for highlighting:
//   # line comments, ## doc comments, nested #[ ]# and ##[ ]## block comments
//   "..." strings with escapes, """...""" triple strings, r"..." raw strings,
//   generalized raw literals (fmt"...", sql"""..."""), 'c' char literals,
//   {. .} pragmas, `backtick` identifiers, numbers with bases, underscores and
//   type suffixes ('u8, 'f32, 'big), operators.
// Block comments and triple strings span lines; the tokenizer state carries
// them (and pragmas) across lines. All state fields are primitives, so the
// default copyState is enough.

import { StreamLanguage } from "./vendor/codemirror.js";

const words = (s) => new Set(s.split(/\s+/).filter(Boolean));

const controlKeywords = words(`
  if elif else when case while for break continue return yield raise try except
  finally defer block do`);
const definitionKeywords = words(`
  proc func method iterator macro template converter type const let var using
  object tuple enum concept distinct ref ptr`);
const operatorKeywords = words(`
  and or not xor shl shr div mod in notin is isnot of as from`);
const otherKeywords = words(`
  addr asm bind cast discard end export import include interface mixin nil out
  static`);
const routineKeywords = words(`proc func method iterator macro template converter`);
const builtinTypes = words(`
  int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float float32
  float64 char string cstring bool byte seq array openArray openarray set
  varargs range void auto any untyped typed typedesc pointer Natural Positive
  sink lent owned SomeInteger SomeFloat SomeNumber Ordinal`);
const constants = words(`true false`);
const indentAfterWords = words(`object tuple enum type const let var import`);

// Identifier comparison in Nim ignores case and underscores after the first char.
const normalize = (id) => id[0] + id.slice(1).replace(/_/g, "").toLowerCase();

const IDENT = /^[A-Za-z\u0080-￿][A-Za-z0-9_\u0080-￿]*/;
const OPCHARS = /^[=+\-*/<>@$~&%|!?^.:\\]+/;
const NUMBER_BODY = /^(?:0[xX][0-9A-Fa-f][0-9A-Fa-f_]*|0[oO][0-7][0-7_]*|0[bB][01][01_]*|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)/;
const CHAR_LIT = /^'(?:\\(?:[xX][0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|u\{[0-9A-Fa-f]+\}|\d+|.)|[^\\'\n])'/;
const ESCAPE = /^\\(?:[xX][0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|u\{[0-9A-Fa-f]+\}|\d+|.)/;

function startState() {
  return {
    // A construct that continues on the next line: null, "comment", "triple".
    mode: null,
    depth: 0,          // nesting depth of the open block comment
    docComment: false, // the open block comment is ##[ ]##
    rawPrefix: false,  // the open triple string had an identifier prefix
    inString: false,   // inside a one-line "..." string (between escapes)
    stringRaw: false,  // ... and it is raw (r"..." or ident"...")
    pragma: 0,         // inside {. .}
    defNext: false,    // the next identifier is a routine's name
    rawNext: false,    // the next string has an identifier prefix: it is raw
    lineIndent: 0,     // indentation of the last line with code
    lastCode: "",      // last code token on that line (for indentation)
  };
}

function blockComment(stream, state) {
  const open = state.docComment ? "##[" : "#[";
  const close = state.docComment ? "]##" : "]#";
  while (!stream.eol()) {
    if (stream.match(open)) state.depth++;
    else if (stream.match(close)) {
      if (--state.depth === 0) { state.mode = null; break; }
    } else stream.next();
  }
  return state.docComment ? "docComment" : "blockComment";
}

function tripleString(stream, state) {
  while (!stream.eol()) {
    if (stream.match(/^"{3,}/)) { state.mode = null; break; }  // a run of 4+ keeps extras in the string
    stream.next();
  }
  return state.rawPrefix ? "string.special" : "string";
}

function oneLineString(stream, state) {
  if (!state.stringRaw && stream.match(ESCAPE)) return "escape";
  while (!stream.eol()) {
    const ch = stream.peek();
    if (ch === '"') {
      if (state.stringRaw && stream.match('""')) continue;   // "" is a quote in a raw string
      stream.next();
      state.inString = false;
      break;
    }
    if (ch === "\\" && !state.stringRaw) break;               // the escape is its own token
    stream.next();
  }
  if (stream.eol()) state.inString = false;                  // unterminated: stop at the line end
  return state.stringRaw ? "string.special" : "string";
}

function startString(stream, state, raw) {
  if (stream.match('"""')) {
    state.mode = "triple";
    state.rawPrefix = raw;
    return tripleString(stream, state);
  }
  stream.next();  // the opening quote
  state.inString = true;
  state.stringRaw = raw;
  return oneLineString(stream, state);
}

function isKeyword(norm) {
  return controlKeywords.has(norm) || definitionKeywords.has(norm) ||
    operatorKeywords.has(norm) || otherKeywords.has(norm);
}

function identifier(stream, state, word) {
  const norm = normalize(word);
  // A symbol directly followed by a string makes a generalized raw string
  // literal: r"...", fmt"...", sql"""...""".
  if (stream.peek() === '"' && !isKeyword(norm)) {
    state.rawNext = true;
    return "string.special";  // the prefix; the literal is the next token
  }
  if (state.pragma > 0) return "meta";
  if (controlKeywords.has(norm)) return "controlKeyword";
  if (definitionKeywords.has(norm)) {
    state.defNext = routineKeywords.has(norm);
    return "definitionKeyword";
  }
  if (operatorKeywords.has(norm)) return "operatorKeyword";
  if (norm === "nil") return "null";
  if (otherKeywords.has(norm)) return "keyword";
  if (constants.has(norm)) return "bool";
  if (state.defNext) return "variableName.definition";
  if (builtinTypes.has(word) || builtinTypes.has(norm)) return "typeName.standard";
  if (/^[A-Z]/.test(word)) return "typeName";
  if (stream.match(/^\s*\(/, false)) return "variableName.function";
  return "variableName";
}

function token(stream, state) {
  if (stream.sol()) {
    state.inString = false;
    if (state.mode === null && !stream.match(/^\s*(#|$)/, false)) {
      state.lineIndent = stream.indentation();
      state.lastCode = "";
    }
  }
  if (state.mode === "comment") return blockComment(stream, state);
  if (state.mode === "triple") return tripleString(stream, state);
  if (state.inString) return oneLineString(stream, state);

  if (stream.eatSpace()) return null;

  const wasDef = state.defNext;
  const style = tokenBase(stream, state);
  if (wasDef) state.defNext = false;  // only the token right after proc & co.
  if (style && !/omment/.test(style)) state.lastCode = stream.current();
  return style;
}

function tokenBase(stream, state) {
  const ch = stream.peek();

  // Comments.
  if (ch === "#") {
    if (stream.match("##[")) {
      state.mode = "comment"; state.depth = 1; state.docComment = true;
      return blockComment(stream, state);
    }
    if (stream.match("#[")) {
      state.mode = "comment"; state.depth = 1; state.docComment = false;
      return blockComment(stream, state);
    }
    const doc = stream.match("##");
    stream.skipToEnd();
    return doc ? "docComment" : "lineComment";
  }

  // Strings and characters.
  if (ch === '"') {
    const raw = state.rawNext;
    state.rawNext = false;
    return startString(stream, state, raw);
  }
  state.rawNext = false;
  if (ch === "'") {
    if (stream.match(CHAR_LIT)) return "character";
    stream.next();
    return "operator";
  }

  // Numbers, with an optional type suffix ('u8, 'f32, u8, f, 'big).
  if (/\d/.test(ch)) {
    stream.match(NUMBER_BODY);
    const hex = /^0[xX]/.test(stream.current());
    if (!stream.match(/^'[A-Za-z_]\w*/)) {
      if (hex) stream.match(/^[iIuU](?:8|16|32|64)?/);
      else stream.match(/^(?:[iIuU](?:8|16|32|64)?|[fFdD](?:32|64|128)?)(?![A-Za-z0-9_])/);
    }
    return "number";
  }

  // Backtick identifiers: `+`, `my name`.
  if (ch === "`") {
    stream.next();
    stream.match(/^[^`\n]*`?/);
    if (state.defNext) return "variableName.definition";
    return "variableName.special";
  }

  // Pragmas.
  if (stream.match("{.")) { state.pragma++; return "meta"; }
  if (state.pragma > 0 && stream.match(".}")) { state.pragma--; return "meta"; }

  // Identifiers and keywords.
  const id = stream.match(IDENT);
  if (id) return identifier(stream, state, id[0]);
  if (ch === "_") { stream.next(); return "variableName"; }

  // Punctuation and operators.
  if (/[()[\]{}]/.test(ch)) { stream.next(); return "bracket"; }
  if (/[,;]/.test(ch)) { stream.next(); return "punctuation"; }
  if (stream.match(OPCHARS)) {
    const op = stream.current();
    if (op === ":" || op === "=") return "punctuation";
    return "operator";
  }
  stream.next();
  return null;
}

function indent(state, textAfter, cx) {
  if (state.mode !== null) return null;  // inside a block comment or triple string
  const last = state.lastCode;
  let col = state.lineIndent;
  if (/[:=([{]$/.test(last) || last === "->" || indentAfterWords.has(last)) col += cx.unit;
  if (/^(?:elif|else|except|finally|of)\b/.test(textAfter) && !/:$/.test(last)) {
    col = Math.max(0, col - cx.unit);
  }
  return col;
}

function blankLine(state) { state.inString = false; }

// The tokenizer alone, for code outside an editor: markdown.js colors
// Markdown code blocks with it through a small stream of its own.
export const nimTokens = { startState, token, blankLine };

export const nimLanguage = StreamLanguage.define({
  name: "nim",
  startState,
  token,
  blankLine,
  indent,
  languageData: {
    commentTokens: { line: "#", block: { open: "#[", close: "]#" } },
    closeBrackets: { brackets: ["(", "[", "{", '"', "'"] },
    indentOnInput: /^\s*(?:elif|else|except|finally|of)\b$/,
  },
});
