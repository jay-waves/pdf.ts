import type { AnnotationCapability } from '@embedpdf/plugin-annotation';
import type { SelectionCapability } from '@embedpdf/plugin-selection';
import { Copy, ExternalLink, Highlighter, Languages, MessageSquareMore, Send } from 'lucide-react';
import { platform } from '#platform';
import { createTextMarkupAnnotations } from '../annotations/annotations';
import type { Annotation } from '@embedpdf/plugin-annotation';
import { ContextMenuButton, ContextMenuToolbar, contextMenuAnchor } from '../components/context-menu-toolbar';
import { getSelectedExternalUrl } from '../shared/url';
import type { ViewerTranslationRequest } from '../viewer/viewer-controller';
import { isTranslationEnabled, isLlmEnabled, runTranslateAction } from './translation-settings';

export function SelectionMenu({ pointer, text, selection, annotation, onClose, onAddNote, onTranslate }: {
  pointer: { x: number; y: number };
  text?: string;
  selection: SelectionCapability;
  annotation: AnnotationCapability | null;
  onClose(): void;
  onAddNote(target: Pick<Annotation, 'page' | 'rect'>): Promise<void>;
  onTranslate(request: ViewerTranslationRequest): void;
}) {
  const selectedText = text?.trim() ?? '';
  const llmEnabled = isLlmEnabled(platform.getPreference);

  const highlight = async () => {
    if (!annotation) return;
    await createTextMarkupAnnotations(annotation, 'highlight');
    onClose();
  };

  const addComment = async () => {
    // Authoring clears the selection, so capture its geometry first.
    const anchor = selection.getAnchor();
    if (!anchor || !annotation) return;
    try {
      await createTextMarkupAnnotations(annotation, 'highlight');
      await onAddNote({ page: anchor.page, rect: anchor.bounds });
    } catch (error) {
      console.error('[pdf-ts] failed to add selection comment', error);
    }
  };

  const showAssistant = (mode: ViewerTranslationRequest['mode']) => {
    onTranslate({ text: selectedText, anchor: contextMenuAnchor(pointer), mode });
  };

  return <ContextMenuToolbar pointer={pointer} label="Text selection actions" align="center" onClose={onClose}>
    <ContextMenuButton label="Copy" icon={Copy} disabled={!text} onClick={() => {
      if (!text) return;
      void navigator.clipboard.writeText(text).catch(error => console.error('[pdf-ts] failed to copy selection', error));
      onClose();
    }} />
    <ContextMenuButton label="Highlight" icon={Highlighter} onClick={highlight} />
    <ContextMenuButton label="Comment" icon={MessageSquareMore} onClick={addComment} />
    {isTranslationEnabled(platform.getPreference) && (
      <ContextMenuButton
        label={llmEnabled ? 'Translate' : 'Translate (Google Translate)'}
        icon={Languages}
        disabled={!selectedText}
        onClick={() => {
          // Preserve user activation for the external translation tab.
          runTranslateAction({
            text: selectedText,
            llmEnabled,
            openLlm: () => showAssistant('translate'),
            openExternal: platform.openExternal,
          });
          onClose();
        }}
      />
    )}
    {llmEnabled && (
      <ContextMenuButton label="LLM" icon={Send} disabled={text === undefined} onClick={() => {
        showAssistant('llm');
        onClose();
      }} />
    )}
    <ContextMenuButton label="Search" icon={ExternalLink} disabled={!selectedText} onClick={() => {
      const query = selectedText.replace(/\s+/g, ' ');
      platform.openExternal(getSelectedExternalUrl(query) ?? `https://www.google.com/search?q=${encodeURIComponent(query)}`);
      onClose();
    }} />
  </ContextMenuToolbar>;
}
