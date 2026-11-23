import { useEffect, useState } from 'react';
import { platform } from '#platform';
import type { AiConfigUpdate } from '../ai/types';
import { getErrorMessage } from '../shared/utils';
import { useSettingsAutosave } from './use-settings-autosave';
import { SettingsToggle } from './settings-toggle';
import styles from './llm-settings.module.css';
import { SettingsCard } from '../components/settings-card';

export function LlmSettings({ enabled, onEnabledChange }: {
  enabled: boolean;
  onEnabledChange(enabled: boolean): void;
}) {
  const { ai } = platform;
  const [draft, setDraft] = useState(() => ({ config: ai.getConfig(), apiKey: '' }));
  const { config, apiKey } = draft;
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [testing, setTesting] = useState<AbortController>();
  const autosave = useSettingsAutosave();
  useEffect(() => () => testing?.abort(), [testing]);

  const cancelTest = () => {
    testing?.abort();
    setTesting(undefined);
  };

  const edit = (next: typeof draft, debounce = true) => {
    cancelTest();
    setDraft(next);
    setError('');
    setStatus(debounce ? 'Saving…' : '');
    autosave.schedule(report => {
      try {
        const saved = ai.configure({
          model: next.config.model,
          baseUrl: next.config.baseUrl,
          rememberApiKey: next.config.rememberApiKey,
          ...(next.apiKey.trim() ? { apiKey: next.apiKey } : {}),
        });
        if (report) {
          setDraft({ config: saved, apiKey: '' });
          setError('');
          setStatus(saved.rememberApiKey ? 'Saved in this browser.' : 'Settings saved. API key stays in memory until this page reloads or closes.');
        }
        return true;
      } catch (failure) {
        if (report) {
          setStatus('');
          setError(getErrorMessage(failure, 'Could not save LLM settings.'));
        }
        return false;
      }
    }, debounce);
  };

  const configure = (update: AiConfigUpdate) => {
    cancelTest();
    autosave.discard();
    setError('');
    setStatus('');
    try {
      setDraft({ config: ai.configure(update), apiKey: '' });
    } catch (failure) {
      setDraft({ config: ai.getConfig(), apiKey: '' });
      setError(getErrorMessage(failure, 'Could not save LLM settings.'));
    }
  };

  const testConnection = async () => {
    if (!autosave.flush()) return;
    const test = new AbortController();
    setTesting(test);
    setError('');
    setStatus('Testing…');
    try {
      await ai.request({ text: 'hello' }, test.signal);
      if (test.signal.aborted) return;
      const { totalTokens } = ai.getConfig();
      setDraft(current => ({ ...current, config: { ...current.config, totalTokens } }));
      setStatus('LLM connection successful.');
    } catch (failure) {
      if (test.signal.aborted) return;
      setStatus('');
      setError(getErrorMessage(failure, 'LLM connection failed.'));
    } finally {
      if (!test.signal.aborted) setTesting(undefined);
    }
  };

  return <SettingsCard asChild><form className={styles.editorPanel} data-enabled={enabled} onBlur={autosave.flush} onSubmit={event => { event.preventDefault(); autosave.flush(); }}>
    <div className={styles.heading}><div><h2>LLM</h2><p>Connect directly to an OpenAI-compatible model. The provider must allow browser requests (CORS).</p></div><SettingsToggle label="Enable LLM" checked={enabled}
      onCheckedChange={onEnabledChange} /></div>
    <fieldset disabled={!enabled} className={styles.fieldset}>
      <label className={styles.field}>Model name
        <input value={config.model} placeholder="Provider model name" spellCheck={false} onChange={(event) => edit({ ...draft, config: { ...config, model: event.target.value } })} />
      </label>
      <label className={styles.field}>Base URL
        <input type="url" value={config.baseUrl} placeholder="https://…/v1" spellCheck={false} onChange={(event) => edit({ ...draft, config: { ...config, baseUrl: event.target.value } })} />
      </label>
      <p className={styles.hint}>HTTPS, or HTTP for localhost / 127.0.0.1 / [::1]. Changing the Base URL clears the current key; enter it again for the new endpoint. Redirects are blocked.</p>
      <label className={styles.field}>API key
        <input type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" value={apiKey}
          placeholder={config.apiKeyConfigured ? '*****' : 'API key'}
          onChange={event => edit({ ...draft, apiKey: event.target.value }, false)} />
      </label>
      <div className={styles.storageChoice}>
        <div className={styles.storageRow}>
          <span className={styles.fieldTitle}>Remember API key in this browser</span>
          <SettingsToggle label="Remember API key in this browser" checked={config.rememberApiKey} describedBy="llm-key-storage-risk"
            onCheckedChange={checked => {
              edit({ ...draft, config: { ...config, rememberApiKey: checked } }, false);
              autosave.flush();
            }} />
        </div>
        <p id="llm-key-storage-risk" className={styles.hint}>
          {config.rememberApiKey
            ? 'Warning: your API key will be stored unencrypted in this browser. Injected scripts (XSS) or someone with access to your browser profile may steal it. Use a separate, revocable key with a hard spending limit; never use a production or high-limit key.'
            : 'Default: the key stays only in memory and is cleared when this page reloads or closes. This does not protect against injected scripts (XSS). Use a separate key with a hard spending limit.'}
        </p>
      </div>
      <div className={styles.actions}>
        <button type="button" disabled={!!testing} onClick={() => void testConnection()}>Test</button>
        <button type="button" onClick={() => configure({ reset: true })}>Reset</button>
        <button type="button" disabled={!config.apiKeyConfigured} onClick={() => configure({ apiKey: '', rememberApiKey: false })}>Clear key</button>
        <span className={styles.tokenCount}><strong>{config.totalTokens.toLocaleString()}</strong><span>tokens</span></span>
      </div>
    </fieldset>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {status && <div className={styles.footer}>
      <span className={styles.hint} role="status">{status}</span>
    </div>}
  </form></SettingsCard>;
}
