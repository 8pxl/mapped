import type { ReactNode } from 'react';
import { create } from 'zustand';
import { isMuted, setMuted, sfx } from './audio';
import { countriesFor, countryByCode, type Country } from './data';
import { Game, isComboMilestone, parseMode, saveBest, shuffle, type Mode, type Outcome } from './game';
import type { MapView, Paint, PickEvent } from './map';
import { addToHistory } from './history';
import { readPref, writePref } from './prefs';
import { dueCodes, loadDeck, recordOutcome } from './review';
import { parseChallenge, type Challenge } from './share';
import { loadRun, PENALTY_MS, saveRun, themeFor, todayNumber, type Theme } from './daily';
import { CONTINENTS, isContinent, parseRegionKey, selectionDef, type ContinentId, type RegionDef } from './regions';

export const PAINT_FOR: Record<Outcome, Paint> = { 0: 'missed', 1: 'c1', 2: 'c2', 3: 'c3' };

export interface Toast {
  id: number;
  content: ReactNode;
  tone: 'good' | 'bad' | 'meh';
}

/** One round of play. `game` is mutated in place; `tick` in the store re-renders after each change. */
export interface Session {
  game: Game;
  def: RegionDef;
  /** Counts toward best scores: a full region with hints off. */
  ranked: boolean;
  /** A whole region, not a retry of the ones to review. */
  full: boolean;
  /**
   * Every country on the map that can be clicked: the whole region, even when only some of it is asked. Clicking
   * one that isn't asked is a wrong answer like any other, so a short round still has to be told apart from its
   * neighbours.
   */
  field: Country[];
  /** A missed country that keeps flashing until the player clicks it. */
  pending: Country | null;
  finished: boolean;
  record: boolean;
  /** A friend's score to beat, from a shared link for this same round. */
  challenge: Challenge | null;
  /** The daily puzzle this round plays, if it is one; `first` when it's the day's first run, the one kept and guessed on. */
  daily: { n: number; theme: Theme; first: boolean } | null;
  resultsOpen: boolean;
}

/** The menu's sections: the daily puzzle, the learning games, or past scores. */
export type Section = 'daily' | 'learn' | 'scores';

/** How the menu picks what to play: continents on the map, a hand-picked list, or the review deck. */
export type PickerTab = 'map' | 'custom' | 'review';

/** Plays just these countries. The map is the smallest continent mix that holds them all, and all of it is live. */
export function poolDef(codes: string[], kind: 'custom' | 'review'): { def: RegionDef; pool: Country[] } | null {
  const pool = codes.map((c) => countryByCode.get(c)).filter((c): c is Country => !!c);
  const ids = [...new Set(pool.flatMap((c) => c.regions))].filter(isContinent);
  const base = selectionDef(ids);
  if (!base || !pool.length) return null;
  return { def: { ...base, id: kind, name: kind === 'custom' ? 'Custom' : 'Review' }, pool };
}

interface State {
  mode: Mode;
  hints: boolean;
  /** Continents picked on the menu. */
  selection: ContinentId[];
  picker: PickerTab;
  section: Section;
  /** Countries hand-picked on the menu's list, by code. */
  custom: string[];
  muted: boolean;
  screen: 'menu' | 'play';
  session: Session | null;
  /** The score to beat from the link that opened the app. It lasts until the player returns to the menu. */
  challenge: Challenge | null;
  tick: number;
  toast: Toast | null;
  /** Bumped to replay the prompt card's shake. */
  shake: number;

  setMode: (mode: Mode) => void;
  setHints: (on: boolean) => void;
  setSelection: (ids: ContinentId[]) => void;
  setPicker: (tab: PickerTab) => void;
  setCustom: (codes: string[]) => void;
  /** Plays a hand-picked list ("custom") or the review deck's due countries ("review"). */
  startPool: (kind: 'custom' | 'review', codes: string[]) => void;
  toggleMuted: () => void;
  start: (def: RegionDef, pool: Country[], full: boolean, field?: Country[]) => void;
  startSelected: () => void;
  /** Plays today's daily puzzle. */
  startDaily: () => void;
  /** Starts the current round over with the same countries. */
  restart: () => void;
  setSection: (section: Section) => void;
  goMenu: () => void;
  applyRoute: () => void;
  pick: (e: PickEvent) => void;
  /** An answer in Pick the flag: the country whose flag was picked on the board. */
  pickFlag: (code: string) => void;
  skip: () => void;
  showToast: (content: ReactNode, tone?: Toast['tone']) => void;
  setResultsOpen: (open: boolean) => void;
}

/** The live map, registered by the play screen while it is mounted. */
let map: MapView | null = null;
export const registerMap = (m: MapView | null) => {
  map = m;
};
export const getMap = () => map;

/**
 * Pick the flag's board: every flag on the round's map, shuffled once per game, and per question the wrong flags
 * already picked for it. A skipped question comes back with its misses still struck out.
 */
const boards = new WeakMap<Game, { order: Country[]; struck: Map<string, Set<string>> }>();
export function boardFor(s: Session) {
  let board = boards.get(s.game);
  if (!board) boards.set(s.game, (board = { order: shuffle([...s.field]), struck: new Map() }));
  return board;
}
export function struckFor(s: Session, target: Country) {
  const { struck } = boardFor(s);
  let set = struck.get(target.code);
  if (!set) struck.set(target.code, (set = new Set()));
  return set;
}

let toastTimer = 0;
let toastId = 0;

export const routeUrl = (region: RegionDef, mode: Mode) => `/${region.id}${mode !== 'name' ? `?mode=${mode}` : ''}`;

const ALL = CONTINENTS.map((c) => c.id as ContinentId);

/** The saved selection, carrying over the single region the earlier menu remembered. */
function savedSelection(): ContinentId[] {
  const saved = readPref('selection');
  if (saved) return saved.split(',').filter(isContinent);
  const old = readPref('region');
  if (old === 'world') return ALL;
  return isContinent(old) ? [old] : [];
}

export const useStore = create<State>()((set, get) => {
  const bump = () => set((s) => ({ tick: s.tick + 1 }));
  const patchSession = (patch: Partial<Session>) => set((s) => (s.session ? { session: { ...s.session, ...patch } } : {}));

  const toMenu = () => {
    clearTimeout(toastTimer);
    set({ screen: 'menu', session: null, toast: null, challenge: null });
  };

  const finish = () => {
    const s = get().session!;
    const g = s.game;
    sfx.finish();
    if (s.daily?.first) saveRun(s.daily.n, { time: g.elapsed, misses: g.misses });
    const record = !s.daily && s.ranked && saveBest(g.mode, g.region, { score: g.finalScore, time: g.elapsed });
    addToHistory({
      at: Date.now(),
      mode: g.mode,
      region: g.region,
      name: s.def.name,
      score: g.finalScore,
      time: g.elapsed,
      count: g.pool.length,
      ranked: s.ranked,
      ...(record && { record }),
      ...(s.daily && { daily: s.daily.n, misses: g.misses }),
    });
    patchSession({ finished: true, record });
    setTimeout(() => {
      if (get().session?.game === g) patchSession({ resultsOpen: true });
    }, 650);
  };

  const advance = () => {
    bump();
    if (get().session!.game.done) finish();
  };

  return {
    mode: parseMode(readPref('mode')),
    hints: readPref('hints') === '1',
    selection: savedSelection(),
    picker: (['map', 'custom', 'review'] as const).find((t) => t === readPref('picker')) ?? 'map',
    section: (['learn', 'scores'] as const).find((x) => x === readPref('section')) ?? 'daily',
    custom: readPref('custom').split(',').filter((c) => countryByCode.has(c)),
    muted: isMuted(),
    screen: 'menu',
    session: null,
    challenge: null,
    tick: 0,
    toast: null,
    shake: 0,

    setMode: (mode) => {
      writePref('mode', mode);
      set({ mode });
    },
    setHints: (hints) => {
      writePref('hints', hints ? '1' : '0');
      set({ hints });
    },
    setSelection: (selection) => {
      writePref('selection', selection.join(','));
      set({ selection });
    },
    setSection: (section) => {
      writePref('section', section);
      set({ section });
    },
    setPicker: (picker) => {
      writePref('picker', picker);
      set({ picker });
    },
    setCustom: (custom) => {
      writePref('custom', custom.join(','));
      set({ custom });
    },

    startPool: (kind, codes) => {
      const round = poolDef(codes, kind);
      if (!round) return;
      const { mode } = get();
      const params = new URLSearchParams();
      if (mode !== 'name') params.set('mode', mode);
      if (kind === 'custom') params.set('c', round.pool.map((c) => c.code).join(','));
      const query = params.toString().replace(/%2C/g, ',');
      history.pushState({ fromMenu: true }, '', `/${kind}${query ? `?${query}` : ''}`);
      get().start(round.def, round.pool, false);
    },

    toggleMuted: () => {
      setMuted(!isMuted());
      set({ muted: isMuted() });
    },

    start: (def, pool, full, field = countriesFor(def)) => {
      const { mode, hints, challenge } = get();
      if (full) get().setSelection(def.members);
      clearTimeout(toastTimer);
      set({
        screen: 'play',
        toast: null,
        session: {
          game: new Game(mode, def.id, pool),
          def,
          ranked: full && !hints,
          full,
          field,
          pending: null,
          finished: false,
          record: false,
          resultsOpen: false,
          challenge: full && challenge?.region === def.id && challenge.mode === mode ? challenge : null,
          daily: null,
        },
      });
    },

    startDaily: () => {
      const n = todayNumber();
      const theme = themeFor(n);
      const pool = theme.codes.map((c) => countryByCode.get(c)!);
      const ids = [...new Set(pool.flatMap((c) => c.regions))].filter(isContinent);
      const base = selectionDef(ids)!;
      const def: RegionDef = { ...base, id: 'daily', name: `Daily #${n}` };
      if (location.pathname !== '/daily') history.pushState({ fromMenu: true }, '', '/daily');
      clearTimeout(toastTimer);
      set({
        screen: 'play',
        toast: null,
        challenge: null,
        session: {
          game: new Game('name', 'daily', pool, PENALTY_MS),
          def,
          ranked: true,
          full: false,
          field: countriesFor(def),
          pending: null,
          finished: false,
          record: false,
          resultsOpen: false,
          challenge: null,
          daily: { n, theme, first: !loadRun(n) },
        },
      });
    },

    restart: () => {
      const { session, start, startDaily } = get();
      if (!session) return;
      if (session.daily) return startDaily();
      if (session.full) return start(session.def, countriesFor(session.def), true);
      start(session.def, session.game.pool, false, session.field);
    },

    startSelected: () => {
      const { selection, mode, start } = get();
      const def = selectionDef(selection);
      if (!def) return;
      history.pushState({ fromMenu: true }, '', routeUrl(def, mode));
      start(def, countriesFor(def), true);
    },

    /** Leaves a round for the menu: steps back through history when the menu is where we came from. */
    goMenu: () => {
      if (history.state?.fromMenu) history.back();
      else {
        history.replaceState(null, '', '/');
        toMenu();
      }
    },

    /**
     * "/" is the menu; "/<region>" plays it ("/europe+africa" for a mix), with "?mode=flag" for Flag only.
     * "/custom?c=fr,de" plays a hand-picked list and "/review" the countries due for review.
     */
    applyRoute: () => {
      const key = decodeURIComponent(location.pathname.replace(/^\/+|\/+$/g, ''));
      const params = new URLSearchParams(location.search);
      if (key === 'daily') {
        get().startDaily();
        return;
      }
      if (key === 'custom' || key === 'review') {
        const mode = parseMode(params.get('mode'));
        if (mode !== get().mode) get().setMode(mode);
        const deck = loadDeck(mode);
        const codes = key === 'custom' ? (params.get('c') ?? '').split(',') : dueCodes(deck).length ? dueCodes(deck) : Object.keys(deck);
        const round = poolDef(codes, key);
        if (round) {
          set({ challenge: null });
          get().start(round.def, round.pool, false);
          return;
        }
      }
      const def = key ? parseRegionKey(key) : null;
      if (!def) {
        if (key) history.replaceState(null, '', '/');
        toMenu();
        return;
      }
      const mode = parseMode(params.get('mode'));
      if (mode !== get().mode) get().setMode(mode);
      set({ challenge: parseChallenge(params, def.id, mode) });
      get().start(def, countriesFor(def), true);
    },

    pick: ({ shape, active, at, alts }) => {
      const s = get().session;
      if (!s || !map) return;
      const { game } = s;
      // A tap in a microstate's touch ring could mean it or the land around it: take the one being asked for.
      const wanted = alts?.find((a) => a.code === (s.pending?.code ?? game.current?.code));
      if (wanted) {
        shape = wanted;
        active = true;
      }
      const toast = get().showToast;
      const shake = () => set((st) => ({ shake: st.shake + 1 }));

      if (s.pending) {
        if (shape.code !== s.pending.code) {
          toast(
            <>
              That's {shape.name || 'the sea'}. <small>Click the flashing country</small>
            </>,
            'bad',
          );
          shake();
          return;
        }
        map.clearReveal();
        map.stamp(at, s.pending.code, 'missed');
        sfx.click();
        toast(
          <>
            {s.pending.name} <small>noted for review</small>
          </>,
        );
        patchSession({ pending: null });
        advance();
        return;
      }
      if (game.done) return;
      if (!active) {
        if (shape.name)
          toast(
            <>
              {shape.name} <small>isn't in this quiz</small>
            </>,
          );
        return;
      }
      const code = shape.code!;
      if (game.results.has(code)) {
        toast(
          <>
            {shape.name} <small>already found</small>
          </>,
        );
        return;
      }
      if (s.daily) {
        const target = game.current!;
        const r = game.answer(code);
        if (r.kind === 'correct') {
          map.paint(code, 'c1');
          map.stamp(at, code, 'c1');
          sfx.correct(r.streak);
          clearTimeout(toastTimer);
          set({ toast: null });
          advance();
          return;
        }
        map.flash(code);
        map.miss(at);
        sfx.wrong();
        navigator.vibrate?.(35);
        shake();
        const hint = map.pointToward(at, target.code);
        const where = hint ? `${hint.km ? `${hint.km.toLocaleString()} km ` : ''}${hint.dir}` : '';
        toast(
          <>
            That's {shape.name}. <small>+{PENALTY_MS / 1000}s{where ? ` · ${target.name} is ${where}` : ''}</small>
          </>,
          'bad',
        );
        bump();
        return;
      }
      const target = game.current!;
      const r = game.answer(code);
      if (r.kind === 'correct') {
        // Slips join the review deck; first-try finds move deck cards along (unless hints made them easy).
        recordOutcome(game.mode, code, r.attempt as Outcome, !get().hints);
        const paint = PAINT_FOR[r.attempt as Outcome];
        map.paint(code, paint);
        map.stamp(at, code, paint);
        if (r.attempt === 1) sfx.correct(r.streak);
        else sfx.late();
        if (r.attempt === 1 && isComboMilestone(r.streak)) {
          sfx.combo(r.streak);
          // With reduced motion the HUD's streak count says it instead.
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches) map.combo(at, r.streak);
        }
        // No toast for a find: the stamp says it. Clear a leftover miss message so it doesn't linger.
        clearTimeout(toastTimer);
        set({ toast: null });
        advance();
      } else if (r.kind === 'wrong') {
        map.flash(code);
        map.miss(at);
        sfx.wrong();
        navigator.vibrate?.(35);
        shake();
        // Point toward the answer; in Flag only and Capitals say where it is without naming it.
        const hint = map.pointToward(at, target.code);
        const where = hint ? `${hint.km ? `${hint.km.toLocaleString()} km ` : ''}${hint.dir}` : '';
        const hidden = game.mode === 'flag' || game.mode === 'capital';
        const subject = hidden ? "It's" : `${target.name} is`;
        // In Capitals, name the clicked country's capital too, so a miss still teaches one.
        const theirs = game.mode === 'capital' && shape.code ? countryByCode.get(shape.code)?.capital : null;
        toast(
          <>
            That's {shape.name}
            {theirs ? `, capital ${theirs}` : ''}.{' '}
            <small>{where ? `${subject} ${where}` : `${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left`}</small>
          </>,
          'bad',
        );
        bump();
      } else {
        map.flash(code);
        map.miss(at);
        recordOutcome(game.mode, target.code, 0);
        map.paint(target.code, 'missed');
        map.reveal(target.code);
        sfx.reveal();
        shake();
        toast(
          <>
            That's {shape.name}. <b>{target.name}</b> <small>is flashing, click it</small>
          </>,
          'bad',
        );
        patchSession({ pending: target });
        bump();
      }
    },

    pickFlag: (code) => {
      const s = get().session;
      if (!s || s.finished) return;
      const { game } = s;
      const toast = get().showToast;
      const shake = () => set((st) => ({ shake: st.shake + 1 }));
      const picked = countryByCode.get(code)!;

      if (s.pending) {
        if (code !== s.pending.code) {
          toast(
            <>
              That's {picked.name}. <small>Pick the flashing flag</small>
            </>,
            'bad',
          );
          shake();
          return;
        }
        sfx.click();
        toast(
          <>
            {s.pending.name} <small>noted for review</small>
          </>,
        );
        patchSession({ pending: null });
        advance();
        return;
      }
      if (game.done || game.results.has(code)) return;
      const target = game.current!;
      const struck = struckFor(s, target);
      if (struck.has(code)) return;
      const r = game.answer(code);
      if (r.kind === 'correct') {
        recordOutcome(game.mode, code, r.attempt as Outcome, !get().hints);
        if (r.attempt === 1) sfx.correct(r.streak);
        else sfx.late();
        if (r.attempt === 1 && isComboMilestone(r.streak)) sfx.combo(r.streak);
        clearTimeout(toastTimer);
        set({ toast: null });
        advance();
        return;
      }
      struck.add(code);
      shake();
      if (r.kind === 'wrong') {
        sfx.wrong();
        navigator.vibrate?.(35);
        toast(
          <>
            That's {picked.name}. <small>{`${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left`}</small>
          </>,
          'bad',
        );
        bump();
        return;
      }
      recordOutcome(game.mode, target.code, 0);
      sfx.reveal();
      toast(
        <>
          That's {picked.name}. <b>{target.name}</b> <small>is flashing, pick it</small>
        </>,
        'bad',
      );
      patchSession({ pending: target });
      bump();
    },

    skip: () => {
      const s = get().session;
      if (!s || s.pending || s.daily || s.game.pool.length - s.game.answered < 2) return;
      s.game.skip();
      sfx.click();
      bump();
    },

    showToast: (content, tone = 'meh') => {
      clearTimeout(toastTimer);
      set({ toast: { id: ++toastId, content, tone } });
      toastTimer = window.setTimeout(() => set({ toast: null }), 1600);
    },

    setResultsOpen: (resultsOpen) => patchSession({ resultsOpen }),
  };
});
