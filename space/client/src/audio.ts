// Game Boy style sound, synthesized live with Web Audio:
// square-wave tones plus filtered noise, no audio files.
// Music is an original chiptune loop (square melody, triangle bass,
// noise hats) and stays off until the player turns it on.

export type SfxName =
  | "move"
  | "push"
  | "bump"
  | "goal"
  | "clear"
  | "undo"
  | "select"
  | "reset";

const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

// Original 4-bar loop, 64 sixteenth steps. 0 = rest.
const MELODY = [
  76, 0, 79, 0, 81, 0, 79, 0, 76, 0, 74, 0, 76, 0, 0, 0,
  77, 0, 76, 0, 74, 0, 72, 0, 74, 0, 76, 0, 74, 0, 0, 0,
  76, 0, 79, 0, 81, 0, 84, 0, 81, 0, 79, 0, 76, 0, 74, 0,
  72, 0, 74, 0, 76, 0, 74, 0, 72, 0, 0, 0, 79, 0, 76, 0,
];
const BASS_ROOTS = [48, 53, 48, 43]; // C3 F3 C3 G2
const STEP_DUR = 60 / 140 / 4; // 140 BPM sixteenths

class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  soundOn = true;
  musicOn = false;
  private musicTimer: number | null = null;
  private nextStepTime = 0;
  private step = 0;

  /** Create/resume the context. Must be called from a user gesture. */
  unlock() {
    if (!this.ctx) {
      const AC =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.6;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    if (this.musicOn) this.startMusic();
  }

  setSoundOn(on: boolean) {
    this.soundOn = on;
  }

  setMusicOn(on: boolean) {
    this.musicOn = on;
    if (on) {
      this.unlock();
      this.startMusic();
    } else {
      this.stopMusic();
    }
  }

  private tone(
    freq: number,
    dur: number,
    opts: {
      type?: OscillatorType;
      vol?: number;
      slideTo?: number;
      at?: number;
    } = {},
  ) {
    if (!this.ctx || !this.master) return;
    const t = opts.at ?? this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = opts.type ?? "square";
    osc.frequency.setValueAtTime(freq, t);
    if (opts.slideTo) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.slideTo), t + dur);
    }
    const vol = opts.vol ?? 0.05;
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  private noise(
    dur: number,
    opts: { vol?: number; freq?: number; type?: BiquadFilterType; at?: number } = {},
  ) {
    if (!this.ctx || !this.master || !this.noiseBuffer) return;
    const t = opts.at ?? this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = opts.type ?? "lowpass";
    filter.frequency.value = opts.freq ?? 800;
    const gain = this.ctx.createGain();
    const vol = opts.vol ?? 0.04;
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  play(name: SfxName) {
    if (!this.soundOn || !this.ctx) return;
    const now = this.ctx.currentTime;
    switch (name) {
      case "move":
        this.tone(196, 0.035, { vol: 0.018, slideTo: 147 });
        break;
      case "push":
        this.noise(0.09, { vol: 0.05, freq: 500 });
        this.tone(98, 0.09, { vol: 0.035, slideTo: 73 });
        break;
      case "bump":
        this.tone(82, 0.08, { vol: 0.05, slideTo: 55 });
        this.noise(0.05, { vol: 0.03, freq: 300 });
        break;
      case "goal":
        this.tone(midi(88), 0.09, { vol: 0.045 });
        this.tone(midi(93), 0.14, { vol: 0.045, at: now + 0.07 });
        break;
      case "clear":
        [72, 76, 79, 84, 79, 84].forEach((m, i) => {
          this.tone(midi(m), i === 5 ? 0.34 : 0.13, {
            vol: 0.05,
            at: now + i * 0.11,
          });
        });
        this.noise(0.3, { vol: 0.015, freq: 6000, type: "highpass", at: now + 0.55 });
        break;
      case "undo":
        this.tone(midi(79), 0.07, { vol: 0.04, slideTo: midi(72) });
        break;
      case "select":
        this.tone(midi(84), 0.05, { vol: 0.04 });
        break;
      case "reset":
        this.tone(midi(76), 0.08, { vol: 0.04 });
        this.tone(midi(64), 0.12, { vol: 0.04, at: now + 0.08 });
        break;
    }
  }

  private startMusic() {
    if (!this.ctx || this.musicTimer !== null) return;
    this.step = 0;
    this.nextStepTime = this.ctx.currentTime + 0.06;
    const tick = () => {
      if (!this.ctx) return;
      while (this.nextStepTime < this.ctx.currentTime + 0.18) {
        this.scheduleStep(this.step, this.nextStepTime);
        this.nextStepTime += STEP_DUR;
        this.step = (this.step + 1) % 64;
      }
    };
    tick();
    this.musicTimer = window.setInterval(tick, 40);
  }

  private stopMusic() {
    if (this.musicTimer !== null) {
      window.clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  private scheduleStep(step: number, at: number) {
    const note = MELODY[step] ?? 0;
    if (note > 0) {
      this.tone(midi(note), STEP_DUR * 1.9, { vol: 0.032, at });
    }
    const bar = Math.floor(step / 16);
    const root = BASS_ROOTS[bar] ?? 48;
    const inBar = step % 16;
    if (inBar % 4 === 0) {
      const bassNote = inBar === 4 || inBar === 12 ? root + 7 : root;
      this.tone(midi(bassNote), STEP_DUR * 3.4, {
        type: "triangle",
        vol: 0.075,
        at,
      });
    }
    if (inBar % 4 === 2) {
      this.noise(0.03, { vol: 0.012, freq: 7000, type: "highpass", at });
    }
    if (inBar === 4 || inBar === 12) {
      this.noise(0.07, { vol: 0.02, freq: 1800, type: "bandpass", at });
    }
  }
}

export const gameAudio = new GameAudio();
