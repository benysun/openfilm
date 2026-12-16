/**
 * The person's Pexels search proxy, as Settings → Services → Pexels proxy shows it
 * (studio/server/providers/pexels-proxy.mjs).
 */
import React from 'react';

export interface PexelsProxyState {
  url: string;
  saved: boolean;
  headerName: string;
  hasHeaderValue: boolean;
  last4: string;
  reachable: boolean;
  error?: string;
}

async function call(method = 'GET', body?: unknown): Promise<PexelsProxyState> {
  const res = await fetch('/api/providers/pexels-proxy', {
    method, cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => ({})) as Partial<PexelsProxyState> & { error?: string };
  if (!res.ok || typeof data.url !== 'string') throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as PexelsProxyState;
}

export function usePexelsProxy(changed: () => void) {
  const [state, setState] = React.useState<PexelsProxyState | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const after = React.useRef(changed);
  after.current = changed;
  const run = React.useCallback(async (job: Promise<PexelsProxyState>) => {
    setBusy(true);
    try {
      setState(await job);
      setProblem(null);
      after.current();
      return true;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      return false;
    } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void run(call()); }, [run]);
  return {
    state, problem, busy,
    check: () => run(call()),
    save: (fields: { url: string; headerName: string; headerValue: string }) => run(call('PUT', fields)),
    remove: () => run(call('DELETE')),
  };
}

export type PexelsProxyHook = ReturnType<typeof usePexelsProxy>;
