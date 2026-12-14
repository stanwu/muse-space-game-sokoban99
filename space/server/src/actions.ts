// Actions for the Sokoban game: progress, preferences, and best scores.
// All game logic runs on the client; the server only persists state.

import {
defineAction,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { asc, eq } from "drizzle-orm";
import * as schema from "./schema";

const TOTAL_LEVELS = 99;

const pos = z.object({
  x: z.number().int().min(0).max(63),
  y: z.number().int().min(0).max(63),
});

const snapshot = z.object({
  player: pos,
  boxes: z.array(pos).min(1).max(32),
  moves: z.number().int().min(0).max(100000),
  pushes: z.number().int().min(0).max(100000),
});

// One level's in-progress board, restored exactly on reopen / revisit.
// The client validates it against the level layout before applying.
const progressState = snapshot.extend({
  facing: z.enum(["up", "down", "left", "right"]).default("down"),
  history: z.array(snapshot).max(10000),
});

const stateResponse = z.object({
  currentLevel: z.number(),
  unlockedLevel: z.number(),
  theme: z.enum(["dmg", "color"]),
  soundOn: z.boolean(),
  musicOn: z.boolean(),
  best: z
    .array(
      z.object({
        level: z.number(),
        bestMoves: z.number(),
        bestPushes: z.number(),
      }),
    )
    .max(TOTAL_LEVELS),
  progress: z.array(progressState.extend({ level: z.number() })).max(TOTAL_LEVELS),
});

type StateResponse = z.infer<typeof stateResponse>;

async function readState(ctx: Ctx): Promise<StateResponse> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.gameState)
    .where(eq(schema.gameState.id, 1))
    .limit(1);
  const row = rows[0];
  const best = await db
    .select()
    .from(schema.bestScores)
    .orderBy(asc(schema.bestScores.level));
  const progressRows = await db
    .select()
    .from(schema.levelProgress)
    .orderBy(asc(schema.levelProgress.level));
  // A row that no longer parses is dropped, never fatal: the client
  // falls back to that level's initial board.
  const progress: StateResponse["progress"] = [];
  for (const r of progressRows) {
    try {
      const parsed = progressState.safeParse(JSON.parse(r.state));
      if (parsed.success) progress.push({ level: r.level, ...parsed.data });
    } catch {
      // skip corrupt row
    }
  }
  return {
    currentLevel: row?.currentLevel ?? 1,
    unlockedLevel: row?.unlockedLevel ?? 1,
    theme: row?.theme ?? "dmg",
    soundOn: (row?.soundOn ?? 1) === 1,
    musicOn: (row?.musicOn ?? 0) === 1,
    best: best.map((b) => ({
      level: b.level,
      bestMoves: b.bestMoves,
      bestPushes: b.bestPushes,
    })),
    progress,
  };
}

async function ensureRow(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  await db
    .insert(schema.gameState)
    .values({ id: 1 })
    .onConflictDoNothing();
}

export const Actions = {
  getState: defineAction({
    description:
      "Returns saved progress: current and unlocked level, theme, sound and music settings, and best score per cleared level.",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<StateResponse> {
      return readState(ctx);
    },
  }),

  saveSettings: defineAction({
    description:
      "Saves theme (dmg green-grey or color), sound on/off, and music on/off preferences.",
    request: z.object({
      theme: z.enum(["dmg", "color"]),
      soundOn: z.boolean(),
      musicOn: z.boolean(),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      await ensureRow(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.gameState)
        .set({
          theme: args.theme,
          soundOn: args.soundOn ? 1 : 0,
          musicOn: args.musicOn ? 1 : 0,
          updatedAt: new Date(),
        })
        .where(eq(schema.gameState.id, 1));
      ctx.invalidateQueries();
      return readState(ctx);
    },
  }),

  setCurrentLevel: defineAction({
    description:
      "Remembers which level the player is on so reopening the game resumes there. Only unlocked levels are accepted.",
    request: z.object({
      level: z.number().int().min(1).max(TOTAL_LEVELS),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      await ensureRow(ctx);
      const db = ctx.db<typeof schema>();
      const state = await readState(ctx);
      const level = Math.min(args.level, state.unlockedLevel);
      await db
        .update(schema.gameState)
        .set({ currentLevel: level, updatedAt: new Date() })
        .where(eq(schema.gameState.id, 1));
      ctx.invalidateQueries();
      return readState(ctx);
    },
  }),

  saveProgress: defineAction({
    description:
      "Saves one level's in-progress board (player, boxes, moves, pushes, facing, undo history) so reopening or revisiting the level restores it exactly.",
    request: progressState.extend({
      level: z.number().int().min(1).max(TOTAL_LEVELS),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const { level, ...state } = args;
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.levelProgress)
        .values({ level, state: JSON.stringify(state), updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.levelProgress.level,
          set: { state: JSON.stringify(state), updatedAt: new Date() },
        });
      return { ok: true };
    },
  }),

  clearProgress: defineAction({
    description:
      "Deletes one level's saved in-progress board, so the level starts fresh next time (used by RESET).",
    request: z.object({
      level: z.number().int().min(1).max(TOTAL_LEVELS),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.levelProgress)
        .where(eq(schema.levelProgress.level, args.level));
      return { ok: true };
    },
  }),

  completeLevel: defineAction({
    description:
      "Records a cleared level: keeps the best moves/pushes, unlocks the next level, and moves the current level forward.",
    request: z.object({
      level: z.number().int().min(1).max(TOTAL_LEVELS),
      moves: z.number().int().positive().max(100000),
      pushes: z.number().int().positive().max(100000),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<StateResponse> {
      await ensureRow(ctx);
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.bestScores)
        .where(eq(schema.bestScores.level, args.level))
        .limit(1);
      const prev = existing[0];
      if (!prev) {
        await db.insert(schema.bestScores).values({
          level: args.level,
          bestMoves: args.moves,
          bestPushes: args.pushes,
        });
      } else if (
        args.moves < prev.bestMoves ||
        (args.moves === prev.bestMoves && args.pushes < prev.bestPushes)
      ) {
        await db
          .update(schema.bestScores)
          .set({
            bestMoves: args.moves,
            bestPushes: args.pushes,
            updatedAt: new Date(),
          })
          .where(eq(schema.bestScores.level, args.level));
      }
      // The cleared level's in-progress board is done with.
      await db
        .delete(schema.levelProgress)
        .where(eq(schema.levelProgress.level, args.level));
      const state = await readState(ctx);
      const unlocked = Math.max(
        state.unlockedLevel,
        Math.min(args.level + 1, TOTAL_LEVELS),
      );
      const current = Math.min(args.level + 1, TOTAL_LEVELS);
      await db
        .update(schema.gameState)
        .set({
          unlockedLevel: unlocked,
          currentLevel: current,
          updatedAt: new Date(),
        })
        .where(eq(schema.gameState.id, 1));
      ctx.invalidateQueries();
      return readState(ctx);
    },
  }),

  migrateLevelReorder: defineAction({
    description:
      "One-time idempotent migration: moves best scores and in-progress boards recorded before the level 11-99 difficulty reorder to the same board's new level number, merging with any post-reorder results by keeping the best score per board.",
    request: z.object({ dryRun: z.boolean().default(false) }),
    response: z.object({
      alreadyApplied: z.boolean(),
      dryRun: z.boolean(),
      bestBefore: z.array(
        z.object({
          level: z.number(),
          bestMoves: z.number(),
          bestPushes: z.number(),
          updatedAt: z.string(),
          era: z.enum(["pre", "post"]),
        }),
      ),
      bestAfter: z.array(
        z.object({
          level: z.number(),
          bestMoves: z.number(),
          bestPushes: z.number(),
        }),
      ),
      progressBefore: z.array(
        z.object({
          level: z.number(),
          updatedAt: z.string(),
          era: z.enum(["pre", "post"]),
        }),
      ),
      progressAfter: z.array(z.object({ level: z.number() })),
      currentBefore: z.number(),
      currentAfter: z.number(),
      unlockedBefore: z.number(),
      unlockedAfter: z.number(),
    }),
    async handler(ctx, args) {
      // Old level number -> new level number for the same board,
      // from reorder_levels.py (levels 1-10 unchanged, omitted).
      const OLD_TO_NEW: Record<number, number> = {
        11: 11, 12: 13, 13: 12, 14: 14, 15: 16, 16: 17, 17: 15,
        18: 20, 19: 19, 20: 18, 21: 21, 22: 22, 23: 24, 24: 23,
        25: 25, 26: 26, 27: 27, 28: 28, 29: 29, 30: 41, 31: 30,
        32: 35, 33: 33, 34: 31, 35: 36, 36: 34, 37: 32, 38: 38,
        39: 37, 40: 40, 41: 39, 42: 43, 43: 42, 44: 47, 45: 44,
        46: 45, 47: 50, 48: 49, 49: 46, 50: 48, 51: 51, 52: 52,
        53: 53, 54: 54, 55: 55, 56: 56, 57: 65, 58: 69, 59: 70,
        60: 88, 61: 57, 62: 58, 63: 59, 64: 60, 65: 61, 66: 62,
        67: 63, 68: 64, 69: 66, 70: 67, 71: 68, 72: 71, 73: 74,
        74: 73, 75: 72, 76: 75, 77: 76, 78: 77, 79: 78, 80: 81,
        81: 85, 82: 89, 83: 93, 84: 97, 85: 98, 86: 80, 87: 82,
        88: 79, 89: 84, 90: 83, 91: 87, 92: 86, 93: 90, 94: 91,
        95: 92, 96: 94, 97: 95, 98: 96, 99: 99,
      };
      // The reordered levels shipped 2026-12-13 ~17:32 UTC. Rows
      // last written before this cutoff belong to the old board at
      // that number; rows written after already belong to the new
      // board and stay put.
      const CUTOFF = Date.parse("2026-12-13T17:32:00Z");
      const MIGRATION = "level-reorder-2026-12-14";
      const db = ctx.db<typeof schema>();
      await ensureRow(ctx);

      const marker = await db
        .select()
        .from(schema.dataMigrations)
        .where(eq(schema.dataMigrations.name, MIGRATION))
        .limit(1);
      const state = await readState(ctx);
      const bestRows = await db
        .select()
        .from(schema.bestScores)
        .orderBy(asc(schema.bestScores.level));
      const progressRows = await db
        .select()
        .from(schema.levelProgress)
        .orderBy(asc(schema.levelProgress.level));
      const gameRows = await db
        .select()
        .from(schema.gameState)
        .where(eq(schema.gameState.id, 1))
        .limit(1);
      const game = gameRows[0];

      const era = (d: Date) =>
        d.getTime() < CUTOFF ? ("pre" as const) : ("post" as const);
      const bestBefore = bestRows.map((b) => ({
        level: b.level,
        bestMoves: b.bestMoves,
        bestPushes: b.bestPushes,
        updatedAt: b.updatedAt.toISOString(),
        era: era(b.updatedAt),
      }));
      const progressBefore = progressRows.map((p) => ({
        level: p.level,
        updatedAt: p.updatedAt.toISOString(),
        era: era(p.updatedAt),
      }));

      if (marker.length > 0) {
        return {
          alreadyApplied: true,
          dryRun: args.dryRun,
          bestBefore,
          bestAfter: bestRows.map((b) => ({
            level: b.level,
            bestMoves: b.bestMoves,
            bestPushes: b.bestPushes,
          })),
          progressBefore,
          progressAfter: progressRows.map((p) => ({ level: p.level })),
          currentBefore: state.currentLevel,
          currentAfter: state.currentLevel,
          unlockedBefore: state.unlockedLevel,
          unlockedAfter: state.unlockedLevel,
        };
      }

      // Best scores: post-reorder rows already sit on their board;
      // pre-reorder rows move to their board's new number. On a
      // collision (same board scored in both eras) keep the better.
      const better = (
        a: { bestMoves: number; bestPushes: number },
        b: { bestMoves: number; bestPushes: number },
      ) =>
        a.bestMoves < b.bestMoves ||
        (a.bestMoves === b.bestMoves && a.bestPushes < b.bestPushes)
          ? a
          : b;
      const bestAfterMap = new Map<
        number,
        { bestMoves: number; bestPushes: number }
      >();
      for (const b of bestRows) {
        const target =
          era(b.updatedAt) === "pre"
            ? (OLD_TO_NEW[b.level] ?? b.level)
            : b.level;
        const prev = bestAfterMap.get(target);
        bestAfterMap.set(
          target,
          prev
            ? better(prev, b)
            : { bestMoves: b.bestMoves, bestPushes: b.bestPushes },
        );
      }

      // In-progress boards: same remap; on collision keep the most
      // recently played state of that board.
      const progressAfterMap = new Map<
        number,
        { state: string; updatedAt: Date }
      >();
      for (const p of progressRows) {
        const target =
          era(p.updatedAt) === "pre"
            ? (OLD_TO_NEW[p.level] ?? p.level)
            : p.level;
        const prev = progressAfterMap.get(target);
        if (!prev || p.updatedAt.getTime() > prev.updatedAt.getTime()) {
          progressAfterMap.set(target, {
            state: p.state,
            updatedAt: p.updatedAt,
          });
        }
      }

      // Current level follows its board if it was set pre-reorder.
      const currentAfter =
        game && era(game.updatedAt) === "pre"
          ? (OLD_TO_NEW[state.currentLevel] ?? state.currentLevel)
          : state.currentLevel;
      // Unlocked never regresses numerically, and always covers the
      // current level, every cleared board's next level, and every
      // in-progress board, so nothing already reached locks again.
      const highestCleared = Math.max(
        0,
        ...[...bestAfterMap.keys()],
      );
      const highestProgress = Math.max(0, ...[...progressAfterMap.keys()]);
      const unlockedAfter = Math.min(
        TOTAL_LEVELS,
        Math.max(
          state.unlockedLevel,
          currentAfter,
          highestCleared + 1,
          highestProgress,
        ),
      );

      const bestAfter = [...bestAfterMap.entries()]
        .map(([level, v]) => ({ level, ...v }))
        .sort((a, b) => a.level - b.level);
      const progressAfter = [...progressAfterMap.keys()]
        .sort((a, b) => a - b)
        .map((level) => ({ level }));

      if (!args.dryRun) {
        await db.delete(schema.bestScores);
        for (const b of bestAfter) {
          await db.insert(schema.bestScores).values(b);
        }
        await db.delete(schema.levelProgress);
        for (const [level, v] of progressAfterMap) {
          await db
            .insert(schema.levelProgress)
            .values({ level, state: v.state, updatedAt: v.updatedAt });
        }
        await db
          .update(schema.gameState)
          .set({
            currentLevel: currentAfter,
            unlockedLevel: unlockedAfter,
            updatedAt: new Date(),
          })
          .where(eq(schema.gameState.id, 1));
        await db
          .insert(schema.dataMigrations)
          .values({ name: MIGRATION })
          .onConflictDoNothing();
        ctx.invalidateQueries();
      }

      return {
        alreadyApplied: false,
        dryRun: args.dryRun,
        bestBefore,
        bestAfter,
        progressBefore,
        progressAfter,
        currentBefore: state.currentLevel,
        currentAfter,
        unlockedBefore: state.unlockedLevel,
        unlockedAfter,
      };
    },
  }),
} satisfies ActionsModule;
