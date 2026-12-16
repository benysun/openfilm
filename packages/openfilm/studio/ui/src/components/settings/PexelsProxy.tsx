/**
 * Pexels search proxy in Settings → Services: pictures and clips found through the person's own deployment of
 * pexels-scraper (studio/server/providers/pexels-proxy.mjs). Its address, auth header name and value are kept here.
 */
import React from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useT } from '@/i18n';
import { usePexelsProxy } from '@/lib/pexels-proxy';
import type { OwnProvider } from '@/lib/providers';
import { Card } from './ProvidersSection';
import { DialogIdentity } from './DialogIdentity';
import { ProviderMark } from './ProviderMark';
import { SettingsButton, SettingsField, settingsError } from './ui';

const chipClass = 'inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[14px] transition hover:border-[var(--border-strong)] hover:text-[var(--text)]';

export function PexelsProxyChip({ provider, onOpen }: { provider: OwnProvider | undefined; onOpen: () => void }) {
  const t = useT();
  const on = Boolean(provider?.source);
  return (
    <button type="button" onClick={onOpen} data-service-chip="pexels-proxy"
      className={`${chipClass} ${on ? 'border-[var(--border-strong)] text-[var(--text)]' : 'border-[var(--border)] text-[var(--text-muted)]'}`}>
      <ProviderMark id="pexels-proxy" size={15} />
      Pexels proxy
      {on ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]" aria-label={t('settings.providers.connected')} /> : null}
    </button>
  );
}

export function PexelsProxyDialog({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) {
  const t = useT();
  const hook = usePexelsProxy(onChanged);
  const state = hook.state;
  const [url, setUrl] = React.useState<string | null>(null);
  const [headerName, setHeaderName] = React.useState<string | null>(null);
  const [headerValue, setHeaderValue] = React.useState('');
  const shownUrl = url ?? state?.url ?? '';
  const shownHeader = headerName ?? state?.headerName ?? 'X-Auth-Token';
  const save = async () => {
    if (await hook.save({ url: shownUrl.trim(), headerName: shownHeader.trim(), headerValue: headerValue.trim() })) {
      setUrl(null); setHeaderName(null); setHeaderValue('');
    }
  };
  const remove = async () => {
    if (await hook.remove()) { setUrl(null); setHeaderName(null); setHeaderValue(''); }
  };

  const status = !state ? null : state.reachable ? (
    <span className="min-w-0 truncate text-[var(--text-muted)]">
      <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--ok)] align-middle" aria-hidden />
      {t('settings.pexelsProxy.running').replace('{url}', state.url.replace(/^https?:\/\//, ''))}
    </span>
  ) : (
    <span className="min-w-0 truncate text-[var(--text-faint)]">
      <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full border-[1.5px] border-[var(--text-faint)] align-middle" aria-hidden />
      {state.saved ? t('settings.pexelsProxy.notAnswering') : t('settings.pexelsProxy.notConnected')}
    </span>
  );

  return (
    <Card label={t('settings.pexelsProxy.title')} onClose={onClose}>
      <DialogIdentity name={t('settings.pexelsProxy.title')} mark={<ProviderMark id="pexels-proxy" size={24} />}
        website={{ href: 'https://github.com/omkarcloud/pexels-scraper', label: 'github.com/omkarcloud/pexels-scraper' }}
        actions={<SettingsButton variant="quiet" disabled={hook.busy} onClick={() => void hook.check()} aria-label={t('settings.audiocpp.check')}><RefreshCw size={14} />{t('settings.audiocpp.check')}</SettingsButton>}
        status={status} />
      <p className="mt-5 text-[14.5px] leading-relaxed text-[var(--text-muted)]">{t('settings.pexelsProxy.intro')}</p>

      <form className="mt-7 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-[var(--text-faint)]">{t('settings.pexelsProxy.address')}</span>
          <SettingsField value={shownUrl} onChange={(e) => setUrl(e.target.value)} spellCheck={false} autoComplete="off"
            placeholder="https://ps.example.com:1443" className="font-mono placeholder:font-sans" />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-[var(--text-faint)]">{t('settings.pexelsProxy.headerName')}</span>
          <SettingsField value={shownHeader} onChange={(e) => setHeaderName(e.target.value)} spellCheck={false} autoComplete="off"
            placeholder="X-Auth-Token" className="font-mono placeholder:font-sans" />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-[var(--text-faint)]">{t('settings.pexelsProxy.headerValue')}</span>
          <SettingsField type="password" value={headerValue} onChange={(e) => setHeaderValue(e.target.value)} spellCheck={false} autoComplete="off"
            placeholder={state?.hasHeaderValue ? t('settings.pexelsProxy.keepValue').replace('{last4}', state.last4) : t('settings.pexelsProxy.pasteValue')}
            className="font-mono placeholder:font-sans" />
        </label>
        <div className="flex items-center gap-2">
          <SettingsButton type="submit" variant="primary" disabled={hook.busy || !shownUrl.trim() || !shownHeader.trim()}>{t('settings.providers.save')}</SettingsButton>
          {state?.saved ? (
            <SettingsButton type="button" disabled={hook.busy} onClick={() => void remove()}><Trash2 size={14} />{t('settings.providers.disconnect')}</SettingsButton>
          ) : null}
        </div>
      </form>
      <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-faint)]">{t('settings.pexelsProxy.note')}</p>
      {state?.error ? <p className={`${settingsError} mt-3 break-words`} role="alert">{state.error}</p> : null}
      {hook.problem ? <p className={`${settingsError} mt-3 break-words`} role="alert">{hook.problem}</p> : null}
    </Card>
  );
}
