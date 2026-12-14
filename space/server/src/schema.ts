import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Singleton row (id = 1): player progress and preferences.
export const gameState = sqliteTable("game_state", {
  id: integer("id").primaryKey(),
  currentLevel: integer("current_level").notNull().default(1),
  unlockedLevel: integer("unlocked_level").notNull().default(1),
  theme: text("theme", { enum: ["dmg", "color"] }).notNull().default("dmg"),
  soundOn: integer("sound_on").notNull().default(1),
  musicOn: integer("music_on").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// In-progress board per level (JSON: player, boxes, moves, pushes,
// facing, undo history). One row per level being played; deleted on
// reset and on clear.
export const levelProgress = sqliteTable("level_progress", {
  level: integer("level").primaryKey(),
  state: text("state").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One-time data migrations already applied (idempotency markers).
export const dataMigrations = sqliteTable("data_migrations", {
  name: text("name").primaryKey(),
  appliedAt: integer("applied_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Best result per cleared level.
export const bestScores = sqliteTable("best_scores", {
  level: integer("level").primaryKey(),
  bestMoves: integer("best_moves").notNull(),
  bestPushes: integer("best_pushes").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
