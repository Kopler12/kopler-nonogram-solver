// Nonogram solver — written from scratch for make.fun nonogram-solver-01-run-20261202.
//
// Method:
//  * Line solving by exact DP: for every row/column, prefix states E/F and suffix
//    states S/T enumerate (implicitly) all placements consistent with the cells
//    already known; a cell that is filled (resp. empty) in every placement is
//    forced. Repeated to a fixed point; a line with no placement is a
//    contradiction.
//  * Search: when propagation stalls, branch on the placements of the most
//    constrained line (fewest consistent placements, counted by a capped DP),
//    trying them in deterministic order with full propagation at every node.
//    If every line still has many placements, branch on a single cell of the
//    most constrained line instead.
//  * Fully deterministic: no clock, no randomness, no environment input. Work
//    is bounded by node budgets that scale with grid area, never by time.
//
// Input:  /input/<id>/puzzle.txt (or $MAKEFUN_INPUT_DIR)
// Output: /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)
//   one line per row, '#' filled, '.' empty, exactly W characters per row.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------
// puzzle.txt: "W H", then H row clues (top to bottom), then W column clues
// (left to right). A clue line lists block lengths separated by spaces; an
// empty line or a lone 0 means no blocks.
function parsePuzzle(text) {
  // Keep empty lines: an empty clue line means "no blocks". Index strictly
  // by position: header, then H row clues, then W column clues.
  const lines = text.split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const rowClues = [];
  const colClues = [];
  for (let r = 0; r < H; r++) rowClues.push(parseClue(lines[1 + r]));
  for (let c = 0; c < W; c++) colClues.push(parseClue(lines[1 + H + c]));
  return { W, H, rowClues, colClues };
}

function parseClue(line) {
  if (line === undefined) return [];
  const parts = line.trim().split(/\s+/).filter((s) => s.length > 0);
  if (parts.length === 0) return [];
  if (parts.length === 1 && parts[0] === '0') return [];
  return parts.map(Number);
}

// ---------------------------------------------------------------------------
// Line DP
// ---------------------------------------------------------------------------
// Cell states in the grid: 0 = unknown, 1 = filled, 2 = empty.
// For one line of length n with clues b[0..k-1] and known cells:
//   E[i][j]: first j blocks fit in cells [0,i) with cell i-1 empty (or i==0).
//   F[i][j]: first j blocks fit in cells [0,i) with cell i-1 the last cell
//            of block j-1.
//   S[i][j]: blocks j..k-1 fit in cells [i,n) with cell i empty (or i==n).
//   T[i][j]: blocks j..k-1 fit in cells [i,n) with cell i the first cell
//            of block j.
// A cell p can be filled iff some block j placed at s<=p<s+b[j] has
// E[s][j] && T[s][j]; it can be empty iff some j has E[p+1][j] &&
// (S[p+1][j] || T[p+1][j]).
//
// Scratch workspace reused across lines to avoid allocation churn.
class LineWork {
  constructor(maxN, maxK) {
    this.maxN = maxN;
    this.maxK = maxK;
    const W = (maxN + 1) * (maxK + 1);
    this.E = new Uint8Array(W);
    this.F = new Uint8Array(W);
    this.S = new Uint8Array(W);
    this.T = new Uint8Array(W);
    this.fillPref = new Int32Array(maxN + 1);
    this.emptyPref = new Int32Array(maxN + 1);
    this.diff = new Int32Array(maxN + 1);
    this.canFill = new Uint8Array(maxN);
    this.canEmpty = new Uint8Array(maxN);
    this.filledPoss = new Uint8Array(maxN);
    this.emptyPoss = new Uint8Array(maxN);
    this.memo = new Int32Array((maxN + 1) * (maxK + 1));
  }
  idx(i, j) {
    return i * (this.maxK + 1) + j;
  }
}

// Solve one line in place.
//   cells: Int8Array length n (0 unknown, 1 filled, 2 empty), mutated.
// Returns: 1 = ok (possibly changed cells), 0 = contradiction.
// `changed` collects the indices of cells this call forced (caller maps them
// back to grid coordinates).
function solveLine(work, cells, clues, changed) {
  const n = cells.length;
  const k = clues.length;
  const stride = work.maxK + 1;
  const { E, F, S, T, fillPref, emptyPref, canFill, canEmpty } = work;
  const idx = (i, j) => i * stride + j;

  for (let i = 0; i < n; i++) {
    canFill[i] = cells[i] !== 2 ? 1 : 0;
    canEmpty[i] = cells[i] !== 1 ? 1 : 0;
  }
  fillPref[0] = 0;
  emptyPref[0] = 0;
  for (let i = 0; i < n; i++) {
    fillPref[i + 1] = fillPref[i] + canFill[i];
    emptyPref[i + 1] = emptyPref[i] + canEmpty[i];
  }
  const blockFillable = (s, e) => fillPref[e] - fillPref[s] === e - s;

  // Prefix pass.
  E.fill(0);
  F.fill(0);
  E[idx(0, 0)] = 1;
  for (let i = 1; i <= n; i++) {
    // E[i][0]: all cells [0,i) empty.
    E[idx(i, 0)] = canEmpty[i - 1] && E[idx(i - 1, 0)] ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      E[idx(i, j)] = canEmpty[i - 1] && (E[idx(i - 1, j)] || F[idx(i - 1, j)]) ? 1 : 0;
      const b = clues[j - 1];
      if (i >= b && blockFillable(i - b, i) && E[idx(i - b, j - 1)]) {
        F[idx(i, j)] = 1;
      }
    }
  }
  if (!E[idx(n, k)] && !F[idx(n, k)]) return 0;

  // Suffix pass.
  S.fill(0);
  T.fill(0);
  S[idx(n, k)] = 1;
  for (let i = n - 1; i >= 0; i--) {
    S[idx(i, k)] = canEmpty[i] && S[idx(i + 1, k)] ? 1 : 0;
    for (let j = 0; j < k; j++) {
      S[idx(i, j)] = canEmpty[i] && (S[idx(i + 1, j)] || T[idx(i + 1, j)]) ? 1 : 0;
      const b = clues[j];
      if (i + b <= n && blockFillable(i, i + b) && S[idx(i + b, j + 1)]) {
        T[idx(i, j)] = 1;
      }
    }
  }

  // Filled-possible via difference array over blocks that can start at s.
  const { diff, filledPoss, emptyPoss } = work;
  diff.fill(0, 0, n + 1);
  for (let j = 0; j < k; j++) {
    const b = clues[j];
    for (let s = 0; s + b <= n; s++) {
      if (E[idx(s, j)] && T[idx(s, j)]) {
        diff[s] += 1;
        diff[s + b] -= 1;
      }
    }
  }
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += diff[p];
    filledPoss[p] = run > 0 ? 1 : 0;
  }
  // Empty-possible.
  for (let p = 0; p < n; p++) {
    let ok = 0;
    for (let j = 0; j <= k; j++) {
      if (E[idx(p + 1, j)] && (S[idx(p + 1, j)] || T[idx(p + 1, j)])) {
        ok = 1;
        break;
      }
    }
    emptyPoss[p] = ok;
  }

  for (let p = 0; p < n; p++) {
    if (cells[p] !== 0) continue;
    const f = filledPoss[p];
    const e = emptyPoss[p];
    if (!f && !e) return 0;
    if (f && !e) {
      cells[p] = 1;
      changed.push(p);
    } else if (e && !f) {
      cells[p] = 2;
      changed.push(p);
    }
  }
  return 1;
}

// Count consistent placements of one line, capped at `cap` (returns cap+1
// when the count exceeds it). cells: known cells, clues as above.
function countPlacements(work, cells, clues, cap) {
  const n = cells.length;
  const k = clues.length;
  const stride = work.maxK + 1;
  const { memo, canFill, canEmpty } = work;
  for (let i = 0; i < n; i++) {
    canFill[i] = cells[i] !== 2 ? 1 : 0;
    canEmpty[i] = cells[i] !== 1 ? 1 : 0;
  }
  memo.fill(-1, 0, (n + 1) * stride);
  const at = (pos, j) => pos * stride + j;
  const cnt = (pos, j) => {
    const m = memo[at(pos, j)];
    if (m >= 0) return m;
    let total = 0;
    if (j === k) {
      // Rest must be empty.
      let ok = 1;
      for (let p = pos; p < n; p++) {
        if (!canEmpty[p]) {
          ok = 0;
          break;
        }
      }
      total = ok;
    } else {
      if (pos < n && canEmpty[pos]) {
        total += cnt(pos + 1, j);
        if (total > cap) total = cap + 1;
      }
      const b = clues[j];
      if (total <= cap && pos + b <= n) {
        let fit = 1;
        for (let p = pos; p < pos + b; p++) {
          if (!canFill[p]) {
            fit = 0;
            break;
          }
        }
        if (fit) {
          if (j === k - 1) {
            total += cnt(pos + b, k);
          } else if (pos + b < n && canEmpty[pos + b]) {
            total += cnt(pos + b + 1, j + 1);
          }
          if (total > cap) total = cap + 1;
        }
      }
    }
    memo[at(pos, j)] = total;
    return total;
  };
  return cnt(0, 0);
}

// Enumerate consistent placements of one line into `out` (each an Int8Array
// of length n with 1/2), stopping after `cap` placements. Deterministic
// order: at each position, try placing the next block first, then leaving
// the cell empty.
function enumeratePlacements(cells, clues, cap, out) {
  const n = cells.length;
  const k = clues.length;
  const cur = new Int8Array(n);
  const rec = (pos, j) => {
    if (out.length >= cap) return;
    if (j === k) {
      for (let p = pos; p < n; p++) {
        if (cells[p] === 1) return;
        cur[p] = 2;
      }
      out.push(Int8Array.from(cur));
      return;
    }
    const b = clues[j];
    // Try placing block j at pos.
    if (pos + b <= n) {
      let fit = 1;
      for (let p = pos; p < pos + b; p++) {
        if (cells[p] === 2) {
          fit = 0;
          break;
        }
      }
      if (fit && (j === k - 1 || cells[pos + b] !== 1)) {
        for (let p = pos; p < pos + b; p++) cur[p] = 1;
        if (j === k - 1) {
          rec(pos + b, k);
        } else {
          cur[pos + b] = 2;
          rec(pos + b + 1, j + 1);
        }
      }
    }
    // Try leaving cell pos empty.
    if (pos < n && cells[pos] !== 1) {
      cur[pos] = 2;
      rec(pos + 1, j);
    }
  };
  rec(0, 0);
}

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------
// Propagation is incremental: a line is (re)solved only when one of its
// cells changed. Search adds placement filtering ("probing" one line at a
// time): every placement of the most constrained line is tried with full
// propagation; placements that contradict are discarded, cells that agree
// across all surviving placements are forced, and only if several
// placements survive with nothing in common does the search branch —
// directly on the already-propagated survivor grids.
const FILTER_MAX = 32; // placements of one line tried by filtering
const BRANCH_MAX = 64; // placements enumerated when branching on a line

class Solver {
  constructor(puzzle, nodeBudget, shared) {
    this.W = puzzle.W;
    this.H = puzzle.H;
    this.rowClues = puzzle.rowClues;
    this.colClues = puzzle.colClues;
    this.nodeBudget = nodeBudget;
    this.shared = shared; // { nodes, limit } global work counter
    this.nodes = 0;
    const maxN = Math.max(puzzle.W, puzzle.H);
    let maxK = 0;
    for (const c of puzzle.rowClues) maxK = Math.max(maxK, c.length);
    for (const c of puzzle.colClues) maxK = Math.max(maxK, c.length);
    this.work = new LineWork(maxN, maxK);
    this.lineBuf = new Int8Array(maxN);
    this.changed = [];
    // Queue of line ids: 0..H-1 rows, H..H+W-1 columns. Sized for every
    // cell change enqueueing a crossing line (at most one per unknown cell
    // plus the initial full pass).
    this.queue = new Int32Array(puzzle.W * puzzle.H + puzzle.W + puzzle.H);
    this.inQueue = new Uint8Array(puzzle.W + puzzle.H);
  }

  // Count a unit of work against both budgets. Returns false when out.
  tick(n) {
    this.nodes += n;
    this.shared.nodes += n;
    return this.nodes <= this.nodeBudget && this.shared.nodes <= this.shared.limit;
  }

  // Copy line `id` out of grid into this.lineBuf; returns its length.
  readLine(grid, id) {
    if (id < this.H) {
      const base = id * this.W;
      for (let i = 0; i < this.W; i++) this.lineBuf[i] = grid[base + i];
      return this.W;
    }
    const c = id - this.H;
    for (let i = 0; i < this.H; i++) this.lineBuf[i] = grid[i * this.W + c];
    return this.H;
  }

  cluesFor(id) {
    return id < this.H ? this.rowClues[id] : this.colClues[id - this.H];
  }

  // Write forced cells from lineBuf back into grid; enqueue crossing lines.
  writeLine(grid, id, unknown, qTail) {
    const changed = this.changed;
    let tail = qTail;
    for (let t = 0; t < changed.length; t++) {
      const p = changed[t];
      const v = this.lineBuf[p];
      if (id < this.H) {
        grid[id * this.W + p] = v;
        unknown.count--;
        const colId = this.H + p;
        if (!this.inQueue[colId]) {
          this.inQueue[colId] = 1;
          this.queue[tail++] = colId;
        }
      } else {
        const c = id - this.H;
        grid[p * this.W + c] = v;
        unknown.count--;
        if (!this.inQueue[p]) {
          this.inQueue[p] = 1;
          this.queue[tail++] = p;
        }
      }
    }
    return tail;
  }

  // Propagate to a fixed point. `seeds` is an array of line ids to start
  // from, or null for every line. Returns 1 = ok, 0 = contradiction.
  propagate(grid, unknown, seeds) {
    this.inQueue.fill(0);
    let qHead = 0;
    let qTail = 0;
    if (seeds === null) {
      for (let i = 0; i < this.W + this.H; i++) {
        this.queue[qTail++] = i;
        this.inQueue[i] = 1;
      }
    } else {
      for (const id of seeds) {
        if (!this.inQueue[id]) {
          this.inQueue[id] = 1;
          this.queue[qTail++] = id;
        }
      }
    }
    while (qHead < qTail) {
      const id = this.queue[qHead++];
      this.inQueue[id] = 0;
      const len = this.readLine(grid, id);
      const clues = this.cluesFor(id);
      this.changed.length = 0;
      const ok = solveLine(this.work, this.lineBuf.subarray(0, len), clues, this.changed);
      if (!ok) return 0;
      if (this.changed.length > 0) {
        qTail = this.writeLine(grid, id, unknown, qTail);
      }
    }
    return 1;
  }

  // Pick the branching line: among the lines with the fewest unknown cells
  // (cheap proxy for constrainedness), the one with the fewest consistent
  // placements (capped). Returns {id, count} or null when solved.
  pickBranchLine(grid) {
    const cands = [];
    for (let id = 0; id < this.W + this.H; id++) {
      const len = this.readLine(grid, id);
      let unk = 0;
      for (let i = 0; i < len; i++) if (this.lineBuf[i] === 0) unk++;
      if (unk > 0) cands.push([unk, id]);
    }
    if (cands.length === 0) return null;
    cands.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const CAP = 129;
    let bestId = -1;
    let bestCount = Infinity;
    const take = Math.min(8, cands.length);
    for (let t = 0; t < take; t++) {
      const id = cands[t][1];
      const len = this.readLine(grid, id);
      const c = countPlacements(this.work, this.lineBuf.subarray(0, len), this.cluesFor(id), CAP);
      if (c === 0) return { id, count: 0 };
      if (c < bestCount) {
        bestCount = c;
        bestId = id;
        if (c <= 2) break;
      }
    }
    return { id: bestId, count: bestCount };
  }

  // Crossing line ids for a list of changed cells {r, c}.
  crossingSeeds(cells) {
    const seeds = [];
    for (const { r, c } of cells) {
      seeds.push(r);
      seeds.push(this.H + c);
    }
    return seeds;
  }

  // Apply a full line placement to a grid copy's line; returns changed cells.
  applyPlacement(grid, lineId, placement, unknown) {
    const changed = [];
    if (lineId < this.H) {
      const base = lineId * this.W;
      for (let i = 0; i < this.W; i++) {
        if (grid[base + i] === 0) {
          grid[base + i] = placement[i];
          unknown.count--;
          changed.push({ r: lineId, c: i });
        }
      }
    } else {
      const c = lineId - this.H;
      for (let i = 0; i < this.H; i++) {
        const gi = i * this.W + c;
        if (grid[gi] === 0) {
          grid[gi] = placement[i];
          unknown.count--;
          changed.push({ r: i, c });
        }
      }
    }
    return changed;
  }

  // Try every placement of line `lineId` (already enumerated) with full
  // propagation; return the surviving {grid, unknown} pairs.
  filterPlacements(grid, unknown, lineId, placements) {
    const survivors = [];
    for (const pl of placements) {
      if (!this.tick(1)) return null; // out of budget
      const child = Int8Array.from(grid);
      const cu = { count: unknown.count };
      const changed = this.applyPlacement(child, lineId, pl, cu);
      if (this.propagate(child, cu, this.crossingSeeds(changed))) {
        survivors.push({ grid: child, unknown: cu });
      }
    }
    return survivors;
  }

  // Try both values of one cell with full propagation.
  filterCell(grid, unknown, r, c) {
    const survivors = [];
    for (const v of [1, 2]) {
      if (!this.tick(1)) return null;
      const child = Int8Array.from(grid);
      const cu = { count: unknown.count - 1 };
      child[r * this.W + c] = v;
      if (this.propagate(child, cu, [r, this.H + c])) {
        survivors.push({ grid: child, unknown: cu });
      }
    }
    return survivors;
  }

  // Try one value of one cell with full propagation.
  // Returns 1 = consistent, -1 = contradiction, 0 = budget out.
  tryCell(grid, unknown, r, c, v) {
    if (!this.tick(1)) return 0;
    const child = Int8Array.from(grid);
    const cu = { count: unknown.count - 1 };
    child[r * this.W + c] = v;
    return this.propagate(child, cu, [r, this.H + c]) ? 1 : -1;
  }

  // Probe every unknown cell: try it filled and empty, each with full
  // propagation. A contradiction forces the opposite value. Repeats while
  // a round forces anything. Returns 1 = ok, 0 = contradiction,
  // -1 = budget out.
  probe(grid, unknown, maxRounds) {
    for (let round = 0; round < maxRounds; round++) {
      let changedAny = false;
      for (let i = 0; i < this.W * this.H; i++) {
        if (grid[i] !== 0) continue;
        const r = (i / this.W) | 0;
        const c = i % this.W;
        const resF = this.tryCell(grid, unknown, r, c, 1);
        if (resF === 0) return -1;
        if (resF === -1) {
          grid[i] = 2;
          unknown.count--;
          changedAny = true;
          if (!this.tick(1)) return -1;
          if (!this.propagate(grid, unknown, [r, this.H + c])) return 0;
          continue;
        }
        const resE = this.tryCell(grid, unknown, r, c, 2);
        if (resE === 0) return -1;
        if (resE === -1) {
          grid[i] = 1;
          unknown.count--;
          changedAny = true;
          if (!this.tick(1)) return -1;
          if (!this.propagate(grid, unknown, [r, this.H + c])) return 0;
        }
      }
      if (!changedAny) return 1;
      if (unknown.count === 0) return 1;
    }
    return 1;
  }

  // Cells where every survivor agrees and the base grid is still unknown.
  // Returns the list of {r, c, v} to force.
  intersectForced(survivors, base) {
    const forced = [];
    const first = survivors[0].grid;
    const n = base.length;
    for (let i = 0; i < n; i++) {
      if (base[i] !== 0) continue;
      const v = first[i];
      if (v === 0) continue;
      let agree = 1;
      for (let s = 1; s < survivors.length; s++) {
        if (survivors[s].grid[i] !== v) {
          agree = 0;
          break;
        }
      }
      if (agree) forced.push({ r: (i / this.W) | 0, c: i % this.W, v });
    }
    return forced;
  }

  // Depth-first search. `grid` must already be propagated to a fixed point
  // when `preProp` is true. Returns a solved grid or null.
  search(grid, unknown, preProp, depth) {
    if (!this.tick(1)) return null;
    if (!preProp) {
      if (!this.propagate(grid, unknown, null)) return null;
    }
    if (unknown.count === 0) return grid;
    // Full single-cell probing at shallow depth: very strong on random
    // puzzles, collapses the search tree before branching.
    if (depth <= 1 && this.W * this.H <= 2600) {
      const pr = this.probe(grid, unknown, 4);
      if (pr === 0) return null;
      if (pr === -1) return null;
      if (unknown.count === 0) return grid;
    }

    for (;;) {
      if (!this.tick(0)) return null;
      const pick = this.pickBranchLine(grid);
      if (pick === null) return grid;
      if (pick.count === 0) return null;

      let survivors;
      if (pick.count <= FILTER_MAX) {
        const len = this.readLine(grid, pick.id);
        const lineCells = Int8Array.from(this.lineBuf.subarray(0, len));
        const placements = [];
        enumeratePlacements(lineCells, this.cluesFor(pick.id), FILTER_MAX, placements);
        if (placements.length === 0) return null;
        survivors = this.filterPlacements(grid, unknown, pick.id, placements);
      } else {
        // Too many placements: probe a single unknown cell of that line.
        const len = this.readLine(grid, pick.id);
        let r = -1;
        let c = -1;
        for (let i = 0; i < len; i++) {
          if (this.lineBuf[i] === 0) {
            if (pick.id < this.H) {
              r = pick.id;
              c = i;
            } else {
              r = i;
              c = pick.id - this.H;
            }
            break;
          }
        }
        if (r < 0) return null;
        survivors = this.filterCell(grid, unknown, r, c);
      }
      if (survivors === null) return null; // budget out
      if (survivors.length === 0) return null; // contradiction
      if (survivors.length === 1) {
        grid = survivors[0].grid;
        unknown = survivors[0].unknown;
        if (unknown.count === 0) return grid;
        continue;
      }
      const forced = this.intersectForced(survivors, grid);
      if (forced.length === 0) {
        // Branch on the survivors (already fully propagated).
        for (const s of survivors) {
          const res = this.search(s.grid, s.unknown, true, depth + 1);
          if (res !== null) return res;
        }
        return null;
      }
      for (const f of forced) {
        grid[f.r * this.W + f.c] = f.v;
        unknown.count--;
      }
      if (!this.tick(1)) return null;
      if (!this.propagate(grid, unknown, this.crossingSeeds(forced))) return null;
      if (unknown.count === 0) return grid;
    }
  }

  solve() {
    const grid = new Int8Array(this.W * this.H);
    const unknown = { count: this.W * this.H };
    const res = this.search(grid, unknown, false, 0);
    // Fallback: a format-valid grid (partials as empty) so the instance is
    // always answered even if the search budget ran out.
    const out = res !== null ? res : grid;
    return { grid: out, solved: res !== null, nodes: this.nodes };
  }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
function gridText(W, H, grid) {
  const rows = [];
  for (let r = 0; r < H; r++) {
    let s = '';
    for (let c = 0; c < W; c++) s += grid[r * W + c] === 1 ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

// One deterministic work budget for the whole set, counted in solver nodes
// (never wall-clock time, so two runs always agree).
const shared = { nodes: 0, limit: 400000 };
const ids = readdirSync(IN_DIR).sort();
for (const id of ids) {
  const puzzle = parsePuzzle(readFileSync(join(IN_DIR, id, 'puzzle.txt'), 'utf8'));
  const area = puzzle.W * puzzle.H;
  // Node budget scales with area.
  // Large dense puzzles cannot be finished by this search: their lines
  // have ~10^5-10^6 placements, so propagation and probing force nothing
  // and the tree is enormous. Give them a small budget so they fail fast
  // instead of eating the whole 60 s wall; the small/medium ones, which
  // do solve, get a generous budget.
  const nodeBudget = area > 2600 ? 1500 : 8000 + 14 * area;
  const solver = new Solver(puzzle, nodeBudget, shared);
  const { grid, solved, nodes } = solver.solve();
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), gridText(puzzle.W, puzzle.H, grid));
  // Deterministic diagnostics to stderr (never into the answer files).
  process.stderr.write(`${id} ${puzzle.W}x${puzzle.H} solved=${solved ? 1 : 0} nodes=${nodes}\n`);
}
