import { Component, lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Menu } from './components/Menu';
import { useStore } from './store';

// The play screen carries the detailed world atlas, about half the download. Load it apart so the menu shows
// sooner on a slow connection, and start fetching it as soon as the first screen is up.
const importPlay = () => import('./components/Play');

/**
 * The play screen is a separate file whose name changes with every deploy. A tab opened before a deploy asks for the
 * old name, which no longer exists (the server answers with the app's HTML), so reload once to pick up the new build.
 * Only reload when the live index.html really names a different build: a dropped connection fails the same way, and
 * reloading then trades a working page for the browser's offline page. The timestamp keeps it from looping.
 */
const RELOADED = 'mapped:reloaded-for-update';

/** Whether the site now serves another build: its index.html no longer loads the script this page runs. */
async function isStaleDeploy() {
  if (import.meta.env.DEV || !navigator.onLine) return false;
  try {
    const res = await fetch(import.meta.env.BASE_URL, { cache: 'no-store' });
    if (!res.ok || new URL(res.url).origin !== location.origin) return false;
    const html = await res.text();
    // A captive portal or error page isn't a new deploy: it has to be the app's own page, naming its main script.
    return /\/assets\/index-[\w-]+\.js/.test(html) && !html.includes(new URL(import.meta.url).pathname);
  } catch {
    return false;
  }
}

function reloadOnce() {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) <= 30_000) return false;
    sessionStorage.setItem(RELOADED, String(Date.now()));
  } catch {
    return false;
  }
  location.reload();
  return true;
}

async function loadPlay() {
  try {
    return await importPlay();
  } catch (err) {
    if ((await isStaleDeploy()) && reloadOnce()) return new Promise<never>(() => {});
    throw err;
  }
}

/** React.lazy keeps a failed load, so trying again needs a new one. Shared so a later round doesn't load it again. */
const lazyPlay = () => lazy(() => loadPlay().then((m) => ({ default: m.Play })));
let Play = lazyPlay();

/** Shown while the play screen's code downloads. Matches the splash in index.html. */
function Loading() {
  return (
    <div className="boot" role="status">
      <span className="boot-lines" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      <span>Loading the map…</span>
    </div>
  );
}

/**
 * If the play screen can't load (offline, or still failing after the reload), say so instead of a blank page, and
 * try again when asked or when the connection comes back.
 */
class LoadFailed extends Component<{ onRetry: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  retry = () => {
    this.props.onRetry();
    this.setState({ failed: false });
  };
  componentDidMount() {
    this.componentDidUpdate();
  }
  componentDidUpdate() {
    if (this.state.failed) window.addEventListener('online', this.retry);
    else window.removeEventListener('online', this.retry);
  }
  componentWillUnmount() {
    window.removeEventListener('online', this.retry);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="boot" role="alert">
        <span>Couldn’t load the map. Check your connection.</span>
        <button className="btn" onClick={this.retry}>
          Try again
        </button>
      </div>
    );
  }
}

function PlayScreen() {
  const [Screen, setScreen] = useState(() => Play);
  const retry = useCallback(() => {
    Play = lazyPlay();
    setScreen(() => Play);
  }, []);
  return (
    <LoadFailed onRetry={retry}>
      <Suspense fallback={<Loading />}>
        <Screen />
      </Suspense>
    </LoadFailed>
  );
}

export function App() {
  const screen = useStore((s) => s.screen);
  const title = useStore((s) => (s.session ? `${s.session.def.name} · mapped!` : 'mapped!'));

  // Browser back/forward move between the menu and rounds.
  useEffect(() => {
    const { applyRoute } = useStore.getState();
    applyRoute();
    window.addEventListener('popstate', applyRoute);
    return () => window.removeEventListener('popstate', applyRoute);
  }, []);

  // A sideways two-finger swipe would navigate back. Nothing here scrolls sideways, so swallow it everywhere;
  // the map listens on its own element first and still pans. overscroll-behavior covers Chrome, this covers Safari.
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) e.preventDefault();
    };
    document.addEventListener('wheel', onWheel, { passive: false });
    return () => document.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    document.title = title;
  }, [title]);

  // Only a warm-up: if it fails, the play screen tries again when it opens, so never reload or show an error here.
  useEffect(() => {
    importPlay().catch(() => {});
  }, []);

  return screen === 'play' ? <PlayScreen /> : <Menu />;
}
