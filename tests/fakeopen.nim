## A stand-in for `open` / `xdg-open`, compiled by tests/tshell.nim (a real
## executable, no shell script). What it does comes from its own file name:
##
## - `opens`: exits with 0 at once;
## - `exit<N>`: exits with N (`exit4`: xdg-open's "no app");
## - `slow`: stays running for 10 s, like the generic xdg-open, which waits
##   for the app it started.
##
## Each start writes its one argument to `opened.log` next to the executable.

import std/[os, strutils]

let exe = getAppFilename()
let mode = exe.extractFilename.changeFileExt("")
writeFile(exe.parentDir / "opened.log", if paramCount() >= 1: paramStr(1) else: "")
if mode == "slow":
  sleep(10_000)
elif mode.startsWith("exit"):
  quit(parseInt(mode[4 .. ^1]))
