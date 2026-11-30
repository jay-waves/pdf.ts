import { useCallback, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import type { Kernel } from '@embedpdf/core';
import { HistoryToken } from '@embedpdf/plugin-history';
import { InteractionToken } from '@embedpdf/plugin-interaction';
import { EMPTY_STAGE_SNAPSHOT, type ScrollStrategy, type ViewerStage, type ZoomLevel } from './viewer-stage';
import { getAnnotationCapability } from '../annotations/annotations';
import { toggleViewerColorMode } from '../theme/theme';

const subscribeEmptyView = () => () => {};
const getEmptyView = () => EMPTY_STAGE_SNAPSHOT;
const getNoPan = () => false;

type ViewerDialog = 'print' | 'protect' | 'signatures' | 'theme' | 'developer';
type ViewerPanel = 'outline' | 'thumbnails' | 'colors' | 'comments';
export type ToolbarSection = 'document' | 'page' | 'search' | 'draw';
export type ViewerTranslationRequest = {
  mode: 'translate' | 'llm';
  text: string;
  anchor: { x: number; y: number };
};

type ViewerOverlay =
  | { type: 'side-panel'; panel: ViewerPanel }
  | { type: 'dialog'; dialog: ViewerDialog }
  | { type: 'translation'; request: ViewerTranslationRequest }
  | { type: 'comment-editor'; annotationId: string; pointerX?: number }
  | null;

type ViewerUiState = {
  toolbarSection: ToolbarSection | null;
  overlay: ViewerOverlay;
};

const INITIAL_VIEWER_UI: ViewerUiState = {
  toolbarSection: null,
  overlay: null,
};

export type ViewerCommand =
  | { type: 'ui/reset' }
  | { type: 'ui/set-pan'; enabled: boolean }
  | { type: 'ui/set-toolbar-section'; section: ToolbarSection | null }
  | { type: 'ui/toggle-panel'; panel: Extract<ViewerPanel, 'thumbnails' | 'colors'> }
  | { type: 'ui/open-overlay'; overlay: NonNullable<ViewerOverlay> }
  | { type: 'ui/close-overlay' }
  | { type: 'view/set-presentation'; enabled: boolean }
  | { type: 'navigation/go-to-page'; pageNumber: number }
  | { type: 'navigation/move-pages'; delta: number }
  | { type: 'view/zoom-step'; direction: -1 | 1 }
  | { type: 'view/set-zoom'; level: ZoomLevel }
  | { type: 'view/select-reading-region' }
  | { type: 'view/cancel-reading-region' }
  | { type: 'view/toggle-spread' }
  | { type: 'view/set-scroll'; strategy: ScrollStrategy }
  | { type: 'view/rotate' }
  | { type: 'annotation/toggle-tool'; toolId: string }
  | { type: 'annotation/clear-tool' }
  | { type: 'annotation/history'; direction: 'undo' | 'redo' }
  | { type: 'theme/toggle' }
  | { type: 'document/save' }
  | { type: 'document/export' };

export type ViewerCommandDispatch = (command: ViewerCommand) => void;

type ViewerControllerDependencies = {
  registry?: Kernel;
  documentId?: string | null;
  stage?: ViewerStage | null;
  saveDocument(): void;
  exportDocument(): void;
};

function executeViewerCommand(
  command: ViewerCommand,
  { registry, documentId, stage, saveDocument, exportDocument }: ViewerControllerDependencies,
  setUi: Dispatch<SetStateAction<ViewerUiState>>,
) {
  // Presentation accepts navigation and exit; reading-only commands must not
  // change the inactive viewport through global keyboard shortcuts.
  if (stage?.getSnapshot().mode === 'presentation'
    && command.type !== 'view/set-presentation'
    && command.type !== 'ui/reset'
    && !command.type.startsWith('navigation/')
    && !command.type.startsWith('document/')
    && command.type !== 'theme/toggle') return;

  const getInteraction = () => documentId ? registry?.tryCapability(InteractionToken, documentId) : undefined;

  switch (command.type) {
    case 'ui/reset':
      setUi(INITIAL_VIEWER_UI);
      return;
    case 'ui/set-pan': {
      const interaction = getInteraction();
      if (command.enabled) interaction?.activateTool('pan');
      else interaction?.activateDefaultTool();
      if (command.enabled) {
        setUi(state => state.toolbarSection === 'search' ? { ...state, toolbarSection: null } : state);
      }
      return;
    }
    case 'ui/set-toolbar-section': {
      const searching = command.section === 'search';
      if (searching) {
        getInteraction()?.activateDefaultTool();
      }
      setUi(state => ({
        ...state,
        toolbarSection: command.section,
        overlay: searching ? null : state.overlay,
      }));
      return;
    }
    case 'ui/toggle-panel':
      setUi(state => ({
        ...state,
        toolbarSection: state.toolbarSection === 'search' ? null : state.toolbarSection,
        overlay: state.overlay?.type === 'side-panel' && state.overlay.panel === command.panel
          ? null
          : { type: 'side-panel', panel: command.panel },
      }));
      return;
    case 'ui/open-overlay':
      setUi(state => ({
        ...state,
        toolbarSection: state.toolbarSection === 'search' ? null : state.toolbarSection,
        overlay: command.overlay,
      }));
      return;
    case 'ui/close-overlay':
      setUi(state => state.overlay ? { ...state, overlay: null } : state);
      return;
    case 'navigation/go-to-page':
      stage?.goToPage(command.pageNumber);
      return;
    case 'navigation/move-pages':
      stage?.movePages(command.delta);
      return;
    case 'view/zoom-step':
      stage?.stepZoom(command.direction);
      return;
    case 'view/set-zoom':
      stage?.setZoom(command.level);
      return;
    case 'view/select-reading-region':
      setUi(state => state.overlay ? { ...state, overlay: null } : state);
      stage?.beginRegionSelection();
      return;
    case 'view/cancel-reading-region':
      stage?.cancelRegionSelection();
      return;
    case 'view/set-presentation':
      if (command.enabled) {
        setUi(INITIAL_VIEWER_UI);
        getInteraction()?.activateDefaultTool();
      }
      stage?.setPresentation(command.enabled);
      return;
    case 'view/toggle-spread':
      stage?.toggleSpread();
      return;
    case 'view/set-scroll':
      stage?.setStrategy(command.strategy);
      return;
    case 'view/rotate':
      stage?.rotate();
      return;
    case 'annotation/toggle-tool': {
      if (!getAnnotationCapability(registry, documentId)) return;
      const interaction = getInteraction();
      if (interaction?.getActiveToolId() === command.toolId) interaction.activateDefaultTool();
      else interaction?.activateTool(command.toolId);
      setUi(state => ({ ...state, toolbarSection: null }));
      return;
    }
    case 'annotation/clear-tool':
      getInteraction()?.activateDefaultTool();
      return;
    case 'annotation/history': {
      const history = documentId ? registry?.tryCapability(HistoryToken, documentId) : null;
      if (command.direction === 'undo') history?.undo();
      else history?.redo();
      return;
    }
    case 'theme/toggle':
      toggleViewerColorMode();
      return;
    case 'document/save':
      saveDocument();
      return;
    case 'document/export':
      exportDocument();
  }
}

export function useViewerController(dependencies: ViewerControllerDependencies) {
  const [uiSnapshot, setUi] = useState(INITIAL_VIEWER_UI);
  const dependenciesRef = useRef(dependencies);
  dependenciesRef.current = dependencies;
  const dispatch = useCallback<ViewerCommandDispatch>((command) => {
    executeViewerCommand(command, dependenciesRef.current, setUi);
  }, []);
  const stageSnapshot = useSyncExternalStore(
    dependencies.stage?.subscribe ?? subscribeEmptyView,
    dependencies.stage?.getSnapshot ?? getEmptyView,
  );
  const interaction = dependencies.documentId
    ? dependencies.registry?.tryCapability(InteractionToken, dependencies.documentId)
    : undefined;
  const getPanMode = useCallback(() => interaction?.getActiveToolId() === 'pan', [interaction]);
  const panMode = useSyncExternalStore(
    interaction?.onToolChanged ?? subscribeEmptyView,
    getPanMode,
    getNoPan,
  );
  return { dispatch, uiSnapshot, stageSnapshot, panMode };
}
