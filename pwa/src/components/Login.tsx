import { useState } from "react";
import { DEFAULT_API_BASE, devKey, getStoredBase } from "../lib/api";
import { Spinner } from "./ui";

interface Props {
  initialError?: string | null;
  onConnect: (key: string, baseUrl: string) => Promise<string | null>;
}

export function Login({ initialError, onConnect }: Props) {
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(() => getStoredBase());
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const localDevKey = devKey();

  const connect = async (useKey: string, useBase: string) => {
    if (submitting) return;
    const trimmedKey = useKey.trim();
    const trimmedBase = useBase.trim().replace(/\/+$/, "");
    if (!trimmedKey) {
      setError("Enter your personal API key.");
      return;
    }
    if (!trimmedBase) {
      setError("Enter the API base URL.");
      return;
    }
    setSubmitting(true);
    setError(null);
    const result = await onConnect(trimmedKey, trimmedBase);
    if (result) {
      setError(result);
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full flex-col justify-center px-5 py-10">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <img
            src="/brand/exptrack-mark.png"
            alt="ExpTrack logo"
            width={84}
            height={84}
            className="h-[84px] w-[84px] rounded-[24px] object-cover shadow-xl shadow-emerald-500/15"
          />
          <h1 className="mt-4 text-2xl font-bold tracking-tight">ExpTrack</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Daily money tracker · expenses &amp; savings · private &amp; personal
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void connect(key, baseUrl);
          }}
          className="space-y-4 rounded-3xl border border-line bg-card p-5"
        >
          <label className="block">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
              Personal API key
            </span>
            <input
              type="password"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                if (error) setError(null);
              }}
              autoComplete="current-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Paste PERSONAL_API_KEY"
              className="mt-1.5 w-full rounded-xl border border-line bg-card2 px-3.5 py-3 text-[15px] text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
            />
          </label>

          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-xs font-medium text-zinc-500 underline-offset-4 hover:text-zinc-300 hover:underline"
            >
              {showAdvanced ? "Hide" : "Change"} API URL
            </button>
            {showAdvanced ? (
              <label className="mt-2 block">
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                  API base URL
                </span>
                <input
                  type="url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={DEFAULT_API_BASE}
                  className="mt-1.5 w-full rounded-xl border border-line bg-card2 px-3.5 py-3 font-mono text-sm text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
                />
              </label>
            ) : (
              <p className="mt-1 break-all font-mono text-[11px] text-zinc-600">{baseUrl}</p>
            )}
          </div>

          {error ? (
            <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-200">
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-white py-3.5 text-[15px] font-semibold text-black transition active:scale-[0.99] disabled:opacity-60"
          >
            {submitting ? <Spinner className="h-4 w-4" /> : null}
            {submitting ? "Connecting…" : "Connect"}
          </button>

          {localDevKey ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setKey(localDevKey);
                void connect(localDevKey, baseUrl);
              }}
              className="w-full rounded-2xl border border-line bg-card2 py-3 text-sm font-semibold text-zinc-200 transition active:scale-[0.99] disabled:opacity-60"
            >
              Use local dev key
            </button>
          ) : null}
        </form>

        <p className="mt-4 px-4 text-center text-[11px] leading-relaxed text-zinc-600">
          Your key is the <span className="font-mono text-zinc-500">PERSONAL_API_KEY</span> secret you set on the
          Worker. It never leaves this device except as the Authorization header to your own API.
        </p>
      </div>
    </div>
  );
}
