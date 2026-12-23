import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Settings, TabId } from "./lib/types";
import {
  ApiError,
  apiFetch,
  getSessionKey,
  getStoredBase,
  initSession,
  setSessionKey,
  setStoredBase,
} from "./lib/api";
import { formatShortDate, localDateInTz } from "./lib/format";
import { Login } from "./components/Login";
import { TodayTab } from "./components/TodayTab";
import { HistoryTab } from "./components/HistoryTab";
import { SavingsTab } from "./components/SavingsTab";
import { SummaryTab } from "./components/SummaryTab";
import { Spinner } from "./components/ui";
import { ChartIcon, ListIcon, RefreshIcon, SavingsIcon, WalletIcon } from "./components/icons";

interface Toast {
  id: number;
  message: string;
  kind: "ok" | "error";
}

const TABS: { id: TabId; label: string; icon: ReactNode }[] = [
  { id: "today", label: "Today", icon: <WalletIcon className="h-5 w-5" /> },
  { id: "history", label: "History", icon: <ListIcon className="h-5 w-5" /> },
  { id: "savings", label: "Savings", icon: <SavingsIcon className="h-5 w-5" /> },
  { id: "summary", label: "Summary", icon: <ChartIcon className="h-5 w-5" /> },
];

export default function App() {
  const [sessionKey, setSessionKeyState] = useState<string>(() => initSession());
  const [settings, setSettings] = useState<Settings | null>(null);
  const [booting, setBooting] = useState<boolean>(() => Boolean(getSessionKey()));
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("today");
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((message: string, kind: "ok" | "error" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), message, kind });
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, []);

  // Boot: when we have a session key, load settings (also validates the key).
  useEffect(() => {
    if (!sessionKey) {
      setBooting(false);
      setSettings(null);
      return;
    }
    let alive = true;
    setBooting(true);
    setBootError(null);
    apiFetch<Settings>("/api/settings")
      .then((s) => {
        if (!alive) return;
        setSettings(s);
        setAuthNotice(null);
        setBooting(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setBooting(false);
        if (err instanceof ApiError && err.status === 401) {
          setSessionKey(null);
          setSessionKeyState("");
          setSettings(null);
          setAuthNotice("Your API key was rejected. Check PERSONAL_API_KEY and try again.");
          return;
        }
        setBootError(err instanceof Error ? err.message : "Could not reach the ExpTrack API.");
      });
    return () => {
      alive = false;
    };
  }, [sessionKey, bootAttempt]);

  const handleConnect = useCallback(async (key: string, baseUrl: string): Promise<string | null> => {
    setStoredBase(baseUrl);
    setSessionKey(key);
    try {
      const s = await apiFetch<Settings>("/api/settings");
      setSettings(s);
      setAuthNotice(null);
      setBootError(null);
      setBooting(false);
      setSessionKeyState(key);
      setTab("today");
      return null;
    } catch (err) {
      setSessionKey(null);
      if (err instanceof ApiError && (err.status === 401 || err.status === 0)) return err.message;
      return err instanceof Error ? err.message : "Could not connect.";
    }
  }, []);

  const handleUnauthorized = useCallback(() => {
    setSessionKey(null);
    setSessionKeyState("");
    setSettings(null);
    setBooting(false);
    setAuthNotice("Your session expired or the API key is invalid. Please sign in again.");
  }, []);

  const handleSignOut = useCallback(() => {
    setSessionKey(null);
    setSessionKeyState("");
    setSettings(null);
    setBooting(false);
    setAuthNotice(null);
  }, []);

  const handleChanged = useCallback(() => setVersion((v) => v + 1), []);

  const handleSettingsUpdated = useCallback((next: Settings) => {
    setSettings(next);
    setVersion((v) => v + 1);
  }, []);

  if (booting) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 text-zinc-500">
        <Spinner className="h-6 w-6" />
        <span className="text-sm">Loading ExpTrack…</span>
      </div>
    );
  }

  if (!sessionKey) {
    return <Login key={authNotice ?? "login"} initialError={authNotice} onConnect={handleConnect} />;
  }

  if (!settings) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-card text-2xl">
          📡
        </div>
        <h1 className="mt-4 text-xl font-bold tracking-tight">Can't reach the ExpTrack API</h1>
        <p className="mt-2 max-w-xs text-sm text-zinc-400">{bootError ?? "Something went wrong while connecting."}</p>
        <p className="mt-2 break-all font-mono text-[11px] text-zinc-600">{getStoredBase()}</p>
        <button
          type="button"
          onClick={() => setBootAttempt((n) => n + 1)}
          className="mt-5 flex items-center gap-2 rounded-2xl bg-white px-5 py-3 text-sm font-semibold text-black transition active:scale-95"
        >
          <RefreshIcon className="h-4 w-4" />
          Try again
        </button>
        <button
          type="button"
          onClick={handleSignOut}
          className="mt-3 text-xs font-medium text-zinc-500 underline-offset-4 hover:underline"
        >
          Sign in with a different key
        </button>
      </div>
    );
  }

  const todayStr = localDateInTz(new Date(), settings.timezone);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col">
      <header className="pt-safe sticky top-0 z-30 border-b border-line bg-app/85 backdrop-blur-xl">
        <div className="flex items-center justify-between px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <img
              src="/brand/exptrack-mark.png"
              alt="ExpTrack logo"
              width={32}
              height={32}
              className="h-8 w-8 rounded-xl object-cover shadow-sm shadow-emerald-500/10"
            />
            <div>
              <div className="text-[15px] font-bold leading-tight tracking-tight">ExpTrack</div>
              <div className="text-[10px] uppercase tracking-[0.16em] text-zinc-500">Daily money tracker</div>
            </div>
          </div>
          <div className="tnum text-xs font-medium text-zinc-400">{formatShortDate(todayStr)}</div>
        </div>
      </header>

      <main className="flex-1 px-4 pb-32 pt-4">
        {tab === "today" ? (
          <TodayTab
            settings={settings}
            version={version}
            onChanged={handleChanged}
            onOpenSavings={() => setTab("savings")}
            onUnauthorized={handleUnauthorized}
            notify={notify}
          />
        ) : null}
        {tab === "history" ? (
          <HistoryTab
            settings={settings}
            version={version}
            onChanged={handleChanged}
            onUnauthorized={handleUnauthorized}
            notify={notify}
          />
        ) : null}
        {tab === "savings" ? (
          <SavingsTab
            settings={settings}
            version={version}
            onChanged={handleChanged}
            onUnauthorized={handleUnauthorized}
            notify={notify}
          />
        ) : null}
        {tab === "summary" ? (
          <SummaryTab
            settings={settings}
            version={version}
            onSettingsUpdated={handleSettingsUpdated}
            onUnauthorized={handleUnauthorized}
            onSignOut={handleSignOut}
            notify={notify}
          />
        ) : null}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-app/90 backdrop-blur-xl">
        <div className="pb-safe mx-auto flex w-full max-w-md items-stretch justify-around px-4 pt-1.5">
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                aria-current={active ? "page" : undefined}
                className="flex flex-1 flex-col items-center gap-0.5 pb-2 pt-1"
              >
                <span
                  className={`flex h-9 w-14 items-center justify-center rounded-full transition ${
                    active ? "bg-white/10 text-white" : "text-zinc-500"
                  }`}
                >
                  {t.icon}
                </span>
                <span className={`text-[11px] font-medium ${active ? "text-white" : "text-zinc-500"}`}>
                  {t.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {toast ? (
        <div
          key={toast.id}
          role="status"
          className={`animate-toast-in fixed bottom-24 left-1/2 z-[60] max-w-[calc(100vw-2rem)] -translate-x-1/2 truncate rounded-full px-4 py-2.5 text-sm font-medium shadow-2xl ${
            toast.kind === "error" ? "bg-red-500 text-white" : "bg-white text-black"
          }`}
        >
          {toast.message}
        </div>
      ) : null}
    </div>
  );
}
