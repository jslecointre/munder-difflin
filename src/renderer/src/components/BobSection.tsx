/**
 * Settings, Agents & Models: IBM Bob. Which Bob the agents start, whether the app's
 * plugin is in it, and the way to connect or disconnect it. Paths and versions are
 * shown as found and never translated.
 */
import type { CSSProperties } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BobStatus } from '@shared/bobStatus';
import { PixelButton } from './PixelButton';

const heading: CSSProperties = { fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px', color: 'var(--cth-ink-500)', textTransform: 'uppercase' };
const desc: CSSProperties = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' };
const box: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px',
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', background: 'var(--cth-cream-100)', color: 'var(--cth-ink-900)', fontSize: 13, lineHeight: '18px'
};
const mono: CSSProperties = { fontFamily: 'var(--cth-font-mono)', fontSize: 12, overflowWrap: 'anywhere' };

function stateKey(s: BobStatus): string {
  switch (s.plugin) {
    case 'connected': return 'connected';
    case 'plugin-off': return 'pluginOff';
    case 'hooks-off': return 'hooksOff';
    case 'tools-off': return 'toolsOff';
    default: return s.disconnected ? 'disconnected' : 'notYet';
  }
}

export function BobSection() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<BobStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setStatus(await window.cth.bobStatus()); } catch { /* keep the last answer */ }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (action: () => Promise<{ ok: boolean; error?: string }>, failedKey: string) => {
    setBusy(true); setFailed(null); setConfirming(false);
    const r = await action().catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (!r.ok) setFailed(t(failedKey, { error: r.error ?? '' }));
    await refresh();
    setBusy(false);
  };
  const connect = () => run(() => window.cth.bobConnect(), 'settings.bob.connectFailed');
  const disconnect = () => run(() => window.cth.bobDisconnect(), 'settings.bob.disconnectFailed');
  const recheck = async () => { setBusy(true); setFailed(null); await refresh(); setBusy(false); };

  const inBob = !!status && status.plugin !== 'missing';
  return (
    <div data-bob-section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={heading}>IBM Bob</div>
      <span style={desc}>{t('settings.bob.desc')}</span>
      <div style={box} data-bob-state={status ? (status.path ? status.plugin : 'not-installed') : 'checking'}>
        {!status && <span>{t('setupPanel.checking')}</span>}
        {status && !status.path && <span>{t('settings.bob.notInstalled')}</span>}
        {status?.path && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span dir="ltr" style={mono}>{status.path} · {status.version ?? t('settings.bob.versionUnknown')}</span>
            <span style={desc}>{t('settings.bob.whichOne')}</span>
          </div>
        )}
        {status && (status.path || inBob) && <span>{t(`settings.bob.${stateKey(status)}`)}</span>}
        {failed && <span role="alert" style={{ color: 'var(--cth-status-blocked)', overflowWrap: 'anywhere' }}>{failed}</span>}
        {confirming && status && <span role="status">{t('settings.bob.running', { count: status.running })}</span>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {status?.path && !inBob && (
            <PixelButton variant="primary" size="sm" disabled={busy} onClick={() => void connect()}>{t('settings.bob.connect')}</PixelButton>
          )}
          {inBob && !confirming && (
            <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => { if (status.running > 0) setConfirming(true); else void disconnect(); }}>{t('settings.bob.disconnect')}</PixelButton>
          )}
          {confirming && (
            <>
              <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => void disconnect()}>{t('settings.bob.confirm')}</PixelButton>
              <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(false)}>{t('common.cancel')}</PixelButton>
            </>
          )}
          {!confirming && <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => void recheck()}>{t('setupPanel.recheck')}</PixelButton>}
        </div>
      </div>
      <span style={desc}>{t('settings.bob.trust')}</span>
    </div>
  );
}
