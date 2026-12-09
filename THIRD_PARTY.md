# Third-party notices

Nimium bundles these projects in `src/web/vendor/`, all under the MIT
license (text below). The scripts in `tools/` rebuild each bundle.

| Project | Bundle | Copyright |
|---|---|---|
| [CodeMirror 6](https://codemirror.net) (`@codemirror/*`) and the packages it uses: `@lezer/*`, `style-mod`, `w3c-keyname`, `crelt`, `@marijn/find-cluster-break` | `codemirror.js`, `codemirror-langs.js` | Copyright (C) 2016-2024 by Marijn Haverbeke and others (each package's LICENSE gives its years; `@lezer/json` also names Arun Srinivasan). Versions are in `tools/codemirror/package-lock.json`. |
| [xterm.js](https://github.com/xtermjs/xterm.js) 6.0.0 and its fit addon 0.11.0 | `xterm.js`, `xterm.css` | Copyright (c) 2017-2019, The xterm.js authors; Copyright (c) 2014-2016, SourceLair Private Company; Copyright (c) 2012-2013, Christopher Jeffrey |
| [Mermaid](https://github.com/mermaid-js/mermaid) 11.17.2 | `mermaid.js` | Copyright (c) 2014 - 2022 Knut Sveidqvist |
| [gemoji](https://github.com/github/gemoji) (the emoji data only) | `gemoji.js` | Copyright (c) 2019 GitHub, Inc. |

Each bundle also carries its notice at the top of the file. Mermaid's build includes its own dependencies, with their
notices kept in the file as Mermaid ships them; one of them, DOMPurify, is
under Apache-2.0 or MPL-2.0.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
