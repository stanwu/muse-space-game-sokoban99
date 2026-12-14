#!/usr/bin/env python3
"""Generate original Sokoban levels 11-99 for the tui-xiang-zi space.

Method: reverse play (start with every box on a goal, then randomly
pull boxes away) guarantees a solution exists. Each candidate is then
measured with an A* push solver (dead-square pruning + matching
heuristic over single-box push distances); only candidates whose
minimum pushes fall in the target difficulty band are kept.
Deterministic: fixed seeds, same output every run.
"""
import heapq
import itertools
import json
import random
import sys
from collections import deque

DIRS = [(0, -1), (0, 1), (-1, 0), (1, 0)]


# ---------------------------------------------------------------- solver
class Board:
    def __init__(self, walls, floor, goals, w, h):
        self.walls, self.floor, self.goals = walls, floor, goals
        self.w, self.h = w, h
        self.live, self.dist = self._live_and_dist()
        self._hcache = {}

    def _live_and_dist(self):
        # dist[goal][cell] = min pushes to bring a lone box from cell to goal.
        dist = {}
        live = set(self.goals)
        for g in self.goals:
            d = {g: 0}
            q = deque([g])
            while q:
                x, y = q.popleft()
                for dx, dy in DIRS:
                    # box was at (x-dx, y-dy), pushed in (dx,dy); player stood
                    # at (x-2dx, y-2dy)
                    prev = (x - dx, y - dy)
                    stand = (x - 2 * dx, y - 2 * dy)
                    if prev in self.floor and stand in self.floor and prev not in d:
                        d[prev] = d[(x, y)] + 1
                        q.append(prev)
            dist[g] = d
            live |= set(d)
        return live, dist

    def reachable(self, player, boxes):
        seen = {player}
        q = deque([player])
        while q:
            x, y = q.popleft()
            for dx, dy in DIRS:
                n = (x + dx, y + dy)
                if n in self.floor and n not in boxes and n not in seen:
                    seen.add(n)
                    q.append(n)
        return seen

    def heuristic(self, boxes):
        # Min-cost matching boxes -> goals over lone-box push distances.
        key = tuple(boxes)
        if key in self._hcache:
            return self._hcache[key]
        goals = list(self.goals)
        n = len(boxes)
        cost = [[self.dist[g].get(b, 999) for g in goals] for b in boxes]
        best = [10 ** 9] * (1 << n)
        best[0] = 0
        for mask in range(1 << n):
            i = bin(mask).count("1")  # next box index
            if i >= n or best[mask] >= 10 ** 9:
                continue
            for j in range(n):
                if not mask & (1 << j):
                    nm = mask | (1 << j)
                    v = best[mask] + cost[i][j]
                    if v < best[nm]:
                        best[nm] = v
        result = best[(1 << n) - 1]
        self._hcache[key] = result
        return result

    def solve(self, player, boxes, cap=250_000):
        """Return (min_pushes, expansions) or (None, expansions).

        Bitmask A*: state = (boxes_mask, canonical player-region cell).
        """
        w, h = self.w, self.h
        idx = lambda c: c[1] * w + c[0]
        floor_mask = 0
        for c in self.floor:
            floor_mask |= 1 << idx(c)
        goals_mask = 0
        for c in self.goals:
            goals_mask |= 1 << idx(c)
        live_mask = 0
        for c in self.live:
            live_mask |= 1 << idx(c)
        boxes_mask = 0
        for c in boxes:
            boxes_mask |= 1 << idx(c)
        if boxes_mask & ~goals_mask == 0:
            return 0, 0
        if boxes_mask & ~live_mask:
            return None, 0
        not_left = not_right = 0
        for y in range(h):
            for x in range(w):
                if x > 0:
                    not_left |= 1 << (y * w + x)
                if x < w - 1:
                    not_right |= 1 << (y * w + x)
        # push options per box cell: (stand_bit, dest_bit)
        options = {}
        for (x, y) in self.floor:
            opts = []
            for dx, dy in DIRS:
                stand = (x - dx, y - dy)
                dest = (x + dx, y + dy)
                if stand in self.floor and dest in self.floor \
                        and dest in self.live:
                    opts.append((1 << idx(stand), 1 << idx(dest)))
            options[1 << idx((x, y))] = opts
        coords = [(i % w, i // w) for i in range(w * h)]

        def flood(player_bit, bx):
            region = player_bit
            free = floor_mask & ~bx
            while True:
                expanded = region | ((region & not_right) << 1) \
                    | ((region & not_left) >> 1) | (region << w) | (region >> w)
                expanded &= free
                if expanded == region:
                    return region
                region = expanded

        def canon(region):
            return (region & -region).bit_length() - 1

        hcache = {}

        def heur(bx):
            v = hcache.get(bx)
            if v is not None:
                return v
            cells = []
            m = bx
            while m:
                bit = m & -m
                cells.append(coords[bit.bit_length() - 1])
                m ^= bit
            v = self.heuristic(cells)
            hcache[bx] = v
            return v

        h0 = heur(boxes_mask)
        if h0 >= 999:
            return None, 0
        player_bit = 1 << idx(player)
        start = (boxes_mask, canon(flood(player_bit, boxes_mask)))
        pq = [(h0, 0, start, player_bit)]
        seen = {start: 0}
        expansions = 0
        while pq:
            _f, g, (bx, _c), pl = heapq.heappop(pq)
            if bx & ~goals_mask == 0:
                return g, expansions
            expansions += 1
            if expansions > cap:
                return None, expansions
            region = flood(pl, bx)
            m = bx
            while m:
                bit = m & -m
                m ^= bit
                for stand_bit, dest_bit in options[bit]:
                    if not region & stand_bit:
                        continue
                    if bx & dest_bit:
                        continue
                    nb = (bx ^ bit) | dest_bit
                    state = (nb, canon(flood(bit, nb)))
                    ng = g + 1
                    if seen.get(state, 10 ** 9) <= ng:
                        continue
                    seen[state] = ng
                    hh = heur(nb)
                    if hh >= 999:
                        continue
                    heapq.heappush(pq, (ng + hh, ng, state, bit))
        return None, expansions


# ------------------------------------------------------------- generation
def make_room(rng, w, h, wall_density):
    walls = set()
    for x in range(w):
        walls.add((x, 0)); walls.add((x, h - 1))
    for y in range(h):
        walls.add((0, y)); walls.add((w - 1, y))
    interior = [(x, y) for x in range(1, w - 1) for y in range(1, h - 1)]
    target = int(len(interior) * wall_density)
    style = rng.choice(["pillars", "bars", "rooms", "mixed"])
    tries = 0
    while len(walls) - (2 * w + 2 * h - 4) < target and tries < 300:
        tries += 1
        if style == "pillars" or (style == "mixed" and rng.random() < 0.5):
            walls.add(rng.choice(interior))
        elif style == "bars" or style == "mixed":
            x, y = rng.choice(interior)
            dx, dy = rng.choice(DIRS)
            for i in range(rng.randint(2, 3)):
                c = (x + dx * i, y + dy * i)
                if c in interior:
                    walls.add(c)
        else:  # rooms: partial divider with a gap
            if rng.random() < 0.5:
                x = rng.randint(2, w - 3)
                gap = rng.randint(1, h - 2)
                for y in range(1, h - 1):
                    if y != gap and rng.random() < 0.85:
                        walls.add((x, y))
            else:
                y = rng.randint(2, h - 3)
                gap = rng.randint(1, w - 2)
                for x in range(1, w - 1):
                    if x != gap and rng.random() < 0.85:
                        walls.add((x, y))
    floor = {(x, y) for x in range(w) for y in range(h)} - walls
    # floor must be one connected region
    start = next(iter(floor))
    seen = {start}
    q = deque([start])
    while q:
        x, y = q.popleft()
        for dx, dy in DIRS:
            n = (x + dx, y + dy)
            if n in floor and n not in seen:
                seen.add(n); q.append(n)
    if seen != floor:
        return None
    return walls, floor


def reverse_play(rng, board, goals, pulls):
    boxes = set(goals)
    free = [c for c in board.floor if c not in boxes]
    if not free:
        return None
    player = rng.choice(free)
    done = 0
    attempts = 0
    while done < pulls and attempts < pulls * 30:
        attempts += 1
        region = board.reachable(player, boxes)
        options = []
        for b in boxes:
            for dx, dy in DIRS:
                # pull box toward (dx,dy): player stands at b+d, steps to b+2d
                stand = (b[0] + dx, b[1] + dy)
                land = (b[0] + 2 * dx, b[1] + 2 * dy)
                if stand in region and land in board.floor and land not in boxes:
                    options.append((b, stand, land))
        if not options:
            break
        # Disperse: prefer pulls that move a box farther from every goal,
        # so pulls do not mostly undo each other.
        def score(opt):
            _b, stand, _land = opt
            d = min(board.dist[g].get(stand, 99) for g in board.goals)
            return d + rng.random() * 2.5 - (4 if stand in board.goals else 0)
        if rng.random() < 0.85:
            b, stand, land = max(options, key=score)
        else:
            b, stand, land = rng.choice(options)
        boxes.remove(b)
        boxes.add(stand)
        player = land
        done += 1
        # random reposition sometimes for variety
        if rng.random() < 0.3:
            region = board.reachable(player, boxes)
            player = rng.choice(sorted(region))
    return player, boxes, done


def to_xsb(w, h, walls, goals, boxes, player):
    rows = []
    for y in range(h):
        row = ""
        for x in range(w):
            c = (x, y)
            if c in walls:
                row += "#"
            elif c == player:
                row += "+" if c in goals else "@"
            elif c in boxes:
                row += "*" if c in goals else "$"
            elif c in goals:
                row += "."
            else:
                row += " "
        rows.append(row.rstrip())
    return rows


BANDS = [
    # (first, last, boxes range, size range, wall density, pulls, min-push range)
    (11, 30, (2, 3), (8, 10, 6, 8), 0.10, 26, (6, 15)),
    (31, 60, (3, 4), (9, 11, 7, 9), 0.12, 44, (12, 24)),
    (61, 85, (5, 6), (11, 13, 9, 11), 0.12, 100, (16, 28)),
    (86, 99, (5, 6), (12, 13, 10, 11), 0.12, 120, (20, 34)),
]


def candidate(rng, band):
    _first, _last, (bmin, bmax), (wmin, wmax, hmin, hmax), density, pulls, (pmin, pmax) = band
    w = rng.randint(wmin, wmax)
    h = rng.randint(hmin, hmax)
    room = make_room(rng, w, h, density * rng.uniform(0.6, 1.5))
    if not room:
        return None
    walls, floor = room
    nboxes = rng.randint(bmin, bmax)
    # goals: live cells, prefer some near walls, spread out
    probe = Board(walls, floor, set(), w, h)
    cells = sorted(floor)
    if len(cells) < nboxes * 4:
        return None
    goals = set()
    shuffled = cells[:]
    rng.shuffle(shuffled)
    # Often cluster goals into a storage area: boxes must travel far and
    # be ordered, which is where real difficulty comes from.
    anchor = rng.choice(cells) if rng.random() < 0.65 else None
    if anchor:
        shuffled.sort(key=lambda c: abs(c[0] - anchor[0]) + abs(c[1] - anchor[1])
                      + rng.random() * 3)
    for c in shuffled:
        if len(goals) >= nboxes:
            break
        if not anchor and any(
                abs(c[0] - g[0]) + abs(c[1] - g[1]) < 2 for g in goals):
            continue
        goals.add(c)
    if len(goals) < nboxes:
        return None
    board = Board(walls, floor, goals, w, h)
    # every goal must be reachable by a lone box from somewhere useful:
    # most floor should be live, else the room is a trap farm
    if len(board.live) < len(floor) * 0.55:
        return None
    result = reverse_play(rng, board, goals, int(pulls * rng.uniform(0.8, 1.4)))
    if not result:
        return None
    player, boxes, done = result
    if done < pulls * 0.5:
        return None
    on_goal = len(boxes & goals)
    if on_goal >= nboxes:  # already cleared
        return None
    if nboxes >= 3 and on_goal > nboxes - 2:
        return None
    if len(board.reachable(player, boxes)) < 4:
        return None
    h0 = board.heuristic(sorted(boxes))
    if h0 > pmax - 1 or h0 < pmin - 5:
        return None
    min_pushes, expansions = board.solve(player, boxes, cap=9_000)
    if min_pushes is None or not (pmin <= min_pushes <= pmax):
        return None
    rows = to_xsb(w, h, walls, goals, boxes, player)
    sig = (tuple(sorted(walls)), tuple(sorted(goals)), tuple(sorted(boxes)))
    return {
        "rows": rows, "w": w, "h": h, "boxes": nboxes,
        "min_pushes": min_pushes, "expansions": expansions,
        "on_goal": on_goal, "sig": sig,
        "wall_sig": (tuple(sorted(walls)), tuple(sorted(goals))),
    }


def main():
    chosen = []
    report = []
    bands = BANDS
    if len(sys.argv) > 3:
        bands = [BANDS[int(sys.argv[3])]]
    for band in bands:
        first, last = band[0], band[1]
        need = last - first + 1
        rng = random.Random(20261213 + first + int(__import__("os").environ.get("GEN_SEED", "0")))
        pool = []
        seen_sig = set()
        seen_wall = set()
        attempts = 0
        while len(pool) < int(need * (3 if first < 61 else 1.6)) and attempts < 60000:
            attempts += 1
            c = candidate(rng, band)
            if not c or c["sig"] in seen_sig or c["wall_sig"] in seen_wall:
                continue
            seen_sig.add(c["sig"])
            seen_wall.add(c["wall_sig"])
            pool.append(c)
        print(f"band {first}-{last}: pool {len(pool)} from {attempts} attempts",
              file=sys.stderr)
        if len(pool) < need:
            print(f"ERROR: not enough candidates for band {first}-{last}",
                  file=sys.stderr)
            sys.exit(1)
        # ascending difficulty, evenly spaced across the pool
        pool.sort(key=lambda c: (c["min_pushes"], c["expansions"]))
        picks = [pool[round(i * (len(pool) - 1) / max(need - 1, 1))]
                 for i in range(need)]
        # guarantee uniqueness after spacing
        uniq, used = [], set()
        for p in picks:
            if id(p) not in used:
                uniq.append(p); used.add(id(p))
        for p in pool:
            if len(uniq) >= need:
                break
            if id(p) not in used:
                uniq.append(p); used.add(id(p))
        uniq.sort(key=lambda c: (c["min_pushes"], c["expansions"]))
        for i, c in enumerate(uniq):
            level = first + i
            chosen.append((level, c))
            report.append({
                "level": level, "size": f"{c['w']}x{c['h']}",
                "boxes": c["boxes"], "min_pushes": c["min_pushes"],
                "expansions": c["expansions"], "on_goal": c["on_goal"],
            })
    if len(sys.argv) > 3:
        data = [{"level": lv, "rows": c["rows"], "boxes": c["boxes"],
                 "min_pushes": c["min_pushes"],
                 "expansions": c["expansions"], "on_goal": c["on_goal"],
                 "size": f"{c['w']}x{c['h']}"} for lv, c in chosen]
        with open(sys.argv[1], "w") as f:
            json.dump(data, f)
        print(f"band done: {len(data)} levels", file=sys.stderr)
        return
    # emit TS
    out = [
        "// Levels 11-99, generated by ~/workspace/games/sokoban/generate_levels.py",
        "// (reverse-play generation + A* push solver verification; original",
        "// layouts, not copied from any existing level set). The comment on",
        "// each level is its solver-verified minimum number of pushes.",
        "",
        "export const GENERATED_LEVELS: string[][] = [",
    ]
    for level, c in chosen:
        out.append(
            f"  // NO.{level} - {c['boxes']} boxes, min {c['min_pushes']} pushes"
        )
        out.append("  [")
        for row in c["rows"]:
            out.append(f"    {json.dumps(row)},")
        out.append("  ],")
    out.append("];")
    out.append("")
    with open(sys.argv[1], "w") as f:
        f.write("\n".join(out))
    with open(sys.argv[2], "w") as f:
        json.dump(report, f, indent=1)
    print(f"wrote {len(chosen)} levels", file=sys.stderr)


if __name__ == "__main__":
    main()
