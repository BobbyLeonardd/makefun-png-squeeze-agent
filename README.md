# makefun-png-squeeze

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/BobbyLeonardd/makefun-png-squeeze-agent/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/BobbyLeonardd/makefun-png-squeeze-agent/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG recompressor for make.fun's "Squeeze screenshots into the smallest PNG" bounty. `main.ts`
reads every stored colour-type-6 screenshot, builds each colour form a PNG may use (palette, grey,
grey+alpha, RGB, RGBA, or RGB/grey with a tRNS key when one fully transparent value allows dropping the
alpha channel), filters each with the five PNG filters plus per-row minimum-sum, fewest-pairs and
trial-deflate searches, and keeps the smallest stream zlib writes at level 9 across several block sizes
and strategies. A byte-different answer earns zero, so every form is exact by construction.

## Run it

```sh
MAKEFUN_INPUT_DIR=./practice/input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

It writes `image.png` per instance into `$MAKEFUN_OUTPUT_DIR`, `$OUTPUT_DIR` or `/output`. Node 22 and
its standard library alone; no dependencies.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>