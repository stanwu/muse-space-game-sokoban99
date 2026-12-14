#!/usr/bin/env python3
"""Independently verify every shipped Sokoban level is solvable.

Parses the level rows straight out of the artifact source
(client/src/game.ts first 10 + client/src/levels-generated.ts 11-99),
solves each with the A* push solver, and prints a summary. Exits
non-zero unless all 99 pass.
"""
import json
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from generate_levels import Board  # noqa: E402

BASE = str(pathlib.Path(__file__).resolve().parent.parent / "space/client/src")


def parse_levels(path):
    text = open(path).read()
    levels = []
    # each level is a [ ... ] block of quoted XSB rows
    for block in re.findall(r"\[\s*\n((?:\s*\"[^\"]*\",?\s*\n)+)\s*\]", text):
        rows = re.findall(r'"([^"]*)"', block)
        if rows and all(set(r) <= set("#@$.+* ") for r in rows):
            levels.append(rows)
    return levels


def solve_level(rows):
    h = len(rows)
    w = max(len(r) for r in rows)
    walls, goals, boxes, player = set(), set(), set(), None
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            c = (x, y)
            if ch == "#":
                walls.add(c)
            elif ch == ".":
                goals.add(c)
            elif ch == "$":
                boxes.add(c)
            elif ch == "*":
                boxes.add(c); goals.add(c)
            elif ch == "@":
                player = c
            elif ch == "+":
                player = c; goals.add(c)
    floor = {(x, y) for x in range(w) for y in range(h)} - walls
    assert player is not None, "no player"
    assert len(boxes) == len(goals), f"boxes {len(boxes)} != goals {len(goals)}"
    assert not boxes <= goals, "starts already cleared"
    board = Board(walls, floor, goals, w, h)
    min_pushes, expansions = board.solve(player, boxes, cap=2_000_000)
    return {
        "size": f"{w}x{h}", "boxes": len(boxes),
        "min_pushes": min_pushes, "expansions": expansions,
    }


def main():
    levels = parse_levels(f"{BASE}/game.ts") + parse_levels(
        f"{BASE}/levels-generated.ts")
    print(f"parsed {len(levels)} levels")
    results = []
    failed = []
    for i, rows in enumerate(levels, 1):
        try:
            r = solve_level(rows)
        except AssertionError as e:
            r = {"size": "?", "boxes": 0, "min_pushes": None,
                 "expansions": 0, "error": str(e)}
        r["level"] = i
        results.append(r)
        status = "OK " if r["min_pushes"] is not None else "FAIL"
        if r["min_pushes"] is None:
            failed.append(i)
        print(f"{status} NO.{i:02d} {r['size']} boxes={r['boxes']} "
              f"min_pushes={r['min_pushes']} expansions={r['expansions']}")
    bands = [(1, 10), (11, 30), (31, 60), (61, 85), (86, 99)]
    print("\nsummary:")
    for a, b in bands:
        seg = [r for r in results if a <= r["level"] <= b]
        pushes = [r["min_pushes"] for r in seg if r["min_pushes"] is not None]
        print(f"  {a}-{b}: {len(pushes)}/{len(seg)} solvable, "
              f"min pushes {min(pushes)}-{max(pushes)}" if pushes else
              f"  {a}-{b}: none solvable")
    print(f"total: {len(results) - len(failed)}/{len(results)} solvable")
    with open(str(pathlib.Path(__file__).resolve().parent / "levels-verification.json"),
              "w") as f:
        json.dump(results, f, indent=1)
    sys.exit(1 if failed or len(results) != 99 else 0)


if __name__ == "__main__":
    main()
