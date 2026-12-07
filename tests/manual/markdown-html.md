# Markdown preview: raw HTML and emoji :rocket:

A file to check the Markdown preview by hand (`markdown.js`, `mdpreview.js`).
Open it in Nimium and switch to the preview (Mod+Shift+V). Every section says
what should show. Nothing in the hostile section may run: no dialog, and
the console stays clean. Its web image is requested as it is
(`https://example.com/x.png`, once scrolled near: web images load in the
preview), but the network tab shows no request for `x`, `evil.png` or
`evil.css`.

<p align="center">
  <img src="logo.png" alt="Nimium logo" width="64">
</p>

<h2 align="center">Centered HTML heading</h2>

## Centered block with Markdown inside

<div align="center">

**Bold and centered**, with `code` and a [relative link](logo.png).

- a list, still Markdown

</div>

`<p align="center">` followed by a blank line does *not* wrap the Markdown
after it (on GitHub neither): the paragraph below is left-aligned.

<p align="center">

Left-aligned, as on GitHub.

</p>

## Details

<details>
<summary>Setup (closed; find "nimble install" opens it)</summary>

**Step 1:** run `nimble install`

**Step 2:** run the tests

```nim
echo "colored as Nim"
```

</details>

<details open>
<summary><b>Open by default</b></summary>

Shown from the start.

</details>

- A list item with details inside:
  <details>
  <summary>More</summary>

  hidden **text** in a list item

  </details>
- The next item

## Inline HTML

Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> for the preview.
H<sub>2</sub>O and E = mc<sup>2</sup>. <mark>Marked</mark>, <ins>inserted</ins>,
<del>deleted</del>, <s>struck</s>, <small>small</small>, <abbr title="Nim's
package manager">nimble</abbr>, <q>a quote</q>, <var>x</var>, <samp>output</samp>,
<tt>teletype</tt>, <b>bold *with emphasis* inside</b>, <i>italic</i>,
<span title="a span">a span with a title</span>, line<br>break, and a
<a href="https://nim-lang.org">web link</a>, a <a href="logo.png">relative
link</a> and an <a href="#details">anchor link</a>.
Entities: &copy; &rarr; &hearts; &frac12; &nbsp;(nbsp) &notanentity; &#x1F680;.

Unknown tags vanish but keep their text, as on GitHub: seq<int> shows as
"seq", <font color="red">font text</font>, <center>center text</center>.

<a name="old-anchor"></a>
Jump to the [old-style anchor](#old-anchor) and to [#user-content-old-anchor](#user-content-old-anchor).

## Definition list, figure, table

<dl>
  <dt>Nim</dt>
  <dd>A statically typed compiled language.</dd>
  <dt>Neel</dt>
  <dd>Connects Nim and the browser.</dd>
</dl>

<figure>
  <img src="./logo.png" alt="logo again" width="48">
  <figcaption>A figure with a caption (relative image with ./).</figcaption>
</figure>

<table>
  <tr>
    <th align="left">Left</th>
    <th align="center">Center</th>
    <th align="right">Right</th>
  </tr>
  <tr>
    <td>1</td>
    <td align="center" colspan="2">spans two columns</td>
  </tr>
  <tr>
    <td>

**Markdown** in a cell

</td>
    <td>b</td>
    <td>c</td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="evil.png">
  <img src="logo.png" alt="picture fallback" width="32">
</picture>
(picture: the img fallback shows, the source is dropped)

<pre>
preformatted &amp; kept
    indentation <b>bold in pre</b>
</pre>

<ol start="3" type="i">
  <li>third (iii)
  <li>fourth, closed by the next li
</ol>

## Emoji

Replaced: :rocket: :+1: :-1: :tada: (:smile:) **:heart:** :smile::x: :t-rex: :100:
:test_tube: :white_check_mark: (underscores)

Left alone: a:b:c, 10:30:00, x:smile:y, :not_an_emoji_name:, :Smile:,
`:rocket:` in code, https://example.com/:rocket: as a bare URL, and Nim's
`proc foo(a: int): int` written as text: proc foo(a: int):int.

```nim
let t = "10:30:00"  # :rocket: stays in code blocks
```

<div>:sparkles: in an HTML block becomes an emoji too (as on GitHub)</div>

## Code blocks: a diagram and plain ones

The `mermaid` block is drawn as a diagram (and `vendor/mermaid.js` is
requested); `math` and `latex` stay plain code blocks.

```mermaid
graph TD
  A[Start] --> B{Is it?}
  B -- Yes --> C[OK]
```

```math
\sum_{i=0}^{n} i = \frac{n(n+1)}{2}
```

```latex
\begin{equation} E = mc^2 \end{equation}
```

## Hostile cases

Each line must show as harmless text or nothing; nothing runs or loads.

<img src=x onerror=alert(1)>

<script>alert("script block")</script>

Inline <script>alert("inline")</script> shows as text, as on GitHub.

<style>body { display: none }</style>

<a href="javascript:alert(1)">javascript link (inert)</a>,
<a href="file:///C:/Windows/win.ini">file link (inert)</a>,
<a href="data:text/html,<b>x</b>">data link (inert)</a>,
<a href="https://example.com" onclick="alert(1)" target="_self">onclick dropped</a>

<iframe src="https://example.com"></iframe>

<svg onload="alert(1)"><circle r="10"></circle><text>svg text</text></svg>

<object data="evil.png"></object><embed src="evil.png">

<link rel="stylesheet" href="evil.css">

<form action="https://example.com"><input value="input dropped"><button>button text</button></form>

<p style="color: red; position: fixed; inset: 0" class="evil" id="editor" onmouseover="alert(1)">Not red, not fixed, no id (style, class, id, on* dropped).</p>

<img src="https://example.com/x.png" onload="alert(1)" style="width: 2000px" width="9999999">

<div>unclosed div holds the next block

and this paragraph is inside it (until the end of the document).

</span>
A stray close tag (above) is dropped.

<details><summary>Nested</summary>
<details><summary>Inner, closed</summary>

deep find target: zanzibar

</details>
</details>

<!-- an HTML comment: never shown -->
Last line, inside the unclosed div.
