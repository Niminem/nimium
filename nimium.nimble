# Package

version       = "0.1.0"
author        = "Leon"
description   = "Browser-based IDE for Nim (with first-class AI chat integration)"
license       = "MIT"
srcDir        = "src"
bin           = @["nimium"]


# Dependencies

requires "nim >= 2.2.12"
requires "neel >= 2.2.0"

# Tasks

import std/[os, strutils]

# `nimble test` would run every tests/t*.nim, including tclaude, which drives
# real Claude sessions and costs money; that one has its own task.
task test, "Run the offline tests (all tests/t*.nim except tclaude)":
  for f in listFiles("tests"):
    let name = f.extractFilename
    if name.startsWith("t") and name.endsWith(".nim") and name != "tclaude.nim":
      exec "nim r --hints:off " & f

task testclaude, "Run tests/tclaude.nim: real Claude sessions on Haiku, a few cents":
  exec "nim r --hints:off tests/tclaude.nim"
