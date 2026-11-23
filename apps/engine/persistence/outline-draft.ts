import type { DocumentOutline, LocalDocumentHandle, OutlineItemPatch, OutlineItemRef } from '@embedpdf/engine-core/runtime';

/** Indexes survive PDF rewrites; original items retain their actions and attributes. */
export interface OutlineDraft {
  items: { baseIndex: number | null; parent: number | null; patch: OutlineItemPatch; pageIndex?: number }[];
}

export function buildOutlineDraft(base: DocumentOutline, current: DocumentOutline, pages: string[]): OutlineDraft | undefined {
  if (JSON.stringify(base) === JSON.stringify(current)) return undefined;
  if (base.incomplete || current.incomplete) throw new Error('An incomplete outline cannot be saved in a draft. Save to PDF instead.');
  const baseIndexes = new Map(base.items.map((item, index) => [item.ref.objectNumber, index]));
  const indexes = new Map(current.items.map((item, index) => [item.ref.objectNumber, index]));
  return { items: current.items.map(item => {
    const baseIndex = baseIndexes.get(item.ref.objectNumber) ?? null;
    const original = baseIndex === null ? undefined : base.items[baseIndex];
    const patch: OutlineItemPatch = { title: item.title, color: item.color, bold: item.bold, italic: item.italic, open: item.open };
    let pageIndex: number | undefined;
    if (!original || JSON.stringify(original.target) !== JSON.stringify(item.target)) {
      if (item.target && item.target.kind !== 'goto' && item.target.kind !== 'uri' && item.target.kind !== 'named') throw new Error('This outline target cannot be saved in a draft. Save to PDF instead.');
      if (item.target?.kind === 'named') {
        const name = item.target.name;
        if (name !== 'NextPage' && name !== 'PrevPage' && name !== 'FirstPage' && name !== 'LastPage') throw new Error('Unsupported draft outline action.');
        patch.target = { kind: 'named', name };
      } else patch.target = item.target;
      if (item.target?.kind === 'goto') {
        pageIndex = pages.indexOf(JSON.stringify(item.target.destination.page));
        if (pageIndex < 0) throw new Error('The outline target page is missing.');
      }
    }
    const parent = item.parent ? indexes.get(item.parent.objectNumber) : null;
    if (parent === undefined) throw new Error('The outline parent is missing.');
    return { baseIndex, parent, patch, ...(pageIndex === undefined ? {} : { pageIndex }) };
  }) };
}

export function validateOutlineDraft(value: OutlineDraft) {
  if (!value || !Array.isArray(value.items) || value.items.length > 50000) throw new Error('Invalid draft outline.');
  const seen = new Set<number>();
  value.items.forEach((item, index) => {
    if (!item || (item.baseIndex !== null && (!Number.isSafeInteger(item.baseIndex) || item.baseIndex < 0 || seen.has(item.baseIndex)))
      || (item.parent !== null && (!Number.isSafeInteger(item.parent) || item.parent < 0 || item.parent >= index))
      || !item.patch || typeof item.patch.title !== 'string'
      || (item.pageIndex !== undefined && (!Number.isSafeInteger(item.pageIndex) || item.pageIndex < 0))
      || (item.patch.target?.kind === 'goto' && item.pageIndex === undefined)) throw new Error('Invalid draft outline item.');
    if (item.baseIndex !== null) seen.add(item.baseIndex);
  });
}

export async function restoreOutlineDraft(doc: LocalDocumentHandle, draft: OutlineDraft, base: DocumentOutline) {
  validateOutlineDraft(draft);
  if (base.incomplete) throw new Error('The original outline could not be read completely.');
  const pages = (await doc.pages.list()).pages;
  const refs: OutlineItemRef[] = [];
  const retained = new Set<number>();
  // Parents precede children. Moving each retained item first also breaks old
  // ancestor relationships before a former parent is placed under its child.
  for (const item of draft.items) {
    const parent = item.parent === null ? null : refs[item.parent];
    const { open: _open, ...patch } = item.patch;
    if (patch.target?.kind === 'goto') {
      const page = pages[item.pageIndex!];
      if (!page) throw new Error('A draft outline page no longer exists.');
      patch.target = { ...patch.target, destination: { ...patch.target.destination, page: page.ref } };
    }
    if (item.baseIndex === null) {
      refs.push((await doc.outline.create({ ...patch, title: item.patch.title! }, { parent, position: 'end' })).item.ref);
    } else {
      const original = base.items[item.baseIndex];
      if (!original) throw new Error('A draft outline item no longer matches its original PDF.');
      retained.add(item.baseIndex);
      await doc.outline.move([original.ref], parent, 'end');
      await doc.outline.update(original.ref, patch);
      refs.push(original.ref);
    }
  }
  const removed = new Set(base.items.filter((_, index) => !retained.has(index)).map(item => item.ref.objectNumber));
  for (const item of base.items) {
    if (removed.has(item.ref.objectNumber) && (!item.parent || !removed.has(item.parent.objectNumber))) await doc.outline.delete(item.ref);
  }
  // Open state is meaningful only after the final children exist.
  for (const [index, item] of draft.items.entries()) await doc.outline.update(refs[index], { open: item.patch.open });
}
