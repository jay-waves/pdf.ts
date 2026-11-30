import type { ComponentProps, HTMLAttributes, ReactNode } from 'react';
import { Dialog as RadixDialog } from 'radix-ui';
import { ViewerFocusContext, useViewerFocus } from './viewer-focus';

type DialogVariant = 'panel' | 'flatPanel' | 'panelCompact' | 'popup' | 'popupWide';
type DialogTitleVariant = 'hidden' | 'panel' | 'popup';

const VARIANT_CLASSES: Record<DialogVariant, string> = {
  flatPanel: 'h-[min(680px,calc(100dvh-48px))] w-[min(680px,calc(100vw-48px))] p-1 max-[640px]:h-[min(680px,calc(100dvh-32px))] max-[640px]:w-[calc(100vw-32px)]',
  panel: 'h-[min(720px,calc(100vh-42px))] w-[min(720px,calc(100vw-42px))] max-[640px]:h-[min(640px,calc(100vh-22px))] max-[640px]:w-[calc(100vw-22px)]',
  panelCompact: 'max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain w-[min(332px,calc(100vw-42px))]',
  popup: 'max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain w-[min(360px,calc(100vw-32px))]',
  popupWide: 'max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain w-[min(520px,calc(100vw-32px))]',
};

const TITLE_VARIANT_CLASSES: Record<DialogTitleVariant, string> = {
  hidden: 'sr-only',
  panel: 'm-0 bg-transparent px-3.5 py-3 text-xs font-semibold',
  popup: 'm-0 bg-transparent px-3.5 py-3 text-xs font-semibold text-foreground',
};

export function Dialog({
  open,
  onClose,
  preventClose = false,
  title,
  children,
  contentClassName = '',
  overlayClassName = '',
  variant = 'panel',
  titleVariant = 'hidden',
}: {
  open: boolean;
  onClose(): void;
  preventClose?: boolean;
  title: ReactNode;
  children: ReactNode;
  contentClassName?: string;
  overlayClassName?: string;
  variant?: DialogVariant;
  titleVariant?: DialogTitleVariant;
}) {
  const focusViewer = useViewerFocus();
  return (
    <RadixDialog.Root open={open} onOpenChange={(nextOpen) => {
      if (!nextOpen && !preventClose) onClose();
    }}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={`ui-overlay fixed inset-0 z-20 ${overlayClassName}`} />
        <RadixDialog.Content
          className={`ui-dialog fixed top-1/2 left-1/2 z-21 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border ${VARIANT_CLASSES[variant]} ${contentClassName}`.trim()}
          aria-describedby={undefined}
          onCloseAutoFocus={focusViewer ? (event) => {
            event.preventDefault();
            focusViewer();
          } : undefined}
        >
          <RadixDialog.Title className={TITLE_VARIANT_CLASSES[titleVariant]}>{title}</RadixDialog.Title>
          <ViewerFocusContext.Provider value={null}>{children}</ViewerFocusContext.Provider>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function DialogActions({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`flex justify-end gap-2 ${className}`.trim()} {...props} />;
}

export function PopupDialog(props: ComponentProps<typeof Dialog>) {
  return <Dialog {...props} variant="popup" titleVariant="popup" />;
}
