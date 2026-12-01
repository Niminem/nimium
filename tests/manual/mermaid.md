# Mermaid diagrams in the Markdown preview

A file to check the preview's diagrams by hand (`diagrams.js`): open it in
Nimium and press Mod+Shift+V. Each section says what should show. Keep the
browser's network panel open for the hostile ones at the end: nothing may
load from anywhere but Nimium itself, no dialog may open, nothing may run.

## Flowchart

Should draw left to right in the dark theme, with plain text labels.

```mermaid
flowchart LR
    A[Agent writes code] --> B{nim check}
    B -- problems --> C[Problems panel]
    B -- clean --> D((Done))
    C --> A
    subgraph Editor
      C
    end
```

## Sequence diagram

```mermaid
sequenceDiagram
    autonumber
    participant P as Page
    participant N as Nimium
    participant C as claude -p
    P->>N: neel.sendMessage(text)
    N->>C: stream-json line
    loop Every event
        C-->>N: event
        N-->>P: jsSend("chatEvent")
    end
    Note over P,N: A reload keeps the window id
    C->>N: result
```

## Class diagram

```mermaid
classDiagram
    class DiagramSet {
      +Map entries
      +apply(root)
      -prune()
    }
    class Sandbox {
      <<iframe>>
      +draw(id, source)
    }
    DiagramSet --> Sandbox : drawMermaid
    DiagramSet "1" o-- "*" Drawing
```

## State diagram

```mermaid
stateDiagram-v2
    [*] --> Source
    Source --> Preview: Mod+Shift+V
    Preview --> Source: Mod+Shift+V
    Preview --> Preview: disk change / re-render
    Source --> [*]
```

## Entity relationship and pie (other diagram types)

```mermaid
erDiagram
    WORKSPACE ||--o{ FILE : holds
    FILE ||--o{ TAB : "opens in"
    WORKSPACE ||--|| SERVER : "served by"
```

```mermaid
pie title Where the code comes from
    "Agents" : 70
    "By hand" : 15
    "Copied" : 10
    "Generated" : 5
```

```mermaid
gantt
    title Next up
    dateFormat YYYY-MM-DD
    section Agent and editor
    Tool cards at the line :done, a1, 2026-11-27, 2d
    Send the selection     :active, a2, after a1, 3d
    Diffs with Accept      :a3, after a2, 5d
    section Build
    Build and run panel    :b1, after a3, 4d
```

```mermaid
mindmap
  root((Nimium))
    Editor
      Tabs
      Preview
    Chat
      Approvals
      History
    Server
```

```mermaid
gitGraph
    commit
    branch feature
    checkout feature
    commit
    commit
    checkout main
    merge feature
    commit
```

## A big one

Should fit the preview's width (scaled down), never wider than the
preview, and keep its proportions.

```mermaid
flowchart TB
    subgraph web [src/web]
      app[app.js] --> markdown[markdown.js]
      editor[editor.js] --> mdpreview[mdpreview.js]
      editor --> imageview[imageview.js]
      editor --> bigview[bigview.js]
      editor --> definition[definition.js]
      editor --> completion[completion.js]
      editor --> quickopen[quickopen.js]
      mdpreview --> markdown
      mdpreview --> diagrams[diagrams.js]
      mdpreview --> textfind[textfind.js]
      chatfind[chatfind.js] --> textfind
      markdown --> nimmode[nim-mode.js]
      markdown --> gemoji[vendor/gemoji.js]
      diagrams --> mermaid[vendor/mermaid.js]
      search[search.js] --> editor
      problems[problems.js] --> editor
      layout[layout.js] --> editor
      power[power.js] --> app
    end
    subgraph nim [src/nimium]
      claude[claude.nim] --> pipes[pipes.nim]
      nimcheck[nimcheck.nim] --> pipes
      suggest[suggest.nim] --> pipes
      suggest --> toolchain[toolchain.nim]
      history[history.nim]
      files[files.nim]
      bigfile[bigfile.nim]
      shellm[shell.nim]
      searchm[search.nim] --> files
      instance[instance.nim]
    end
    main[nimium.nim] --> claude & nimcheck & suggest & history & files & bigfile & shellm & searchm & instance
    main -. neel .-> app & editor
```

## A syntax error

Should show this code with Mermaid's message under it, in red, never a
blank.

```mermaid
flowchart LR
    A --> B
    B -- oops --
    C -->
```

```mermaid
this is not a diagram
```

## Hostile diagrams

None of these may run anything, open anything or load anything (network
panel: nothing to example.com or elsewhere). They draw, or show an error.

Click callbacks and `javascript:` links (`securityLevel: "strict"` drops
them; a click on the image does nothing):

```mermaid
flowchart LR
    A[callback] --> B[js link] --> C[web link]
    click A alert "tooltip"
    click B "javascript:alert(document.domain)"
    click C href "https://example.com/" _blank
```

HTML in labels (shown as text or dropped, never run, never loaded):

```mermaid
flowchart LR
    A["<img src=https://example.com/a.png onerror=alert(1)>"] --> B["<script>alert(2)</script>"]
    B --> C["<iframe src=https://example.com/></iframe>"]
    C --> D["<a href='javascript:alert(3)'>link</a>"]
```

A directive asking for `securityLevel: "loose"` (and trying to clear the
secure list), then a callback:

```mermaid
%%{init: {"securityLevel": "loose", "secure": [], "startOnLoad": true, "theme": "forest"}}%%
flowchart LR
    A[loose?] --> B[still strict]
    click A call alert("loose")
```

A directive with CSS that tries to load from elsewhere (`themeCSS` and
`fontFamily` aren't secure keys; the sandbox's CSP and the image block the
loads):

```mermaid
%%{init: {"themeCSS": "@import url(https://example.com/x.css); .node rect { fill: url(https://example.com/y.svg#a) }", "fontFamily": "x; background: url(https://example.com/z.png)"}}%%
flowchart LR
    A[css] --> B[loads nothing]
```

A sequence diagram link with a `javascript:` URL:

```mermaid
sequenceDiagram
    participant A as Alice
    link A: Dashboard @ javascript:alert(4)
    links A: {"Docs": "https://example.com/docs"}
    A->>A: hello
```

A label with an entity-encoded script and a long line of text:

```mermaid
flowchart TB
    A["&lt;script&gt;alert(5)&lt;/script&gt; #lt;b#gt;bold?#lt;/b#gt;"]
    A --> B["a very long label a very long label a very long label a very long label a very long label"]
```
