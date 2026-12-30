/**
 * The step between an installed engine and a running agent (shared/cliSetup.ts).
 *
 * Nothing starts by itself after an install someone asked for: the installer's
 * output, then the engine's own sign in, stay in the terminal, and the person
 * starts the agent from here. The panel takes its own room under the grid, never
 * over it, because the sign in is read and typed there.
 */
import type { CSSProperties } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { setupCanGoManual, setupCanStart, setupCanStartAnyway, type CliSetupState } from '@shared/cliSetup';
import { openManualSetup, retrySetupLogin, startAgentAfterSetup } from './terminalPool';
import { PixelButton } from './PixelButton';

const panel: CSSProperties = {
  flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, margin: 8, padding: 12,
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', background: 'var(--cth-cream-50)',
  fontFamily: 'var(--cth-font-ui)', fontSize: 12.5, lineHeight: 1.45, color: 'var(--cth-ink-700)'
};

export function CliSetupPanel({ ptyId, state }: { ptyId: string; state: CliSetupState }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  if (state.phase === 'installing') return null;

  const press = async (fn: (id: string) => Promise<{ ok: boolean; error?: string }>) => {
    if (busy) return;
    setBusy(true); setRefused(null);
    try {
      const r = await fn(ptyId);
      if (!r.ok) setRefused(r.error ?? 'refused');
    } finally { setBusy(false); }
  };

  const { label } = state;
  const ready = setupCanStart(state);
  // After an exit the login waits for the person; after an install it runs by itself.
  const canSignIn = state.phase === 'signin' && !!state.loginCommand && !ready && state.login !== 'running';
  const what = state.phase === 'manual' ? t('terminal.cliSetup.manualWhat', { label })
    : ready ? (state.loginCommand ? t('terminal.cliSetup.signedInWhat', { label }) : t('terminal.cliSetup.firstRunWhat', { label }))
    : state.login === 'failed' ? t('terminal.cliSetup.failedWhat', { label })
    : state.login === 'running' ? t('terminal.cliSetup.runningWhat', { label })
    : t('terminal.cliSetup.signedOutWhat', { label });

  return (
    <div style={panel} role="status" data-cli-setup={state.phase} data-cli-setup-login={state.login}>
      <span>{what}</span>
      {state.authLine && <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11.5, wordBreak: 'break-word' }}>{state.authLine}</span>}
      {refused && <span>{t('terminal.cliMissing.refused', { error: refused })}</span>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <PixelButton variant="primary" size="sm" disabled={busy || !ready} onClick={() => { void press((id) => startAgentAfterSetup(id)); }} dataAttrs={{ 'data-cli-setup-start': 'true' }}>{t('terminal.cliSetup.start')}</PixelButton>
        {canSignIn && <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => { void press(retrySetupLogin); }} dataAttrs={{ 'data-cli-setup-signin': 'true' }}>{t('terminal.cliSetup.signIn')}</PixelButton>}
        {setupCanStartAnyway(state) && <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => { void press((id) => startAgentAfterSetup(id, 'anyway')); }} dataAttrs={{ 'data-cli-setup-anyway': 'true' }}>{t('terminal.cliSetup.startAnyway')}</PixelButton>}
        {setupCanGoManual(state) && <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => { void press(openManualSetup); }} dataAttrs={{ 'data-cli-manual-setup': 'signin' }}>{t('terminal.cliSetup.manual')}</PixelButton>}
      </div>
    </div>
  );
}
