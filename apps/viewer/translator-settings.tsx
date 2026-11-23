import { useState } from 'react';
import { platform } from '#platform';
import { getBrowserDefaultLanguage } from '../ai/ai-prompt';
import { isTranslationEnabled, TRANSLATION_ENABLED_PREFERENCE } from '../selection/translation-settings';
import { SettingsToggle } from './settings-toggle';
import { getErrorMessage } from '../shared/utils';
import { useSettingsAutosave } from './use-settings-autosave';
import styles from './llm-settings.module.css';
import { SettingsCard } from '../components/settings-card';

export function TranslatorSettings({ llmEnabled }: { llmEnabled: boolean }) {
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
