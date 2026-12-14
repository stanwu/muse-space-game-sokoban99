// Procedural pixel-art rendering on canvas. No image assets:
// walls, floor, goals, crates, and the worker are all drawn from
// palette colors and small pixel maps, 16x16 internal pixels per tile.

import type { Board, Dir, Pos } from "./game";
import { key } from "./game";

export type ThemeName = "dmg" | "color";

export interface Palette {
  page: string;
  pageInk: string;
  panel: string;
  bezel: string;
  screen: string;
  ink: string;
  dim: string;
  button: string;
  buttonText: string;
  buttonAlt: string;
  dpad: string;
  dpadText: string;
  floor: string;
  floorSpeck: string;
  wallFace: string;
  wallFaceAlt: string;
  wallMortar: string;
  wallHi: string;
  goal: string;
  goalCenter: string;
  boxFace: string;
  boxEdge: string;
  boxCross: string;
  boxHi: string;
  boxGoalFace: string;
  boxGoalEdge: string;
  boxGoalCross: string;
  skin: string;
  hair: string;
  shirt: string;
  shirtShade: string;
  pants: string;
  outline: string;
}

// Original Game Boy DMG four shades, used for everything in dmg theme.
const DMG_DARKEST = "#0f380f";
const DMG_DARK = "#306230";
const DMG_LIGHT = "#8bac0f";
const DMG_LIGHTEST = "#9bbc0f";

export const PALETTES: Record<ThemeName, Palette> = {
  dmg: {
    page: DMG_DARK,
    pageInk: DMG_LIGHTEST,
    panel: DMG_LIGHTEST,
    bezel: DMG_DARKEST,
    screen: DMG_LIGHTEST,
    ink: DMG_DARKEST,
    dim: DMG_DARK,
    button: DMG_DARK,
    buttonText: DMG_LIGHTEST,
    buttonAlt: DMG_LIGHT,
    dpad: DMG_DARKEST,
    dpadText: DMG_LIGHT,
    floor: DMG_LIGHTEST,
    floorSpeck: DMG_LIGHT,
    wallFace: DMG_DARK,
    wallFaceAlt: DMG_DARKEST,
    wallMortar: DMG_DARKEST,
    wallHi: DMG_DARK,
    goal: DMG_DARKEST,
    goalCenter: DMG_DARKEST,
    boxFace: DMG_LIGHT,
    boxEdge: DMG_DARKEST,
    boxCross: DMG_DARKEST,
    boxHi: DMG_LIGHTEST,
    boxGoalFace: DMG_DARKEST,
    boxGoalEdge: DMG_DARKEST,
    boxGoalCross: DMG_LIGHTEST,
    skin: DMG_LIGHTEST,
    hair: DMG_DARKEST,
    shirt: DMG_DARK,
    shirtShade: DMG_DARKEST,
    pants: DMG_DARKEST,
    outline: DMG_DARKEST,
  },
  color: {
    page: "#e9dcb2",
    pageInk: "#46381c",
    panel: "#f6ecc9",
    bezel: "#5d612e",
    screen: "#f3e6bd",
    ink: "#46381c",
    dim: "#7a6a42",
    button: "#7d8142",
    buttonText: "#f8f0d2",
    buttonAlt: "#c9b678",
    dpad: "#5d612e",
    dpadText: "#f0e2b6",
    floor: "#e9d8a6",
    floorSpeck: "#d3ba7c",
    wallFace: "#8f9455",
    wallFaceAlt: "#83884c",
    wallMortar: "#64682f",
    wallHi: "#a9ae70",
    goal: "#e58aa5",
    goalCenter: "#cf6589",
    boxFace: "#e09543",
    boxEdge: "#8a4f1d",
    boxCross: "#8a4f1d",
    boxHi: "#f2b56e",
    boxGoalFace: "#6e3b1e",
    boxGoalEdge: "#47240f",
    boxGoalCross: "#e8c39a",
    skin: "#f2c894",
    hair: "#26221e",
    shirt: "#f7f3e8",
    shirtShade: "#d8d2c0",
    pants: "#3a5f9e",
    outline: "#26221e",
  },
};

export const TILE = 16;

function hash(x: number, y: number, salt: number): number {
  let h = (x * 374761393 + y * 668265263 + salt * 2246822519) | 0;
  h = (h ^ (h >> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function drawFloorTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  pal: Palette,
) {
  ctx.fillStyle = pal.floor;
  ctx.fillRect(x * TILE, y * TILE, TILE, TILE);
  ctx.fillStyle = pal.floorSpeck;
  for (let i = 0; i < 4; i++) {
    const sx = Math.floor(hash(x, y, i * 2) * 14) + 1;
    const sy = Math.floor(hash(x, y, i * 2 + 1) * 14) + 1;
    ctx.fillRect(x * TILE + sx, y * TILE + sy, 1, 1);
  }
}

function drawWallTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  pal: Palette,
) {
  // Small running-bond bricks, continuous across tiles because the
  // pattern is computed from global pixel coordinates.
  for (let py = 0; py < TILE; py++) {
    const gy = y * TILE + py;
    const brickRow = Math.floor(gy / 4);
    const mortarRow = gy % 4 === 3;
    for (let px = 0; px < TILE; px++) {
      const gx = x * TILE + px;
      const offset = brickRow % 2 === 0 ? 0 : 4;
      const mortarCol = (gx + offset) % 8 === 7;
      let color: string;
      if (mortarRow || mortarCol) {
        color = pal.wallMortar;
      } else if (gy % 4 === 0) {
        color = pal.wallHi;
      } else {
        const brickId = Math.floor((gx + offset) / 8) + brickRow * 31;
        color = brickId % 3 === 0 ? pal.wallFaceAlt : pal.wallFace;
      }
      ctx.fillStyle = color;
      ctx.fillRect(gx, gy, 1, 1);
    }
  }
}

function drawGoal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  pal: Palette,
  theme: ThemeName,
) {
  const cx = x * TILE + 8;
  const cy = y * TILE + 8;
  if (theme === "dmg") {
    // Small dark dot, like the handheld original.
    ctx.fillStyle = pal.goal;
    ctx.fillRect(cx - 2, cy - 2, 4, 4);
    ctx.fillRect(cx - 1, cy - 3, 2, 1);
    ctx.fillRect(cx - 1, cy + 2, 2, 1);
    ctx.fillRect(cx - 3, cy - 1, 1, 2);
    ctx.fillRect(cx + 2, cy - 1, 1, 2);
  } else {
    // Pink disc.
    ctx.fillStyle = pal.goal;
    const rows: [number, number][] = [
      [-4, 4],
      [-3, 7],
      [-2, 9],
      [-1, 9],
      [0, 9],
      [1, 9],
      [2, 9],
      [3, 7],
      [4, 4],
    ];
    for (const [dy, w] of rows) {
      ctx.fillRect(cx - Math.floor(w / 2), cy + dy, w, 1);
    }
    ctx.fillStyle = pal.goalCenter;
    ctx.fillRect(cx - 1, cy - 1, 3, 3);
  }
}

/** Static layer: floor, walls, goals. Redrawn only on level/theme change. */
export function drawStaticLayer(
  board: Board,
  pal: Palette,
  theme: ThemeName,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = board.width * TILE;
  canvas.height = board.height * TILE;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = pal.screen;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < board.height; y++) {
    for (let x = 0; x < board.width; x++) {
      if (board.walls.has(`${x},${y}`)) {
        drawWallTile(ctx, x, y, pal);
      } else {
        drawFloorTile(ctx, x, y, pal);
        if (board.goals.has(`${x},${y}`)) drawGoal(ctx, x, y, pal, theme);
      }
    }
  }
  return canvas;
}

function drawBox(
  ctx: CanvasRenderingContext2D,
  fx: number,
  fy: number,
  onGoal: boolean,
  pal: Palette,
) {
  const x = Math.round(fx * TILE);
  const y = Math.round(fy * TILE);
  const face = onGoal ? pal.boxGoalFace : pal.boxFace;
  const edge = onGoal ? pal.boxGoalEdge : pal.boxEdge;
  const cross = onGoal ? pal.boxGoalCross : pal.boxCross;
  ctx.fillStyle = edge;
  ctx.fillRect(x + 1, y + 1, 14, 14);
  ctx.fillStyle = face;
  ctx.fillRect(x + 3, y + 3, 10, 10);
  if (!onGoal) {
    ctx.fillStyle = pal.boxHi;
    ctx.fillRect(x + 3, y + 3, 10, 2);
  }
  // X cross brace.
  ctx.fillStyle = cross;
  for (let i = 0; i < 10; i++) {
    ctx.fillRect(x + 3 + i, y + 3 + i, 2, 2);
    ctx.fillRect(x + 12 - i, y + 3 + i, 2, 2);
  }
  ctx.fillStyle = face;
  ctx.fillRect(x + 7, y + 7, 2, 2);
}

// Worker sprite, 12 wide x 14 tall. K hair/outline, S skin,
// W shirt, w shirt shade, B pants, O shoes.
const SPRITE_FRONT = [
  "..KKKKKKKK..",
  ".KKKKKKKKKK.",
  ".KKSSSSSSKK.",
  "..SSSSSSSS..",
  "..SKSSSSKS..",
  "..SSSSSSSS..",
  "...SSSSSS...",
  ".WWWWWWWWWW.",
  "SWWWWWWWWWWS",
  "SWWwwwwwwWWS",
  ".BBBBBBBBBB.",
  ".BBBB..BBBB.",
  ".BBBB..BBBB.",
  ".OOOO..OOOO.",
];
const SPRITE_BACK = [
  "..KKKKKKKK..",
  ".KKKKKKKKKK.",
  ".KKKKKKKKKK.",
  "..KKKKKKKK..",
  "..KKKKKKKK..",
  "..KKKKKKKK..",
  "...SSSSSS...",
  ".WWWWWWWWWW.",
  "SWWWWWWWWWWS",
  "SWWwwwwwwWWS",
  ".BBBBBBBBBB.",
  ".BBBB..BBBB.",
  ".BBBB..BBBB.",
  ".OOOO..OOOO.",
];
const SPRITE_SIDE = [
  "..KKKKKKKK..",
  ".KKKKKKKKKK.",
  ".KKKSSSSSK..",
  "..SSSSSSSS..",
  "..SSSSSSKS..",
  "..SSSSSSSS..",
  "...SSSSSS...",
  ".WWWWWWWWW..",
  "..WWWWWWWS..",
  "..WWwwww....",
  ".BBBBBBBB...",
  ".BBBB.BBBB..",
  "..BBB...BBB.",
  ".OOOO...OOOO",
];

function drawPlayer(
  ctx: CanvasRenderingContext2D,
  fx: number,
  fy: number,
  facing: Dir,
  pal: Palette,
  bob: number,
) {
  const sprite =
    facing === "up"
      ? SPRITE_BACK
      : facing === "down"
        ? SPRITE_FRONT
        : SPRITE_SIDE;
  const flip = facing === "left";
  const colors: Record<string, string> = {
    K: pal.hair,
    S: pal.skin,
    W: pal.shirt,
    w: pal.shirtShade,
    B: pal.pants,
    O: pal.outline,
  };
  const ox = Math.round(fx * TILE) + 2;
  const oy = Math.round(fy * TILE) + 2 - bob;
  // Soft contact shadow.
  ctx.fillStyle = pal.floorSpeck;
  ctx.fillRect(ox + 1, Math.round(fy * TILE) + 14, 10, 2);
  sprite.forEach((row, ry) => {
    [...row].forEach((ch, rx) => {
      const color = colors[ch];
      if (!color) return;
      const px = flip ? ox + (11 - rx) : ox + rx;
      ctx.fillStyle = color;
      ctx.fillRect(px, oy + ry, 1, 1);
    });
  });
}

export interface FloatPos {
  x: number;
  y: number;
}

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  staticLayer: HTMLCanvasElement,
  board: Board,
  pal: Palette,
  player: FloatPos,
  boxes: FloatPos[],
  facing: Dir,
  bob: number,
) {
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(staticLayer, 0, 0);
  boxes.forEach((b) => {
    const onGoal = board.goals.has(key({ x: Math.round(b.x), y: Math.round(b.y) } as Pos));
    drawBox(ctx, b.x, b.y, onGoal, pal);
  });
  drawPlayer(ctx, player.x, player.y, facing, pal, bob);
}
