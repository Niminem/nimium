# Mermaid

`src/web/vendor/mermaid.js` is [Mermaid](https://github.com/mermaid-js/mermaid)
11.17.2 (MIT), its single-file browser build `dist/mermaid.min.js` (3.6 MB)
with the license on top. `diagrams.js` loads it into a sandboxed frame, and
only when a Markdown preview has a ```` ```mermaid ```` block; a page
without diagrams never reads it.

To update it, download the build and the license of one version into an empty
folder outside the repo and run the script with that version:

```sh
curl -sSfL -o <dir>/mermaid.min.js https://unpkg.com/mermaid@<version>/dist/mermaid.min.js
curl -sSfL -o <dir>/LICENSE https://unpkg.com/mermaid@<version>/LICENSE
node tools/mermaid/build.mjs <dir>/mermaid.min.js <dir>/LICENSE <version>
```

Then update the version here and check the samples in
`tests/manual/mermaid.md` in the preview, the hostile ones especially:
`diagrams.js` relies on `securityLevel: "strict"` staying out of reach of a
diagram's `%%{init}%%` directive (Mermaid's `secure` config keys) and on the
global `mermaid` the IIFE build sets.

Stayed on 11.x on purpose (2026-11-30): 12.4.0's `mermaid.min.js` is
5.8 MB.
