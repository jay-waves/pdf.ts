import type { ComponentProps, ReactNode } from 'react';
import { FloatingPopover } from './floating-popover';
import { IconButton } from './icon-button';

export function contextMenuAnchor(pointer: { x: number; y: number }) {
  return { x: pointer.x + 8, y: pointer.y + 8 };
}

export function ContextMenuToolbar({ pointer, label, align, onClose, children }: {
  pointer: { x: number; y: number };
  label: string;
  align: 'center' | 'start';
  onClose(): void;
  children: ReactNode;
}) {
  return <FloatingPopover
    anchor={contextMenuAnchor(pointer)}
    onClose={onClose}
    className="ui-flyout ui-menu ui-menu-compact ui-menu-inset ui-popover relative z-[2147483646] flex items-center gap-px text-foreground"
    role="toolbar"
    label={label}
    align={align}
  >{children}</FloatingPopover>;
}

export function ContextMenuButton(props: Pick<ComponentProps<typeof IconButton>, 'label' | 'icon' | 'disabled' | 'onClick'>) {
  return <IconButton {...props} className="ui-menu-action size-6 active:bg-selected active:shadow-none" iconSize={13} />;
}
