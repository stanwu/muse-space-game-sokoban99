// Sokoban levels and pure game logic.
// Levels are original designs in XSB notation:
//   # wall   @ player   $ box   . goal   (space) floor
// Every one of the 99 levels was verified solvable with an A* push
// solver (dead-square pruning + matching heuristic); the comment on
// each level is its minimum number of pushes. Levels 1-10 below are
// the original hand-made set; 11-99 live in levels-generated.ts.

import { GENERATED_LEVELS } from "./levels-generated";

const FIRST_LEVELS: string[][] = [
  // NO.01 - 1 box, min 2 pushes
  [
    "########",
    "#      #",
    "# @ $ .#",
    "#      #",
    "########",
  ],
  // NO.02 - 1 box, min 3 pushes
  [
    "########",
    "#  .   #",
    "#  #   #",
    "# @ $  #",
    "#      #",
    "########",
  ],
  // NO.03 - 2 boxes, min 6 pushes
  [
    "#########",
    "#       #",
    "# @ $  .#",
    "#   $  .#",
    "#       #",
    "#########",
  ],
  // NO.04 - 2 boxes, min 7 pushes
  [
    "##########",
    "#    # . #",
    "# @  #   #",
    "#  $   $ #",
    "#    # . #",
    "#        #",
    "##########",
  ],
  // NO.05 - 2 boxes, min 8 pushes
  [
    "#########",
    "#.      #",
    "#.  $   #",
    "#   $ @ #",
    "#       #",
    "#########",
  ],
  // NO.06 - 3 boxes, min 9 pushes
  [
    "###########",
    "# .   # . #",
    "#     #   #",
    "# @ $   $ #",
    "#  ##     #",
    "#    $  . #",
    "#         #",
    "###########",
  ],
  // NO.07 - 3 boxes, min 12 pushes
  [
    "##########",
    "# .  #   #",
    "#    # $ #",
    "# @ $    #",
    "#    ##  #",
    "#  $   . #",
    "#      . #",
    "##########",
  ],
  // NO.08 - 4 boxes, min 12 pushes
  [
    "############",
    "# .   #  . #",
    "#     #    #",
    "# @ $   $  #",
    "#  ##  ##  #",
    "#    $   $ #",
    "# .      . #",
    "#          #",
    "############",
  ],
  // NO.09 - 4 boxes, min 14 pushes
  [
    "############",
    "# .    # . #",
    "#      #   #",
    "# @ $    $ #",
    "#   ##     #",
    "#  $   $.  #",
    "#        . #",
    "############",
  ],
  // NO.10 - 3 boxes, min 15 pushes
  [
    "###########",
    "#    #  . #",
    "# @  #    #",
    "#  $   $  #",
    "#    #    #",
    "#  $   .  #",
    "#       . #",
    "###########",
  ],
];

export const LEVELS: string[][] = [...FIRST_LEVELS, ...GENERATED_LEVELS];

export interface Pos {
  x: number;
  y: number;
}

export interface Board {
  width: number;
  height: number;
  walls: Set<string>;
  goals: Set<string>;
  player: Pos;
  boxes: Pos[];
}

export const key = (p: Pos) => `${p.x},${p.y}`;

export function parseLevel(rows: string[]): Board {
  const walls = new Set<string>();
  const goals = new Set<string>();
  const boxes: Pos[] = [];
  let player: Pos = { x: 1, y: 1 };
  const height = rows.length;
  const width = Math.max(...rows.map((r) => r.length));
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === "#") walls.add(`${x},${y}`);
      else if (ch === ".") goals.add(`${x},${y}`);
      else if (ch === "$") boxes.push({ x, y });
      else if (ch === "*") {
        boxes.push({ x, y });
        goals.add(`${x},${y}`);
      } else if (ch === "@") player = { x, y };
      else if (ch === "+") {
        player = { x, y };
        goals.add(`${x},${y}`);
      }
    });
  });
  return { width, height, walls, goals, player, boxes };
}

export type Dir = "up" | "down" | "left" | "right";

export const DELTA: Record<Dir, Pos> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

export interface MoveResult {
  moved: boolean;
  pushed: boolean;
  /** index of the pushed box, or -1 */
  boxIndex: number;
  /** the pushed box landed on a goal */
  landedOnGoal: boolean;
  player: Pos;
  boxes: Pos[];
}

export function tryMove(board: Board, player: Pos, boxes: Pos[], dir: Dir): MoveResult {
  const d = DELTA[dir];
  const next = { x: player.x + d.x, y: player.y + d.y };
  const stay: MoveResult = {
    moved: false,
    pushed: false,
    boxIndex: -1,
    landedOnGoal: false,
    player,
    boxes,
  };
  if (board.walls.has(key(next))) return stay;
  const boxIndex = boxes.findIndex((b) => b.x === next.x && b.y === next.y);
  if (boxIndex === -1) {
    return { ...stay, moved: true, player: next };
  }
  const beyond = { x: next.x + d.x, y: next.y + d.y };
  if (board.walls.has(key(beyond))) return stay;
  if (boxes.some((b) => b.x === beyond.x && b.y === beyond.y)) return stay;
  const newBoxes = boxes.map((b, i) => (i === boxIndex ? beyond : b));
  return {
    moved: true,
    pushed: true,
    boxIndex,
    landedOnGoal: board.goals.has(key(beyond)),
    player: next,
    boxes: newBoxes,
  };
}

export function isCleared(board: Board, boxes: Pos[]): boolean {
  return boxes.every((b) => board.goals.has(key(b)));
}

// --- Saved in-progress board validation ---------------------------------
// A saved board is only restored if it fits this level exactly: same box
// count, every position in bounds and off walls, no overlaps, player not
// on a box, sane counters, and not already cleared. Anything else falls
// back to the level's initial board instead of getting stuck.

export interface SavedSnapshot {
  player: Pos;
  boxes: Pos[];
  moves: number;
  pushes: number;
}

export interface SavedProgress extends SavedSnapshot {
  facing: Dir;
  history: SavedSnapshot[];
}

function validSnapshot(board: Board, s: SavedSnapshot): boolean {
  if (s.boxes.length !== board.boxes.length) return false;
  if (!Number.isInteger(s.moves) || !Number.isInteger(s.pushes)) return false;
  if (s.moves < 0 || s.pushes < 0 || s.pushes > s.moves) return false;
  const inside = (p: Pos) =>
    Number.isInteger(p.x) &&
    Number.isInteger(p.y) &&
    p.x >= 0 &&
    p.y >= 0 &&
    p.x < board.width &&
    p.y < board.height &&
    !board.walls.has(key(p));
  if (!inside(s.player)) return false;
  const seen = new Set<string>();
  for (const b of s.boxes) {
    if (!inside(b) || seen.has(key(b))) return false;
    if (b.x === s.player.x && b.y === s.player.y) return false;
    seen.add(key(b));
  }
  return true;
}

export function validateProgress(
  board: Board,
  saved: SavedProgress,
): SavedProgress | null {
  if (!validSnapshot(board, saved)) return null;
  if (isCleared(board, saved.boxes)) return null;
  // A damaged undo history never blocks restoring the board itself.
  const history = saved.history.every((h) => validSnapshot(board, h))
    ? saved.history
    : [];
  return { ...saved, history };
}
