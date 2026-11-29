import { useEffect, useRef, useState, type ComponentProps, type CSSProperties } from 'react';
import { useOutline, useOutlineState } from '@embedpdf/react/outline';
import { useHistory } from '@embedpdf/react/history';
import { isEditableTarget } from '../shared/utils';
import { ContextMenu } from 'radix-ui';
import { ArrowUp, ArrowDown, IndentIncrease, IndentDecrease, Pencil, Plus } from 'lucide-react';
import type { OutlineItem, OutlineItemRef, PdfLinkTargetWritable } from '@embedpdf/engine-core/runtime';
import formStyles from '../components/popup-dialog.module.css';
import { PopupDialog } from '../components/popup-dialog';
import { usePageList } from '@embedpdf/react/runtime';
import { Button, DialogActions, PanelContent, PanelState } from '../components';
import type { ViewerStage } from '../viewer/viewer-stage';
import styles from './outline.module.css';

/** The v3 plugin owns loading, hierarchy, expansion, selection and PDF actions. */
export function Outline({ stage }: { stage: ViewerStage | null }) {
  const outline = useOutline();
  const history = useHistory();
  const { status, rows, current, selected, incomplete, canEdit } = useOutlineState();
  const pages = usePageList();
  const contentRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<{ kind: 'rename' | 'create'; ref: OutlineItemRef | null; target?: PdfLinkTargetWritable; title: string } | null>(null);
  const editable = canEdit && !incomplete && !busy;
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not edit the outline.'); }
    finally { setBusy(false); }
  };
  const addAfter = (item: OutlineItem | null) => {
    const target = outline.getCurrentViewTarget();
    if (!target) { setError('Wait for the current page to finish loading.'); return; }
    setError('');
    setEditor({ kind: 'create', ref: item?.ref ?? null, target, title: '' });
  };
  const submit = () => {
    if (!editor || !editor.title.trim() || !editable) return;
    void run(async () => {
      if (editor.kind === 'rename') await outline.update(editor.ref!, { title: editor.title.trim() });
      else {
        const anchor = editor.ref ? outline.get(editor.ref) : null;
        if (editor.ref && !anchor) throw new Error('This outline item no longer exists.');
        await outline.create({ title: editor.title.trim(), target: editor.target,
          parent: anchor?.parent ?? null, position: anchor ? { after: anchor.ref } : 'end' }, { select: true });
      }
      setEditor(null);
    });
  };
  const active = selected[0] ?? current;

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const root = contentRef.current;
      const item = root?.querySelector<HTMLElement>('[data-current="true"]');
      if (!root || !item) return;
      root.scrollTo({ top: Math.max(0, root.scrollTop + item.getBoundingClientRect().top
        - root.getBoundingClientRect().top - root.clientHeight / 2 + item.offsetHeight / 2), behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [active?.objectNumber, status]);

  const retry = () => {
    setError('');
    void outline.refresh().catch(failure => setError(failure instanceof Error ? failure.message : 'Failed to load the outline.'));
  };

  return <PanelContent ref={contentRef} onKeyDown={event => {
    if (event.defaultPrevented || event.altKey || (!event.ctrlKey && !event.metaKey) || editor || busy || isEditableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault(); event.stopPropagation();
    if (key === 'y' || event.shiftKey) history.redo(); else history.undo();
  }}>
    {status === 'idle' || status === 'loading' ? <PanelState>Loading outline...</PanelState> : null}
    {status === 'forbidden' ? <PanelState>This document does not allow reading its outline.</PanelState> : null}
    {status === 'error' ? <PanelState>Failed to load the outline. <button type="button" onClick={retry}>Retry</button></PanelState> : null}
    {status === 'ready' && !rows.length ? <PanelState>This PDF does not include an outline.
      {canEdit ? <Button className="mt-2" disabled={!editable} onClick={() => addAfter(null)}>Add current page</Button> : null}
    </PanelState> : null}
    {incomplete ? <p role="status">Some outline entries could not be read.</p> : null}
    {error && !editor ? <p role="alert">{error}</p> : null}
    <ol className={styles.list}>
      {rows.map(({ item, depth, hasChildren, expanded }) => {
        const destination = item.target?.kind === 'goto' ? item.target.destination : null;
        const pageIndex = destination ? pages.findIndex(page => page.ref.objectNumber === destination.page.objectNumber) : -1;
        const isCurrent = active?.objectNumber === item.ref.objectNumber;
        const siblings = outline.getChildren(item.parent);
        const index = siblings.findIndex(sibling => sibling.ref.objectNumber === item.ref.objectNumber);
        const previous = siblings[index - 1];
        const next = siblings[index + 1];
        const parent = item.parent ? outline.get(item.parent) : null;
        const move = (parentRef: OutlineItemRef | null, position: Parameters<typeof outline.move>[2]) => void run(async () => {
          await outline.move([item.ref], parentRef, position);
          outline.reveal(item.ref); outline.select([item.ref]);
        });
        return <li key={item.ref.objectNumber}>
          <ContextMenu.Root modal={false}>
            <ContextMenu.Trigger asChild>
              <button type="button" className={styles.bookmark} data-outline-bookmark
                data-current={isCurrent ? 'true' : undefined}
                aria-expanded={hasChildren ? expanded : undefined}
                style={{ '--outline-indent': `${depth * 18}px` } as CSSProperties}
                disabled={!canEdit && !hasChildren && !item.target && !item.action}
                onKeyDown={event => {
                  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
                  event.preventDefault();
                  const button = event.currentTarget;
                  const { left, bottom } = button.getBoundingClientRect();
                  button.dispatchEvent(new MouseEvent('contextmenu', {
                    bubbles: true, cancelable: true, clientX: left, clientY: bottom,
                  }));
                }}
                onClick={() => {
                  setError('');
                  if (hasChildren && (!expanded || isCurrent)) { outline.toggle(item.ref); return; }
                  outline.select([item.ref]);
                  try {
                    const action = item.action?.root;
                    const plainDestination = destination && (!item.action
                      || (action?.type === 'goto' && !action.next.length && !item.action.incomplete));
                    if (!plainDestination || !stage?.goToOutlineDestination(destination)) outline.activate(item.ref);
                  }
                  catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not open this outline entry.'); }
                }}>
                <span className={styles.title}>{item.title || 'Untitled'}</span>
                {pageIndex >= 0 ? <span className={styles.page}>{pages[pageIndex]?.label ?? pageIndex + 1}</span> : null}
              </button>
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Content aria-label="Outline actions" className="ui-flyout ui-menu ui-menu-inset ui-popover z-50 min-w-48 max-h-[var(--radix-context-menu-content-available-height)] overflow-y-auto text-xs text-foreground" collisionPadding={8}
                onCloseAutoFocus={event => { if (editor) event.preventDefault(); }}>
                <OutlineMenuItem icon={ArrowUp} disabled={!editable || !previous} onSelect={() => move(item.parent, { before: previous.ref })}>Move up</OutlineMenuItem>
                <OutlineMenuItem icon={ArrowDown} disabled={!editable || !next} onSelect={() => move(item.parent, { after: next.ref })}>Move down</OutlineMenuItem>
                <OutlineMenuItem icon={IndentDecrease} disabled={!editable || !parent} onSelect={() => move(parent!.parent, { after: parent!.ref })}>Promote level</OutlineMenuItem>
                <OutlineMenuItem icon={IndentIncrease} disabled={!editable || !previous} onSelect={() => move(previous.ref, 'end')}>Demote level</OutlineMenuItem>
                <ContextMenu.Separator className="ui-menu-separator" />
                <OutlineMenuItem icon={Pencil} disabled={!editable} onSelect={() => { setError(''); setEditor({ kind: 'rename', ref: item.ref, title: item.title }); }}>Rename</OutlineMenuItem>
                <OutlineMenuItem icon={Plus} disabled={!editable} onSelect={() => addAfter(item)}>Add after at same level</OutlineMenuItem>
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        </li>;
      })}
    </ol>
    <PopupDialog open={!!editor} onClose={() => { setEditor(null); setError(''); }} preventClose={busy}
      title={editor?.kind === 'rename' ? 'Rename outline item' : 'Add current page to outline'}>
      <form className={`${formStyles.form} text-xs`} onSubmit={event => { event.preventDefault(); submit(); }}>
        <label className={formStyles.field}>Name
          <input autoFocus className={`ui-form-control ${formStyles.input}`}
            value={editor?.title ?? ''} disabled={busy} onChange={event => setEditor(current => current && { ...current, title: event.target.value })} />
        </label>
        {error ? <p role="alert" className={`m-0 ${formStyles.error}`}>{error}</p> : null}
        <DialogActions>
          <Button disabled={busy} onClick={() => { setEditor(null); setError(''); }}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={!editable || !editor?.title.trim()}>{editor?.kind === 'rename' ? 'Save' : 'Add'}</Button>
        </DialogActions>
      </form>
    </PopupDialog>
  </PanelContent>;
}

function OutlineMenuItem({ icon: Icon, children, ...props }: ComponentProps<typeof ContextMenu.Item> & { icon: typeof ArrowUp }) {
  return <ContextMenu.Item {...props} className="ui-menu-item px-2">
    <Icon size={14} className="text-muted" aria-hidden="true" />{children}
  </ContextMenu.Item>;
}
