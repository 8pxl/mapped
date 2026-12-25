import type { Country } from './data';

/** Find a named country on the map; find a flag's country on the map; or pick a named country's flag off a board. */
export type Mode = 'name' | 'flag' | 'pick' | 'capital';
export const isMode = (m: unknown): m is Mode => m === 'name' || m === 'flag' || m === 'pick' || m === 'capital';
export const MODE_IDS: readonly Mode[] = ['name', 'flag', 'pick', 'capital'];
/** The game type a link asks for: `?mode=flag`, `?mode=pick` or `?mode=capital`, else Name + Flag. */
export const parseMode = (m: string | null): Mode => (isMode(m) ? m : 'name');
export const MAX_ATTEMPTS = 3;
/** Share of a point earned when the right country is found on the 1st, 2nd or 3rd try. */
const CREDIT = [1, 0.5, 0.25];

/** Attempts used to find a country (1-3), or 0 when it was revealed. */
export type Outcome = 0 | 1 | 2 | 3;

export type AnswerResult =
  | { kind: 'correct'; attempt: number; streak: number }
  | { kind: 'wrong'; attemptsLeft: number }
  | { kind: 'reveal' };

export class Game {
  readonly results = new Map<string, Outcome>();
  private queue: Country[];
  /** Wrong-or-right clicks spent per country, kept across skips. */
  private spent = new Map<string, number>();
  private startedAt = performance.now();
  private finishedAt: number | null = null;
  streak = 0;
  bestStreak = 0;
  /** Wrong clicks in a timed game, each adding `penaltyMs` to the time. */
  misses = 0;

  constructor(
    readonly mode: Mode,
    /** Region key (see RegionDef.id), used for best scores. */
    readonly region: string,
    readonly pool: Country[],
    /**
     * The daily, a race against the clock: there are no tries to run out of, each wrong click adds this many ms to
     * the time instead, and a country stays asked until it's found.
     */
    readonly penaltyMs = 0,
  ) {
    this.queue = shuffle([...pool]);
  }

  get timed() {
    return this.penaltyMs > 0;
  }

  get current(): Country | null {
    return this.queue[0] ?? null;
  }
  /** The country asked after the current one, unless the current one is skipped or missed again. */
  get next(): Country | null {
    return this.queue[1] ?? null;
  }
  get done() {
    return this.queue.length === 0;
  }
  get attemptsUsed() {
    return this.current ? this.spent.get(this.current.code) ?? 0 : 0;
  }
  get elapsed() {
    return (this.finishedAt ?? performance.now()) - this.startedAt + this.misses * this.penaltyMs;
  }
  get answered() {
    return this.results.size;
  }
  get score() {
    let earned = 0;
    for (const o of this.results.values()) earned += o ? CREDIT[o - 1] : 0;
    return this.results.size ? earned / this.results.size : 1;
  }
  get finalScore() {
    let earned = 0;
    for (const o of this.results.values()) earned += o ? CREDIT[o - 1] : 0;
    return earned / this.pool.length;
  }
  /** Countries not found on the first try. */
  get missed() {
    return this.pool.filter((c) => this.results.get(c.code) === 0 || (this.results.get(c.code) ?? 0) > 1);
  }

  answer(code: string): AnswerResult {
    if (this.timed) return this.answerTimed(code);
    const target = this.current!;
    const attempts = this.attemptsUsed + 1;
    this.spent.set(target.code, attempts);
    if (code === target.code) {
      this.settle(attempts as Outcome);
      this.streak = attempts === 1 ? this.streak + 1 : 0;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      return { kind: 'correct', attempt: this.results.get(target.code)!, streak: this.streak };
    }
    this.streak = 0;
    if (attempts >= MAX_ATTEMPTS) {
      this.settle(0);
      return { kind: 'reveal' };
    }
    return { kind: 'wrong', attemptsLeft: MAX_ATTEMPTS - attempts };
  }

  private answerTimed(code: string): AnswerResult {
    if (code !== this.current!.code) {
      this.misses++;
      this.streak = 0;
      return { kind: 'wrong', attemptsLeft: Infinity };
    }
    this.settle(1);
    this.streak++;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    return { kind: 'correct', attempt: 1, streak: this.streak };
  }

  /** Moves the current country to the back of the queue. Attempts already spent on it still count. */
  skip() {
    if (this.queue.length < 2) return;
    this.queue.push(this.queue.shift()!);
  }

  private settle(outcome: Outcome) {
    this.results.set(this.queue.shift()!.code, outcome);
    if (this.done) this.finishedAt = performance.now();
  }
}

export function shuffle<T>(a: T[]) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** First-try streaks worth a popup: 3, 5, 10, then every 5. */
export const isComboMilestone = (n: number) => n === 3 || n === 5 || (n >= 10 && n % 5 === 0);

/** The word and colour for a streak milestone. */
export function comboTier(streak: number) {
  if (streak >= 20) return { word: 'Legendary', tone: 'var(--red)' };
  if (streak >= 15) return { word: 'Unstoppable', tone: 'var(--red)' };
  if (streak >= 10) return { word: 'On fire', tone: 'var(--c3)' };
  if (streak >= 5) return { word: 'On a roll', tone: 'var(--c2)' };
  return { word: 'Combo', tone: 'var(--c1)' };
}

export function formatTime(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export interface Best {
  score: number;
  time: number;
}

const bestKey = (mode: Mode, region: string) => `pinpoint:best:${mode}:${region}`;

export function loadBest(mode: Mode, region: string): Best | null {
  try {
    return JSON.parse(localStorage.getItem(bestKey(mode, region)) ?? 'null');
  } catch {
    return null;
  }
}

/** Saves the run if it beats the stored best (higher score, then faster time). Returns true on a new record. */
export function saveBest(mode: Mode, region: string, run: Best) {
  const prev = loadBest(mode, region);
  if (prev && (prev.score > run.score || (prev.score === run.score && prev.time <= run.time))) return false;
  try {
    localStorage.setItem(bestKey(mode, region), JSON.stringify(run));
  } catch {
    /* storage unavailable */
  }
  return true;
}
