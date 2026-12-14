DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE game_state (
  id INTEGER PRIMARY KEY,
  current_level INTEGER NOT NULL DEFAULT 1,
  unlocked_level INTEGER NOT NULL DEFAULT 1,
  theme TEXT NOT NULL DEFAULT 'dmg',
  sound_on INTEGER NOT NULL DEFAULT 1,
  music_on INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE best_scores (
  level INTEGER PRIMARY KEY,
  best_moves INTEGER NOT NULL,
  best_pushes INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
