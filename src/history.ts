import { isMode, loadBest, MODE_IDS, type Best, type Mode } from './game';
import { regionKeys } from './regions';
import { loadRun, type DailyRun } from './daily';

/** One finished round, as the Scores screen lists it. */
export interface RunEntry {
  /** When it finished, ms since the epoch. */
  at: number;
  mode: Mode;
  /** Region key (see RegionDef.id): a region, continents joined with "+", "custom", "review" or "daily". */
  region: string;
  /** What the round was called when it was played: "Europe", "Custom", "Daily #12". */
  name: string;
  /** Share of the points earned, 0-1. */
  score: number;
  /** Time including any penalties, ms. */
  time: number;
  /** Countries asked. */
  count: number;
  /** Counted toward best scores: a full region with hints off. */
  ranked: boolean;
  /** Set a new best when it finished. */
  record?: boolean;
  /** The daily puzzle's number and its wrong clicks. */
  daily?: number;
  misses?: number;
}

const KEY = 'pinpoint:history';
/** Enough to look back over weeks of play without the list growing forever. */
const LIMIT = 200;

/** Every saved run, newest first. */
export function loadHistory(): RunEntry[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((r) => r && isMode(r.mode) && typeof r.at === 'number') : [];
  } catch {
    return [];
  }
}

export function addToHistory(run: RunEntry) {
  try {
    localStorage.setItem(KEY, JSON.stringify([run, ...loadHistory()].slice(0, LIMIT)));
  } catch {
    /* storage unavailable */
  }
}

/**
 * Every best score kept, from before the history existed too. Bests are only ever saved under a game and a region key
 * (see saveBest and regionKeys), so read those keys directly: scanning every key in storage costs a second once
 * other apps on the same origin have filled it.
 */
export function allBests(): { mode: Mode; region: string; best: Best }[] {
  const out: { mode: Mode; region: string; best: Best }[] = [];
  const regions = regionKeys();
  for (const mode of MODE_IDS)
    for (const region of regions) {
      const best = loadBest(mode, region);
      if (best && typeof best.score === 'number' && typeof best.time === 'number') out.push({ mode, region, best });
    }
  return out;
}

/** Every day's kept daily run (the first of the day), newest first. */
export function dailyRuns(today: number): { n: number; run: DailyRun }[] {
  const out: { n: number; run: DailyRun }[] = [];
  for (let n = today; n >= 1; n--) {
    const run = loadRun(n);
    if (run) out.push({ n, run });
  }
  return out;
}
