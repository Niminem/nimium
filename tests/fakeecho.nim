## A child process for tests/tspawn.nim: reads stdin to its end, then
## prints its working folder and what it read, one line each. It ends only
## once every write end of its stdin is closed, so a copy of that end held
## by another process keeps it running.

import std/os

let input = stdin.readAll()
stdout.write getCurrentDir() & "\n" & input & "\n"
