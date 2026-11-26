## A stand-in for nimsuggest, compiled by tests/tsuggest.nim (a real
## executable, so the same tests run on Windows, macOS and Linux). Started
## like nimsuggest (`--stdin <project>`); what it does comes from its own
## file name:
##
## - `answers`: answers a command about its project file with one `sug` line,
##   and crashes (exit 1, like nimsuggest's SIGSEGV) on any other file;
## - `silent`: reads commands and never answers;
## - `crashes`: crashes on the first command.
##
## Every start appends "start" to `starts.log` next to the executable.

import std/[os, strutils]

let exe = getAppFilename()
let mode = exe.extractFilename.changeFileExt("")
let log = open(exe.parentDir / "starts.log", fmAppend)
log.writeLine("start")
log.close()
let project = if paramCount() >= 2: paramStr(2) else: ""

proc crash() =
  stdout.write "SIGSEGV: Illegal storage access. (Attempt to read from nil?)\n"
  stdout.flushFile()
  quit 1

proc prompt() =
  ## Like nimsuggest on Windows: a `> ` before reading each command.
  stdout.write "> "
  stdout.flushFile()

var cmd: string
prompt()
while stdin.readLine(cmd):
  cmd = cmd.strip(leading = false, chars = {'\r'})
  if cmd == "quit": quit 0
  case mode
  of "silent": discard
  of "crashes": crash()
  else:
    let q1 = cmd.find('"')
    let q2 = cmd.find('"', q1 + 1)
    let file = if q1 >= 0 and q2 > q1: cmd[q1 + 1 ..< q2] else: ""
    if file != project: crash()
    stdout.write "sug\tskProc\tm.fake\tproc ()\t" & file & "\t1\t5\t\"\"\t100\n\n"
  prompt()
