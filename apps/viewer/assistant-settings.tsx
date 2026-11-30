import { useEffect, useRef, useState } from 'react';
import { Switch } from 'radix-ui';
import { platform } from '#platform';
import { getBrowserDefaultLanguage } from '../ai/ai-prompt';
import type { AiConfigUpdate } from '../ai/types';
import { SettingsCard } from '../components/settings-card';
import { isLlmEnabled, isTranslationEnabled, LLM_ENABLED_PREFERENCE, TRANSLATION_ENABLED_PREFERENCE } from '../selection/translation-settings';
import { getErrorMessage } from '../shared/utils';
import styles from './assistant-settings.module.css';

export function AssistantSettings() {
  const [enabled, setEnabled] = useState(() => isLlmEnabled(platform.getPreference));
  return <>
    <LlmSettings enabled={enabled} onEnabledChange={next => {
      platform.setPreference(LLM_ENABLED_PREFERENCE, String(next));
      setEnabled(next);
    }} />
    <TranslatorSettings llmEnabled={enabled} />
  </>;
}

function LlmSettings({ enabled, onEnabledChange }: {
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

function TranslatorSettings({ llmEnabled }: { llmEnabled: boolean }) {
  const [enabled, setEnabled] = useState(() => isTranslationEnabled(platform.getPreference));
  const [prompt, setPrompt] = useState(() => platform.ai.getConfig().prompt);
  const [error, setError] = useState('');
  const autosave = useSettingsAutosave();
  const edit = (value: string) => {
    setPrompt(value);
    setError('');
    autosave.schedule(report => {
      try {
        const saved = platform.ai.configure({ prompt: value });
        if (report) setPrompt(saved.prompt);
        return true;
      } catch (failure) {
        if (report) setError(getErrorMessage(failure, 'Could not save translation prompt.'));
        return false;
      }
    });
  };
  return <SettingsCard data-enabled={enabled} aria-labelledby="translator-title" onBlur={autosave.flush}>
    <div className={styles.heading}><div><h2 id="translator-title">Translate</h2>
      <p>{llmEnabled ? 'Uses the model and API key configured in LLM. The prompt controls the translation language.' : 'LLM is off. Translate opens Google Translate in a new tab.'}</p>
    </div><SettingsToggle label="Enable Translate" checked={enabled} onCheckedChange={(value) => {
      platform.setPreference(TRANSLATION_ENABLED_PREFERENCE, String(value)); setEnabled(value);
    }} /></div>
    <fieldset disabled={!enabled || !llmEnabled} className={styles.fieldset}>
      <label className={styles.field}>Translation Prompt
        <textarea rows={7} value={prompt} onChange={event => edit(event.target.value)} />
      </label>
      <p className={styles.hint}>{'{{browserDefault}}'} uses your browser language ({getBrowserDefaultLanguage()}). Replace it with a language of your choice. {'{{selectedText}}'} inserts the selected text. Clear the prompt to restore the default.</p>
    </fieldset>
    {error && <p className={styles.error} role="alert">{error}</p>}
  </SettingsCard>;
}

export function SettingsToggle({ label, checked, onCheckedChange, describedBy }: {
  label: string;
  describedBy?: string;
  checked: boolean;
  onCheckedChange(checked: boolean): void;
}) {
  return <Switch.Root type="button" className={styles.toggle} aria-label={label} aria-describedby={describedBy}
    checked={checked} onCheckedChange={onCheckedChange}>
    <Switch.Thumb className={styles.toggleThumb} />
  </Switch.Root>;
}

function useSettingsAutosave() {
  const timer = useRef<number>(undefined);
  const pending = useRef<(report: boolean) => boolean>(undefined);

  const flush = () => {
    window.clearTimeout(timer.current);
    if (pending.current && !pending.current(true)) return false;
    pending.current = undefined;
    return true;
  };

  useEffect(() => () => {
    window.clearTimeout(timer.current);
    pending.current?.(false);
  }, []);

  return {
    schedule(save: (report: boolean) => boolean, debounce = true) {
      window.clearTimeout(timer.current);
      pending.current = save;
      if (debounce) timer.current = window.setTimeout(flush, 500);
    },
    flush,
    discard() {
      window.clearTimeout(timer.current);
      pending.current = undefined;
    },
  };
}
