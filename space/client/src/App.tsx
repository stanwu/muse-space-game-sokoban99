import {
useCallback,
useEffect,
useMemo,
useRef,
useState,
type PointerEvent as ReactPointerEvent,
type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import {
LEVELS,
isCleared,
parseLevel,
tryMove,
validateProgress,
type Dir,
type Pos,
type SavedProgress,
} from "./game";
import {
PALETTES,
TILE,
drawFrame,
drawStaticLayer,
type FloatPos,
type Palette,
type ThemeName,
} from "./render";
import { PixelText } from "./pixelFont";
import { gameAudio } from "./audio";

type ServerState = ApiResponse<typeof api, "getState">;

interface Snapshot {
  player: Pos;
  boxes: Pos[];
  moves: number;
  pushes: number;
}

const pad3 = (n: number) => String(Math.min(n, 999)).padStart(3, "0");
const pad2 = (n: number) => String(n).padStart(2, "0");

export function App() {
  const queryClient = useQueryClient();
  const stateQuery = useQuery({
    queryKey: ["state"],
    queryFn: () => api.getState({}),
  });
  const server = stateQuery.data;

  const [theme, setTheme] = useState<ThemeName>("dmg");
  const [soundOn, setSoundOn] = useState(true);
  const [musicOn, setMusicOn] = useState(false);
  const [level, setLevel] = useState(1);
  const [player, setPlayer] = useState<Pos>({ x: 2, y: 2 });
  const [boxes, setBoxes] = useState<Pos[]>([]);
  const [moves, setMoves] = useState(0);
  const [pushes, setPushes] = useState(0);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [facing, setFacing] = useState<Dir>("down");
  const [cleared, setCleared] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [ready, setReady] = useState(false);

  const pal = PALETTES[theme];
  const board = useMemo(
    () => parseLevel(LEVELS[level - 1] ?? LEVELS[0]!),
    [level],
  );
  const unlocked = server?.unlockedLevel ?? 1;
  const bestForLevel = server?.best.find((b) => b.level === level);

  const menuGridRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const staticRef = useRef<HTMLCanvasElement | null>(null);
  const displayPlayer = useRef<FloatPos>({ x: 2, y: 2 });
  const displayBoxes = useRef<FloatPos[]>([]);
  const targetRef = useRef<{ player: Pos; boxes: Pos[]; facing: Dir }>({
    player,
    boxes,
    facing,
  });
  targetRef.current = { player, boxes, facing };
  const boardRef = useRef(board);
  boardRef.current = board;
  const palRef = useRef(pal);
  palRef.current = pal;

  // In-progress boards per level, mirrored locally so switching levels
  // restores instantly; the server copy is what survives reopening.
  const progressRef = useRef(new Map<number, SavedProgress>());

  const loadLevel = useCallback((n: number, fresh = false) => {
    const b = parseLevel(LEVELS[n - 1] ?? LEVELS[0]!);
    const savedRaw = fresh ? undefined : progressRef.current.get(n);
    const saved = savedRaw ? validateProgress(b, savedRaw) : null;
    if (savedRaw && !saved) progressRef.current.delete(n);
    const startPlayer = saved?.player ?? b.player;
    const startBoxes = saved?.boxes ?? b.boxes;
    setLevel(n);
    setPlayer(startPlayer);
    setBoxes(startBoxes);
    setMoves(saved?.moves ?? 0);
    setPushes(saved?.pushes ?? 0);
    setHistory(saved?.history ?? []);
    setCleared(false);
    setFacing(saved?.facing ?? "down");
    displayPlayer.current = { ...startPlayer };
    displayBoxes.current = startBoxes.map((p) => ({ ...p }));
  }, []);

  // Initial sync from saved state (progress, theme, sound, music).
  const initRef = useRef(false);
  useEffect(() => {
    if (initRef.current) return;
    if (server) {
      initRef.current = true;
      setTheme(server.theme);
      setSoundOn(server.soundOn);
      setMusicOn(server.musicOn);
      gameAudio.setSoundOn(server.soundOn);
      gameAudio.musicOn = server.musicOn; // starts on first interaction
      for (const p of server.progress) {
        const { level: lv, ...rest } = p;
        progressRef.current.set(lv, rest);
      }
      loadLevel(Math.min(server.currentLevel, server.unlockedLevel));
      setReady(true);
    } else if (stateQuery.isError) {
      initRef.current = true;
      loadLevel(1);
      setReady(true);
    }
  }, [server, stateQuery.isError, loadLevel]);

  const applyServer = useCallback(
    (s: ServerState) => queryClient.setQueryData(["state"], s),
    [queryClient],
  );
  const saveSettings = useMutation({
    mutationFn: (args: { theme: ThemeName; soundOn: boolean; musicOn: boolean }) =>
      api.saveSettings(args),
    onSuccess: applyServer,
    onError: () => {},
  });
  // Ordered write queue: every board save / clear / level change /
  // completion goes through here one at a time, so writes can never
  // land out of order (e.g. a late save resurrecting a cleared level).
  // Unsent saves for the same level coalesce to the latest board;
  // input is never blocked waiting on the network.
  type QueueItem =
    | { kind: "save"; level: number; state: SavedProgress }
    | { kind: "clear"; level: number }
    | { kind: "task"; run: () => Promise<void> };
  const queueRef = useRef<QueueItem[]>([]);
  const drainingRef = useRef(false);
  const enqueue = useCallback((item: QueueItem) => {
    if (item.kind !== "task") {
      const i = queueRef.current.findIndex(
        (q) => q.kind !== "task" && q.level === item.level,
      );
      if (i >= 0) queueRef.current[i] = item;
      else queueRef.current.push(item);
    } else {
      queueRef.current.push(item);
    }
    if (drainingRef.current) return;
    drainingRef.current = true;
    void (async () => {
      while (queueRef.current.length > 0) {
        const next = queueRef.current.shift()!;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            if (next.kind === "save") {
              await api.saveProgress({ level: next.level, ...next.state });
            } else if (next.kind === "clear") {
              await api.clearProgress({ level: next.level });
            } else {
              await next.run();
            }
            break;
          } catch {
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
            }
          }
        }
      }
      drainingRef.current = false;
    })();
  }, []);

  const enqueueSave = useCallback(
    (lv: number, state: SavedProgress) => {
      progressRef.current.set(lv, state);
      enqueue({ kind: "save", level: lv, state });
    },
    [enqueue],
  );

  const goLevel = useCallback(
    (n: number) => {
      loadLevel(n);
      enqueue({
        kind: "task",
        run: async () => { applyServer(await api.setCurrentLevel({ level: n })); },
      });
    },
    [loadLevel, enqueue, applyServer],
  );

  const move = useCallback(
    (dir: Dir) => {
      if (!ready || cleared || menuOpen) return;
      gameAudio.unlock();
      setFacing(dir);
      const result = tryMove(board, player, boxes, dir);
      if (!result.moved) {
        gameAudio.play("bump");
        return;
      }
      const newHistory = [...history, { player, boxes, moves, pushes }];
      setHistory(newHistory);
      setPlayer(result.player);
      setBoxes(result.boxes);
      const newMoves = moves + 1;
      const newPushes = pushes + (result.pushed ? 1 : 0);
      setMoves(newMoves);
      setPushes(newPushes);
      if (isCleared(board, result.boxes)) {
        setCleared(true);
        gameAudio.play("clear");
        progressRef.current.delete(level);
        enqueue({
          kind: "task",
          run: async () => {
            applyServer(
              await api.completeLevel({
                level,
                moves: newMoves,
                pushes: newPushes,
              }),
            );
          },
        });
      } else {
        enqueueSave(level, {
          player: result.player,
          boxes: result.boxes,
          moves: newMoves,
          pushes: newPushes,
          facing: dir,
          history: newHistory,
        });
        if (result.pushed && result.landedOnGoal) {
          gameAudio.play("goal");
        } else if (result.pushed) {
          gameAudio.play("push");
        } else {
          gameAudio.play("move");
        }
      }
    },
    [
      ready,
      cleared,
      menuOpen,
      board,
      player,
      boxes,
      moves,
      pushes,
      history,
      level,
      enqueue,
      enqueueSave,
      applyServer,
    ],
  );

  const undo = useCallback(() => {
    if (cleared || menuOpen) return;
    gameAudio.unlock();
    const prev = history[history.length - 1];
    if (!prev) return;
    const newHistory = history.slice(0, -1);
    setHistory(newHistory);
    setPlayer(prev.player);
    setBoxes(prev.boxes);
    setMoves(prev.moves);
    setPushes(prev.pushes);
    enqueueSave(level, { ...prev, facing, history: newHistory });
    gameAudio.play("undo");
  }, [cleared, menuOpen, history, level, facing, enqueueSave]);

  const reset = useCallback(() => {
    if (menuOpen) return;
    gameAudio.unlock();
    progressRef.current.delete(level);
    enqueue({ kind: "clear", level });
    loadLevel(level, true);
    gameAudio.play("reset");
  }, [menuOpen, loadLevel, level, enqueue]);

  // Opening the level menu scrolls the current level into view.
  useEffect(() => {
    if (!menuOpen) return;
    menuGridRef.current
      ?.querySelector('[data-current="true"]')
      ?.scrollIntoView({ block: "center" });
  }, [menuOpen]);

  // Auto-advance after clearing (except the last level).
  useEffect(() => {
    if (!cleared || level >= LEVELS.length) return;
    const t = window.setTimeout(() => goLevel(level + 1), 1800);
    return () => window.clearTimeout(t);
  }, [cleared, level, goLevel]);

  // Keyboard controls.
  const moveRef = useRef(move);
  moveRef.current = move;
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const resetRef = useRef(reset);
  resetRef.current = reset;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const dirs: Record<string, Dir> = {
        arrowup: "up",
        w: "up",
        arrowdown: "down",
        s: "down",
        arrowleft: "left",
        a: "left",
        arrowright: "right",
        d: "right",
      };
      const dir = dirs[k];
      if (dir) {
        e.preventDefault();
        moveRef.current(dir);
      } else if (k === "z" || k === "u") {
        undoRef.current();
      } else if (k === "r") {
        resetRef.current();
      } else if (k === "escape") {
        setMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Static layer per level/theme.
  useEffect(() => {
    staticRef.current = drawStaticLayer(board, pal, theme);
  }, [board, pal, theme]);

  // Render loop: slide display positions toward logical positions.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(50, now - last);
      last = now;
      const canvas = canvasRef.current;
      const staticLayer = staticRef.current;
      if (!canvas || !staticLayer) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const target = targetRef.current;
      const k = 1 - Math.pow(0.0015, dt / 1000); // fast settle ~90ms
      const dp = displayPlayer.current;
      dp.x += (target.player.x - dp.x) * k;
      dp.y += (target.player.y - dp.y) * k;
      if (Math.abs(target.player.x - dp.x) < 0.01) dp.x = target.player.x;
      if (Math.abs(target.player.y - dp.y) < 0.01) dp.y = target.player.y;
      if (displayBoxes.current.length !== target.boxes.length) {
        displayBoxes.current = target.boxes.map((p) => ({ ...p }));
      }
      displayBoxes.current.forEach((db, i) => {
        const tb = target.boxes[i];
        if (!tb) return;
        db.x += (tb.x - db.x) * k;
        db.y += (tb.y - db.y) * k;
        if (Math.abs(tb.x - db.x) < 0.01) db.x = tb.x;
        if (Math.abs(tb.y - db.y) < 0.01) db.y = tb.y;
      });
      const moving =
        Math.abs(target.player.x - dp.x) > 0.02 ||
        Math.abs(target.player.y - dp.y) > 0.02;
      const bob = moving && Math.floor(now / 90) % 2 === 0 ? 1 : 0;
      drawFrame(
        ctx,
        staticLayer,
        boardRef.current,
        palRef.current,
        dp,
        displayBoxes.current,
        target.facing,
        bob,
      );
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Swipe on the board (continuous: each 26px of travel is one step).
  const swipeOrigin = useRef<{ x: number; y: number } | null>(null);
  const onBoardPointerDown = (e: ReactPointerEvent) => {
    gameAudio.unlock();
    swipeOrigin.current = { x: e.clientX, y: e.clientY };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onBoardPointerMove = (e: ReactPointerEvent) => {
    const origin = swipeOrigin.current;
    if (!origin) return;
    const dx = e.clientX - origin.x;
    const dy = e.clientY - origin.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 26) return;
    const dir: Dir =
      Math.abs(dx) > Math.abs(dy)
        ? dx > 0
          ? "right"
          : "left"
        : dy > 0
          ? "down"
          : "up";
    swipeOrigin.current = { x: e.clientX, y: e.clientY };
    move(dir);
  };
  const onBoardPointerEnd = () => {
    swipeOrigin.current = null;
  };

  const toggleTheme = () => {
    gameAudio.unlock();
    const next: ThemeName = theme === "dmg" ? "color" : "dmg";
    setTheme(next);
    gameAudio.play("select");
    saveSettings.mutate({ theme: next, soundOn, musicOn });
  };
  const toggleSound = () => {
    gameAudio.unlock();
    const next = !soundOn;
    setSoundOn(next);
    gameAudio.setSoundOn(next);
    if (next) gameAudio.play("select");
    saveSettings.mutate({ theme, soundOn: next, musicOn });
  };
  const openMenu = () => {
    gameAudio.unlock();
    gameAudio.play("select");
    setMenuOpen(true);
  };
  const toggleMusic = () => {
    const next = !musicOn;
    setMusicOn(next);
    gameAudio.setMusicOn(next);
    saveSettings.mutate({ theme, soundOn, musicOn: next });
  };

  const { ref: fillRef, size: fillSize } = useElementSize<HTMLDivElement>(ready);
  const boardRatio = board.width / board.height;
  // The fill area holds only the board; the MENU/THEME/SOUND/MUSIC
  // row sits below it, anchored above the controls. Reserve the
  // fill's vertical padding (pt-2 8 + pb-6 24, so a height-bound
  // board still keeps clear space above the row) and the board
  // bezel padding (20) when sizing the board. Width-bound boards
  // keep their exact size.
  const boardWidth =
    fillSize.w > 0
      ? Math.min(
          fillSize.w - 32,
          Math.max(0, fillSize.h - 52) * boardRatio + 20,
        )
      : undefined;

  if (!ready) {
    return (
      <OneScreen maxWidth="30rem" style={{ background: PALETTES.dmg.page }}>
        <div className="flex flex-1 items-center justify-center">
          <PixelText text="LOADING" scale={3} color={PALETTES.dmg.panel} />
        </div>
      </OneScreen>
    );
  }

  const hud = (
    <div
      className="flex items-center justify-between px-3 py-2"
      style={{ background: pal.panel, border: `3px solid ${pal.bezel}` }}
    >
      <HudStat label="MOVES" value={pad3(moves)} pal={pal} />
      <HudStat label="PUSHES" value={pad3(pushes)} pal={pal} />
      <HudStat
        label="BEST"
        value={bestForLevel ? pad3(bestForLevel.bestMoves) : "---"}
        pal={pal}
      />
    </div>
  );

  const settingsButtons = (
    <>
      <PixelButton
        label="THEME"
        sub={theme === "dmg" ? "DMG" : "COLOR"}
        ariaLabel={`Switch theme, currently ${theme === "dmg" ? "DMG green" : "color"}`}
        pal={pal}
        onClick={toggleTheme}
      />
      <PixelButton
        label="SOUND"
        sub={soundOn ? "ON" : "OFF"}
        ariaLabel={`Sound ${soundOn ? "on" : "off"}, tap to toggle`}
        pal={pal}
        onClick={toggleSound}
      />
      <PixelButton
        label="MUSIC"
        sub={musicOn ? "ON" : "OFF"}
        ariaLabel={`Music ${musicOn ? "on" : "off"}, tap to toggle`}
        pal={pal}
        onClick={toggleMusic}
      />
    </>
  );

  // The board centers in the fill area. The settings row below it
  // is anchored to the controls (see plainLayout), not to the
  // board, so its distance from the D-pad's up button stays fixed
  // at 60px whatever the level's shape: repeated taps on up can't
  // slip onto MENU, and clear space remains under the board.
  const boardEl = (
    <OneScreen.Fill>
      <div
        ref={fillRef}
        className="flex h-full flex-col items-center justify-center px-4 pb-6 pt-2"
      >
        <div
          className="relative"
          style={{
            width: boardWidth,
            background: pal.bezel,
            padding: 10,
            borderRadius: 10,
            boxShadow: `inset 0 0 0 3px ${pal.screen}`,
          }}
        >
          <canvas
            ref={canvasRef}
            width={board.width * TILE}
            height={board.height * TILE}
            role="img"
            aria-label={`Sokoban level ${level} board`}
            className="block h-auto w-full"
            style={{ imageRendering: "pixelated", touchAction: "none" }}
            onPointerDown={onBoardPointerDown}
            onPointerMove={onBoardPointerMove}
            onPointerUp={onBoardPointerEnd}
            onPointerCancel={onBoardPointerEnd}
          />
          {cleared && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div
                className="flex flex-col items-center gap-3 px-6 py-5"
                style={{
                  background: pal.panel,
                  border: `4px solid ${pal.bezel}`,
                }}
              >
                <PixelText
                  text={level >= LEVELS.length ? "ALL CLEAR!" : "CLEAR!"}
                  scale={3}
                  color={pal.ink}
                />
                <div className="flex gap-5">
                  <HudStat label="MOVES" value={pad3(moves)} pal={pal} />
                  <HudStat label="PUSHES" value={pad3(pushes)} pal={pal} />
                </div>
                {level < LEVELS.length ? (
                  <PixelButton
                    label="NEXT"
                    ariaLabel="Next level"
                    pal={pal}
                    onClick={() => goLevel(level + 1)}
                  />
                ) : (
                  <PixelButton
                    label="MENU"
                    ariaLabel="Open menu"
                    pal={pal}
                    onClick={() => setMenuOpen(true)}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </OneScreen.Fill>
  );

  const plainLayout = (
    <>
      {/* Header */}
      <div className="flex items-end justify-between px-4 pt-3">
        <PixelText text="SOKOBAN" scale={3} color={pal.pageInk} />
        <div className="flex items-end gap-3">
          <PixelText
            text={theme === "dmg" ? "DMG" : "COLOR"}
            scale={2}
            color={pal.pageInk}
          />
          <PixelText text={`NO.${pad2(level)}`} scale={3} color={pal.pageInk} />
        </div>
      </div>

      <div className="mx-4 mt-2">{hud}</div>

      {boardEl}

      {/* Settings row: its bottom edge sits exactly 60px above the
          D-pad's up button (the controls' pt-[60px] below), about
          half a button higher than its original spot, so tapping
          up repeatedly can't slip onto MENU. */}
      <div className="grid grid-cols-4 gap-2 px-4">
        <PixelButton
          label="MENU"
          ariaLabel="Level select menu"
          pal={pal}
          onClick={openMenu}
        />
        {settingsButtons}
      </div>

      {/* Controls: D-pad on the left, UNDO/RESET on the right. */}
      <div className="flex items-center justify-between px-5 pb-4 pt-[60px]">
        <DPad pal={pal} onMove={move} />
        <div className="flex items-start gap-4">
          <RoundButton
            label="UNDO"
            ariaLabel="Undo last move"
            pal={pal}
            disabled={history.length === 0}
            onClick={undo}
            offset
          />
          <RoundButton
            label="RESET"
            ariaLabel="Restart level"
            pal={pal}
            onClick={reset}
          />
        </div>
      </div>
    </>
  );

  return (
    <OneScreen
      maxWidth="30rem"
      style={{ background: pal.page, color: pal.ink }}
      className="select-none"
    >
      <p className="sr-only">
        Sokoban. Push every box onto a goal. Swipe the board, use the
        direction pad, or use the arrow keys or WASD. Progress on each
        level is saved automatically.
      </p>
      {plainLayout}

      {menuOpen && (
        <div
          className="fixed inset-0 z-10 flex items-center justify-center px-5"
          style={{ background: `${pal.page}f2` }}
          role="dialog"
          aria-label="Level select"
        >
          <div
            className="flex max-h-[88dvh] w-full max-w-sm flex-col px-5 py-5"
            style={{ background: pal.panel, border: `4px solid ${pal.bezel}` }}
          >
            <div className="mb-4 flex items-center justify-between">
              <PixelText text="SELECT" scale={3} color={pal.ink} />
              <PixelText
                text={`${pad2(unlocked)}/${LEVELS.length}`}
                scale={2}
                color={pal.dim}
              />
            </div>
            <div
              ref={menuGridRef}
              className="grid grid-cols-5 gap-2 overflow-y-auto pr-1"
              style={{ scrollbarWidth: "thin" }}
            >
              {LEVELS.map((_, i) => {
                const n = i + 1;
                const locked = n > unlocked;
                const best = server?.best.find((b) => b.level === n);
                return (
                  <button
                    key={n}
                    type="button"
                    data-current={n === level ? "true" : undefined}
                    disabled={locked}
                    aria-label={
                      locked
                        ? `Level ${n}, locked`
                        : `Level ${n}${best ? `, best ${best.bestMoves} moves` : ""}`
                    }
                    onClick={() => {
                      gameAudio.unlock();
                      gameAudio.play("select");
                      setMenuOpen(false);
                      goLevel(n);
                    }}
                    className="flex flex-col items-center justify-center gap-1 py-3"
                    style={{
                      background:
                        n === level ? pal.button : pal.screen,
                      border: `3px solid ${pal.bezel}`,
                      opacity: locked ? 0.45 : 1,
                      cursor: locked ? "default" : "pointer",
                    }}
                  >
                    <PixelText
                      text={pad2(n)}
                      scale={2}
                      color={n === level ? pal.buttonText : pal.ink}
                    />
                    <PixelText
                      text={locked ? "---" : best ? pad3(best.bestMoves) : "NEW"}
                      scale={1}
                      color={n === level ? pal.buttonText : pal.dim}
                    />
                  </button>
                );
              })}
            </div>
            <div className="mt-4 flex justify-center">
              <PixelButton
                label="CLOSE"
                ariaLabel="Close menu"
                pal={pal}
                onClick={() => setMenuOpen(false)}
              />
            </div>
          </div>
        </div>
      )}
    </OneScreen>
  );
}

function HudStat({
  label,
  value,
  pal,
}: {
  label: string;
  value: string;
  pal: Palette;
}) {
  return (
    <div className="flex items-end gap-2">
      <PixelText text={label} scale={2} color={pal.dim} />
      <PixelText text={value} scale={2} color={pal.ink} />
    </div>
  );
}

function PixelButton({
  label,
  sub,
  ariaLabel,
  pal,
  onClick,
}: {
  label: string;
  sub?: string;
  ariaLabel: string;
  pal: Palette;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      className="flex min-h-11 flex-col items-center justify-center gap-1 px-3 py-2 active:translate-y-px"
      style={{
        background: pal.button,
        border: `3px solid ${pal.bezel}`,
        boxShadow: `0 3px 0 ${pal.bezel}`,
        cursor: "pointer",
      }}
    >
      <PixelText text={label} scale={2} color={pal.buttonText} />
      {sub && <PixelText text={sub} scale={1} color={pal.buttonText} />}
    </button>
  );
}

function RoundButton({
  label,
  ariaLabel,
  pal,
  onClick,
  disabled,
  offset,
}: {
  label: string;
  ariaLabel: string;
  pal: Palette;
  onClick: () => void;
  disabled?: boolean;
  offset?: boolean;
}) {
  return (
    <div
      className="flex flex-col items-center gap-1.5"
      style={{ marginTop: offset ? 26 : 0 }}
    >
      <button
        type="button"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={onClick}
        className="flex h-[72px] w-[72px] items-center justify-center rounded-full active:translate-y-px"
        style={{
          background: pal.button,
          border: `3px solid ${pal.bezel}`,
          boxShadow: `0 4px 0 ${pal.bezel}`,
          opacity: disabled ? 0.45 : 1,
          cursor: disabled ? "default" : "pointer",
        }}
      >
        <PixelText text={label} scale={2} color={pal.buttonText} />
      </button>
    </div>
  );
}

function DPad({ pal, onMove }: { pal: Palette; onMove: (dir: Dir) => void }) {
  const timers = useRef<{ delay?: number; repeat?: number }>({});
  const stop = () => {
    window.clearTimeout(timers.current.delay);
    window.clearInterval(timers.current.repeat);
    timers.current = {};
  };
  useEffect(() => stop, []);
  const start = (dir: Dir) => (e: ReactPointerEvent) => {
    e.preventDefault();
    onMove(dir);
    stop();
    timers.current.delay = window.setTimeout(() => {
      timers.current.repeat = window.setInterval(() => onMove(dir), 150);
    }, 280);
  };
  const cell = (dir: Dir | null, glyph: ReactNode, label?: string) => {
    if (!dir) {
      return (
        <div
          className="flex h-12 w-12 items-center justify-center"
          style={{ background: pal.dpad }}
        >
          <div
            className="h-3 w-3 rounded-full"
            style={{ background: pal.dim }}
          />
        </div>
      );
    }
    return (
      <button
        type="button"
        aria-label={label}
        className="flex h-12 w-12 items-center justify-center"
        style={{
          background: pal.dpad,
          cursor: "pointer",
          touchAction: "none",
        }}
        onPointerDown={start(dir)}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onContextMenu={(e) => e.preventDefault()}
      >
        {glyph}
      </button>
    );
  };
  const tri = (rotate: number) => (
    <svg width="18" height="18" viewBox="0 0 6 6" shapeRendering="crispEdges" aria-hidden="true">
      <g transform={`rotate(${rotate} 3 3)`} fill={pal.dpadText}>
        <rect x="2" y="0" width="2" height="1" />
        <rect x="1" y="1" width="4" height="1" />
        <rect x="0" y="2" width="6" height="2" />
      </g>
    </svg>
  );
  return (
    <div
      className="grid grid-cols-3"
      style={{ filter: `drop-shadow(0 4px 0 ${pal.bezel})` }}
      role="group"
      aria-label="Direction pad"
    >
      <div />
      {cell("up", tri(0), "Move up")}
      <div />
      {cell("left", tri(-90), "Move left")}
      {cell(null, null)}
      {cell("right", tri(90), "Move right")}
      <div />
      {cell("down", tri(180), "Move down")}
      <div />
    </div>
  );
}

function useElementSize<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);
  return { ref, size };
}
