import { useMemo, useState } from 'react';
import { todayNumber } from '../daily';
import { formatTime, type Mode } from '../game';
import { allBests, dailyRuns, loadHistory, type RunEntry } from '../history';
import { parseRegionKey, REGIONS } from '../regions';
import { Badge, MODES, modeTitle } from './shared';

const pct = (score: number) => `${Math.round(score * 100)}%`;
const modeOrder = (m: Mode) => MODES.findIndex((x) => x.id === m);
/** The world, then single continents in menu order, then mixes. */
const regionOrder = (key: string) => {
  const i = REGIONS.findIndex((r) => r.id === key);
  return i < 0 ? REGIONS.length + key.split('+').length : i;
};

/** Built once: toLocaleDateString makes a new formatter on every call, which adds up over a list of runs. */
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/** Rows a list shows at first, and how many more each "Show more" adds: a long account's hundreds of rows take seconds to lay out. */
const FIRST = 20;
const STEP = 40;

/** Below a cut-short list: shows the next rows and says how many are still hidden. */
function ShowMore({ hidden, onMore }: { hidden: number; onMore: () => void }) {
  if (hidden <= 0) return null;
  return (
    <button type="button" className="btn-ghost score-more" onClick={onMore}>
      Show {Math.min(hidden, STEP)} more
      <small>{hidden} hidden</small>
    </button>
  );
}

/** "Today", "Yesterday", or a short date. */
function when(at: number, now = new Date()) {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const ago = Math.round((day(now) - day(new Date(at))) / 86_400_000);
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  return shortDate.format(at);
}

function Chip({ mode, daily }: { mode: Mode; daily?: boolean }) {
  const m = MODES.find((x) => x.id === mode)!;
  return daily ? (
    <span className="route route-sm route-daily" title="Daily">
      D
    </span>
  ) : (
    <span className={`route route-sm route-${mode}`} title={m.title}>
      {m.code}
    </span>
  );
}

/** Past rounds: the daily at a glance, the best run per game and region, and the latest runs. */
export function ScoresPanel({ onPlay }: { onPlay: () => void }) {
  const today = todayNumber();
  const { history, bests, days } = useMemo(
    () => ({
      history: loadHistory(),
      bests: allBests().sort((a, b) => modeOrder(a.mode) - modeOrder(b.mode) || regionOrder(a.region) - regionOrder(b.region)),
      days: dailyRuns(today),
    }),
    [today],
  );
  const [shownBests, setShownBests] = useState(FIRST);
  const [shownRecent, setShownRecent] = useState(FIRST);
  const fastest = days.reduce<(typeof days)[number] | null>((a, d) => (!a || d.run.time < a.run.time ? d : a), null);

  if (!history.length && !bests.length && !days.length)
    return (
      <section className="scores-panel scores-empty">
        <p className="eyebrow">No runs yet</p>
        <p>Finish a round and it shows up here, with your best for each game and region.</p>
        <button className="btn map-it" onClick={onPlay}>
          Play today’s daily
        </button>
      </section>
    );

  return (
    <div className="scores-panel">
      {days.length > 0 && (
        <section className="menu-section" aria-labelledby="scores-daily">
          <h2 className="eyebrow" id="scores-daily">
            Daily
          </h2>
          <div className="scores-stats">
            <span>
              <small>Fastest</small>
              <b className="figure">{formatTime(fastest!.run.time)}</b>
              <em>#{fastest!.n}</em>
            </span>
            <span>
              <small>Days played</small>
              <b className="figure">{days.length}</b>
            </span>
            <span>
              <small>Guessed</small>
              <b className="figure">
                {days.filter((d) => d.run.guess === 'right').length}
                <small> / {days.length}</small>
              </b>
            </span>
          </div>
        </section>
      )}

      {bests.length > 0 && (
        <section className="menu-section" aria-labelledby="scores-best">
          <h2 className="eyebrow" id="scores-best">
            Best runs
          </h2>
          <ol className="score-list">
            {bests.slice(0, shownBests).map(({ mode, region, best }) => {
              const def = parseRegionKey(region);
              return (
                <li key={`${mode}:${region}`} className="score-row">
                  <Chip mode={mode} />
                  <span className="score-name">
                    {def && <Badge region={def} />}
                    <b>{def?.name ?? region}</b>
                    <small>{modeTitle(mode)}</small>
                  </span>
                  <b className="figure">{pct(best.score)}</b>
                  <span className="figure score-time">{formatTime(best.time)}</span>
                </li>
              );
            })}
          </ol>
          <ShowMore hidden={bests.length - shownBests} onMore={() => setShownBests((n) => n + STEP)} />
        </section>
      )}

      {history.length > 0 && (
        <section className="menu-section" aria-labelledby="scores-recent">
          <h2 className="eyebrow" id="scores-recent">
            Recent runs
          </h2>
          <ol className="score-list">
            {history.slice(0, shownRecent).map((r) => (
              <RecentRow key={r.at} run={r} />
            ))}
          </ol>
          <ShowMore hidden={history.length - shownRecent} onMore={() => setShownRecent((n) => n + STEP)} />
        </section>
      )}
    </div>
  );
}

function RecentRow({ run: r }: { run: RunEntry }) {
  const daily = r.daily !== undefined;
  const tag = r.record ? 'New best' : !daily && !r.ranked ? (r.region === 'custom' || r.region === 'review' ? null : 'Practice') : null;
  return (
    <li className="score-row">
      <Chip mode={r.mode} daily={daily} />
      <span className="score-name">
        <b>{r.name}</b>
        <small>
          <span>
            {when(r.at)} · {r.count} {r.count === 1 ? 'country' : 'countries'}
          </span>
          {tag && <span className={`score-tag${r.record ? ' record' : ''}`}>{tag}</span>}
        </small>
      </span>
      {daily ? (
        <span className="figure score-misses">
          {r.misses}
          <small> {r.misses === 1 ? 'miss' : 'misses'}</small>
        </span>
      ) : (
        <b className="figure">{pct(r.score)}</b>
      )}
      <span className="figure score-time">{formatTime(r.time)}</span>
    </li>
  );
}
