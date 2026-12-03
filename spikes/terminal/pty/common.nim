## spikes/terminal/pty/common.nim - what every PTY backend shares.

type
  PtyError* = object of CatchableError

const
  QuietMs* = 100
    ## After the shell exits, output that follows within this gap is still
    ## read (the last prompt, a final repaint); then the terminal is over.
  DrainMs* = 500
    ## ... but never longer than this after the exit, so a program left
    ## printing in the terminal can't keep it open.
  CloseGraceMs* = 2000
    ## `close` gives the programs in the terminal this long to exit after
    ## the hangup, then kills them.
