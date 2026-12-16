/**
 * audio.cpp in Settings → Services: TTS, voice changing, music, sound effects and transcription run by the person's own
 * audio.cpp server (studio/server/providers/audio-cpp.mjs). It reads the models the server offers and lets each kind
 * pick one; the choices are used by the media commands and the agent like any other service.
 */
import React from 'react';
import { RefreshCw } from 'lucide-react';
import { useT } from '@/i18n';
import { useAudioCpp, type AudioCppModel, type AudioCppSlot } from '@/lib/audio-cpp';
import type { OwnProvider } from '@/lib/providers';
import { Card, DIALOG_LAYER } from './ProvidersSection';
import { DialogIdentity } from './DialogIdentity';
import { ProviderMark } from './ProviderMark';
import { SettingsButton, SettingsField, settingsError } from './ui';
import { SettingsSelect } from './SettingsSelect';

const chipClass = 'inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[14px] transition hover:border-[var(--border-strong)] hover:text-[var(--text)]';
const SLOTS: { slot: AudioCppSlot; task: string; label: string }[] = [
  { slot: 'tts', task: 'tts', label: 'settings.audiocpp.tts' },
  { slot: 'vc', task: 'vc', label: 'settings.audiocpp.vc' },
  { slot: 'music', task: 'gen', label: 'settings.audiocpp.music' },
  { slot: 'sfx', task: 'gen', label: 'settings.audiocpp.sfx' },
  { slot: 'asr', task: 'asr', label: 'settings.audiocpp.asr' },
];

export function AudioCppChip({ provider, onOpen }: { provider: OwnProvider | undefined; onOpen: () => void }) {
  const t = useT();
  const on = Boolean(provider?.source);
  return (
    <button type="button" onClick={onOpen} data-service-chip="audio-cpp"
      className={`${chipClass} ${on ? 'border-[var(--border-strong)] text-[var(--text)]' : 'border-[var(--border)] text-[var(--text-muted)]'}`}>
      <ProviderMark id="audio-cpp" size={15} />
      audio.cpp
      {on ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]" aria-label={t('settings.providers.connected')} /> : null}
    </button>
  );
}

const cloneTask = (task: string | undefined) => task === 'clon' || task === 'clone';
const modelsFor = (models: AudioCppModel[], task: string) => models.filter((m) => m.configured !== false && (m.task === task || (task === 'tts' && cloneTask(m.task))));
const LAYER = DIALOG_LAYER + 10;

export function AudioCppDialog({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) {
  const t = useT();
  const hook = useAudioCpp(onChanged);
  const state = hook.state;
  const [address, setAddress] = React.useState<string | null>(null);
  const [voice, setVoiceDraft] = React.useState<string | null>(null);
  const shownAddress = address ?? state?.url ?? '';
  const shownVoice = voice ?? state?.voice ?? '';
  const saveAddress = async () => { if (await hook.setAddress(shownAddress.trim())) setAddress(null); };
  const saveVoice = async () => { if (await hook.setVoice(shownVoice.trim())) setVoiceDraft(null); };
  const voices = state?.voices ?? [];
  const voiceList = state?.voice && !voices.includes(state.voice) ? [state.voice, ...voices] : voices;
  const pick = (slot: AudioCppSlot, value: string) => {
    if (!state) return;
    const next = { ...state.selected };
    if (value) next[slot] = value; else delete next[slot];
    setVoiceDraft(null);
    void hook.setModels(next);
  };

  const status = !state ? null : state.reachable ? (
    <span className="min-w-0 truncate text-[var(--text-muted)]">
      <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--ok)] align-middle" aria-hidden />
      {t('settings.audiocpp.running').replace('{url}', state.url.replace(/^https?:\/\//, ''))}
    </span>
  ) : (
    <span className="min-w-0 truncate text-[var(--text-faint)]">
      <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full border-[1.5px] border-[var(--text-faint)] align-middle" aria-hidden />
      {state.saved ? t('settings.audiocpp.notAnswering').replace('{url}', state.url.replace(/^https?:\/\//, '')) : t('settings.audiocpp.notConnected')}
    </span>
  );

  return (
    <Card label="audio.cpp" onClose={onClose}>
      <DialogIdentity name="audio.cpp" mark={<ProviderMark id="audio-cpp" size={24} />}
        website={{ href: 'https://github.com/0xShug0/audio.cpp', label: 'github.com/0xShug0/audio.cpp' }}
        actions={<SettingsButton variant="quiet" disabled={hook.busy} onClick={() => void hook.check()} aria-label={t('settings.audiocpp.check')}><RefreshCw size={14} />{t('settings.audiocpp.check')}</SettingsButton>}
        status={status} />
      <p className="mt-5 text-[14.5px] leading-relaxed text-[var(--text-muted)]">{t('settings.audiocpp.intro')}</p>

      <h3 className="mb-2 mt-7 text-[13px] font-medium text-[var(--text-faint)]">{t('settings.audiocpp.address')}</h3>
      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void saveAddress(); }}>
        <SettingsField value={shownAddress} onChange={(e) => setAddress(e.target.value)} spellCheck={false} autoComplete="off"
          placeholder="http://127.0.0.1:8080" aria-label={t('settings.audiocpp.address')} className="flex-1 font-mono placeholder:font-sans" />
        {address !== null && address.trim() !== (state?.url ?? '') ? (
          <SettingsButton type="submit" variant="primary" disabled={hook.busy}>{t('settings.providers.save')}</SettingsButton>
        ) : null}
      </form>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--text-faint)]">{t('settings.audiocpp.addressNote')}</p>

      <h3 className="mb-2 mt-7 text-[13px] font-medium text-[var(--text-faint)]">{t('settings.audiocpp.models')}</h3>
      {state?.reachable ? (
        <div className="flex flex-col divide-y divide-[var(--border)] border-y border-[var(--border)]" data-audiocpp-models="">
          {SLOTS.map(({ slot, task, label }) => {
            const choices = modelsFor(state.models, task);
            const value = state.selected[slot] ?? '';
            return (
              <div key={slot} className="flex items-center justify-between gap-3 py-2.5" data-audiocpp-slot={slot}>
                <span className="text-[14px] text-[var(--text)]">{t(label)}</span>
                <div className="w-[60%] max-w-[360px]">
                  <SettingsSelect<AudioCppSlot | ''> label={t(label)} value={value as AudioCppSlot | ''} width={320}
                    options={[
                      { value: '', label: t('settings.audiocpp.none') },
                      ...choices.map((m) => ({ value: m.id as AudioCppSlot | '', label: `${m.family ? `${m.id} · ${m.family}` : m.id}${cloneTask(m.task) ? ` · ${t('settings.audiocpp.clone')}` : ''}` })),
                    ]}
                    layer={LAYER}
                    onChange={(v) => pick(slot, v)} />
                </div>
              </div>
            );
          })}
          {state.selected.tts ? (
            <div className="flex items-center justify-between gap-3 py-2.5" data-audiocpp-voice="">
              <span className="shrink-0 text-[14px] text-[var(--text)]">{t('settings.audiocpp.voice')}</span>
              <div className="w-[60%] max-w-[360px]">
                {voices.length > 0 ? (
                  <SettingsSelect label={t('settings.audiocpp.voice')} value={shownVoice} width={320} layer={LAYER}
                    options={[
                      { value: '', label: t('settings.audiocpp.voiceDefault') },
                      ...voiceList.map((v) => ({ value: v, label: v })),
                    ]}
                    onChange={(v) => { setVoiceDraft(null); void hook.setVoice(v); }} />
                ) : (
                  <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void saveVoice(); }}>
                    <SettingsField value={shownVoice} onChange={(e) => setVoiceDraft(e.target.value)} spellCheck={false} autoComplete="off"
                      placeholder={t('settings.audiocpp.voiceManual')} aria-label={t('settings.audiocpp.voice')} className="flex-1" />
                    {voice !== null && shownVoice.trim() !== (state.voice ?? '') ? (
                      <SettingsButton type="submit" variant="primary" disabled={hook.busy}>{t('settings.providers.save')}</SettingsButton>
                    ) : null}
                  </form>
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="border-y border-[var(--border)] py-4 text-[13.5px] text-[var(--text-faint)]">
          {state?.error ?? (state?.saved ? t('settings.audiocpp.notAnswering').replace('{url}', state.url) : t('settings.audiocpp.readAfterAddress'))}
        </p>
      )}
      {hook.problem ? <p className={`${settingsError} mt-3 break-words`} role="alert">{hook.problem}</p> : null}
      <p className="mt-6 border-t border-[var(--border)] pt-4 text-[13px] leading-relaxed text-[var(--text-faint)]">{t('settings.audiocpp.note')}</p>
    </Card>
  );
}
