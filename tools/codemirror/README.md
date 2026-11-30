# CodeMirror bundle

`src/web/vendor/codemirror.js` is CodeMirror 6 bundled into one ES module with
esbuild. It is committed, so running Nimium never needs npm. To change what it
exports (`entry.js`) or update CodeMirror:

```sh
cd tools/codemirror
npm install
npm run build
```

Commit `package.json`, `package-lock.json`, and the rebuilt bundle;
`node_modules/` is ignored.
