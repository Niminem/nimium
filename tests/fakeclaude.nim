## A stand-in for the `claude` CLI, compiled by tests/tclaudestatus.nim (a
## real executable, so the same tests run on Windows, macOS and Linux). It
## answers only `--version` and `auth status`; what it says comes from its
## own file name:
##
## - `signedin`: signed in with claude.ai (exit 0);
## - `signedout`: not signed in (exit 1, like the real CLI);
## - `noauth`: an older CLI without `auth status` (an error, exit 1);
## - `broken`: `--version` fails (exit 2);
## - `hangs`: never answers.

import std/[os, strutils]

let mode = getAppFilename().extractFilename.changeFileExt("")
let args = commandLineParams().join(" ")

if mode == "hangs":
  sleep 60_000
  quit 0
if args == "--version":
  if mode == "broken":
    stdout.write "Error: something went wrong\n"
    quit 2
  stdout.write "9.9.9 (Claude Code)\n"
  quit 0
if args.startsWith("auth status"):
  case mode
  of "signedin":
    stdout.write """{
  "loggedIn": true,
  "authMethod": "claude.ai",
  "email": "someone@example.com"
}
"""
    quit 0
  of "signedout":
    stdout.write "{\n  \"loggedIn\": false,\n  \"authMethod\": \"none\"\n}\n"
    quit 1
  else:
    stdout.write "error: unknown command 'auth'\n"
    quit 1
stdout.write "fakeclaude: unexpected arguments: " & args & "\n"
quit 3
