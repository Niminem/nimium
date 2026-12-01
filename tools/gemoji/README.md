# Emoji shortcodes

`src/web/vendor/gemoji.js` maps GitHub's `:name:` emoji shortcodes to the
emoji, for the Markdown preview (`markdown.js` loads it only when a preview
has a `:name:` in it). It is made from
[github/gemoji](https://github.com/github/gemoji) (MIT): every alias in
`db/emoji.json`. Only the map is committed, with gemoji's license in its
header.

To update it, download the two files into an empty folder outside the repo
and run the script with the commit they came from:

```sh
curl -sSfL -o <dir>/emoji.json https://raw.githubusercontent.com/github/gemoji/master/db/emoji.json
curl -sSfL -o <dir>/LICENSE https://raw.githubusercontent.com/github/gemoji/master/LICENSE
node tools/gemoji/build.mjs <dir>/emoji.json <dir>/LICENSE <commit sha>
```

GitHub's own custom emoji (`:octocat:`, `:shipit:`, ...) are images, not
Unicode, and are not in `emoji.json`; they stay text.
