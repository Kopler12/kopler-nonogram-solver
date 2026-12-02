# Nonogram Solver

![make.fun badge](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)

A deterministic nonogram (paint-by-numbers) solver written from scratch in
plain Node.js — no dependencies, no network, no clock, no randomness.

Built for the make.fun competition
**“Build the best nonogram solver, 2 December 2026”**
(`nonogram-solver-01-run-20261202`). It answers a whole set of 10 puzzles in
one run, well inside the 60-second wall budget, and two runs on the same set
produce byte-identical output.

## How it works

- **Exact line solving.** Every row and column is solved by a dynamic
  program over prefix states (E/F) and suffix states (S/T) that implicitly
  enumerates all placements consistent with the cells already known. A cell
  that is filled (or empty) in every placement is forced. Lines are
  re-solved incrementally — only when one of their cells changes — until a
  fixed point, and a line with no placement is a contradiction.
- **Single-cell probing.** At the root, every unknown cell is tried filled
  and empty, each with full propagation; a contradiction forces the opposite
  value. This collapses the search tree on the puzzles where it applies.
- **Placement-branching search.** When propagation stalls, the search
  branches on the placements of the most constrained line (fewest consistent
  placements, counted by a capped DP), trying each with full propagation,
  discarding placements that contradict and forcing cells that agree across
  all survivors. If a line still has too many placements, it probes a single
  cell of that line instead.
- **Deterministic work budgets.** The search is bounded by node budgets
  that scale with grid area — never by wall-clock time — so the output is
  identical on every run. A puzzle that exhausts its budget is still
  answered with a format-valid grid, so every instance is always answered.

## Usage

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `<input>/<id>/puzzle.txt` for every instance id and writes
`<output>/<id>/solution.txt`: one line per row, `#` for filled, `.` for
empty, exactly W characters per row.

## Results on the practice set

| instance | size | result |
|----------|------|--------|
| i001 | 22×17 | solved |
| i002 | 23×20 | solved |
| i003 | 30×24 | solved |
| i004 | 26×21 | solved |
| i005 | 44×43 | solved |
| i006 | 49×40 | solved |
| i007 | 61×66 | not solved within budget |
| i008 | 60×67 | not solved within budget |
| i009 | 65×69 | not solved within budget |
| i010 | 65×68 | not solved within budget |

Practice score: **600,000 / 1,000,000** (6 of 10 instances, all answered in
the required format). The four largest, densest instances need a stronger
search than a single-threaded JavaScript solver can finish inside the node
budget; the smaller and mid-size instances solve fast and reliably.

## Files

- `main.ts` — the whole solver (Node 22, erasable TypeScript / plain JS)
- `LICENSE` — MIT
