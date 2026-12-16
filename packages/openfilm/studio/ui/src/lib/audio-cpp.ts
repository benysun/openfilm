/**
 * The person's audio.cpp server, as Settings → Services → audio.cpp shows it (studio/server/providers/audio-cpp.mjs).
 */
import React from 'react';

export type AudioCppSlot = 'tts' | 'vc' | 'music' | 'sfx' | 'asr';

export interface AudioCppModel {
  id: string;
  name?: string;
  family?: string;
  task?: string;
  mode?: string;
  loaded?: boolean;
  configured?: boolean;
  path?: string;
}

export interface AudioCppState {
  url: string;
  saved: boolean;
  reachable: boolean;
  error?: string;
  models: AudioCppModel[];
  selected: Partial<Record<AudioCppSlot, string>>;
  /** voices the selected voice-over model offers */
  voices: string[];
  /** the voice kept for the selected voice-over model */
  voice: string;
}

async function call(method = 'GET', body?: unknown): Promise<AudioCppState> {
  const res = await fetch('/api/providers/audio-cpp', {
    method, cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => ({})) as Partial<AudioCppState> & { error?: string };
  if (!res.ok || !Array.isArray(data.models)) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as AudioCppState;
}

export function useAudioCpp(changed: () => void) {
  const [state, setState] = React.useState<AudioCppState | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const after = React.useRef(changed);
  after.current = changed;
  const run = React.useCallback(async (job: Promise<AudioCppState>) => {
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
    setAddress: (url: string) => run(call('PUT', { url })),
    setModels: (models: Partial<Record<AudioCppSlot, string>>) => run(call('PUT', { models })),
    setVoice: (voice: string) => run(call('PUT', { voice })),
  };
}

export type AudioCppHook = ReturnType<typeof useAudioCpp>;
