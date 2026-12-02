# Markdown, Mermaid and copying: decisions

What the user decided for the Markdown preview, Mermaid diagrams and what
a copy puts on the clipboard (`markdown.js`, `mdpreview.js`,
`diagrams.js`, `richcopy.js`), with dates and reasons. The chat's replies
use the same renderer; their own rules are in [chat.md](chat.md).
Read this before you change or plan anything here, so a choice the user
already made isn't undone or proposed again. How the code does it is in
each module's header comment. The rules for every session in CLAUDE.md's
Product decisions (nothing in the background, changes on disk, `nim
check`, shortcuts) apply here too.

Add new decisions here, dated. Anything that rules something out also gets
a line in CLAUDE.md's "Ruled out or left for later".

## Decisions

- **Markdown preview** (decided 2026-11-30): a toggle per `.md` /
  `.markdown` tab, not side by side: Mod+Shift+V (Cmd+Shift+V on macOS,
  Ctrl+Shift+V elsewhere, only with the focus in the editor area so the
  chat keeps Chrome's paste-as-plain-text) or the eye button, shown on
  Markdown tabs only. Tabs open on the source. The preview renders the
  tab's text, unsaved changes included, and follows changes on disk.
  Our own renderer (`markdown.js`, DOM nodes, never innerHTML), not a
  vendored one. **Raw HTML as on GitHub** (decided 2026-11-30): an
  allowlist like GitHub's sanitizer (`details`, `div align`, `img`, `kbd`,
  `sub`, tables, ...; `href` and `src` go through the link and image
  rules), built with `createElement`, never parsed into the page; open tags
  hold the Markdown blocks after them (`<details>` around Markdown);
  `<script>`, `<style>` and the like show as text (GFM's tag filter), other
  tags vanish and keep their text. `:emoji:` shortcodes with GitHub's names
  (gemoji), never in code. Code blocks are colored by their fence's
  language, as in the editor (see "More languages" below); any other fence,
  or none, stays plain. **Mermaid diagrams are drawn** (decided 2026-11-30, since
  agents write them into docs a lot): Mermaid vendored (11.x; 12.4's
  build is 5.8 MB), loaded only when a preview has a diagram, run in a
  sandboxed iframe (Mermaid has had XSS bugs; GitHub does the same) with
  `securityLevel: "strict"`, which `%%{init}%%` can't change, and the
  drawing shown as an `<img>` of the SVG, so nothing in it runs or loads;
  plain SVG text labels (no `<foreignObject>`); a dark theme in Nimium's
  colors; a diagram Mermaid can't parse shows its code and Mermaid's
  message. Accepted limits: a diagram's text isn't found by the preview's
  find bar, no zoom or pan (a very wide diagram is scaled down to the
  preview's width). Relative links open workspace files in the editor
  (`#L12` at the line, other Markdown files in their preview) and reveal
  folders in the tree; web links open in a new tab; other schemes stay
  inert. Workspace images come from `GET /workspace/<path>` (image types
  only, sandboxed); web images load as they are. Going to the preview lands
  on the cursor's block at the cursor's height; back to the source follows
  the preview's top only if it was scrolled; double-click goes to the
  source at that word. Mod+F in the preview is its own find bar, like the
  chat's.

- **Copy into Google Docs and Gmail** (decided 2026-11-30): a copy from
  a chat reply or the Markdown preview pastes into Docs and Gmail like a
  normal light document. Chrome's own copy writes each element's computed
  styles into the HTML (our dark background, pale text, fonts), so
  `richcopy.js` builds the clipboard's HTML again from the selection:
  plain tags (headings, lists, quotes, tables, links, bold, code), no
  colors or classes, a few inline styles that look right on white (code
  in Courier New on light gray, table borders, the quote's bar), no syntax
  colors; buttons, icons and hidden text left out; workspace images and
  Mermaid drawings as PNG data (a drawing keeps its dark colors, on the
  page's background). **The plain-text copy is the words as shown**, not
  the Markdown source (the user's choice). The editor's source view and
  inputs copy as before.
