import assert from 'node:assert/strict';
import test from 'node:test';
import { annotationKey, localEngine } from '@embedpdf/engine';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.includes('/engine/persistence/') && specifier.startsWith('./') && !specifier.endsWith('.ts')) specifier += '.ts';
  return nextResolve(specifier, context);
} });
const { buildDraft, captureBaseline, restoreDraft, encodeDraft, decodeDraft } = await import('../apps/engine/persistence/document-draft.ts');
import { fixture } from './support/pdf-editing-fixture.mjs';
async function setup(t, options = {}) {
  const engine = localEngine({ runtime: { prefer: 'wasm' }, defaultFallbackFonts: false });
  t.after(() => engine.destroy());
  const bytes = fixture({ notes: true, ...options });
  const doc = await engine.open({ kind: 'bytes', bytes });
  return { engine, doc, bytes, baseline: await captureBaseline(doc) };
}

test('draft records net changes and deletion, preserving replies and binary appearance after reopen', async t => {
  const { engine, doc, bytes, baseline } = await setup(t);
  const [note, removed] = baseline.annotations;
  await doc.page(note.page).annotations.update(note.ref, { contents: 'changed original' });
  await doc.page(removed.page).annotations.delete(removed.ref);
  await doc.page(note.page).annotations.create({ subtype: 'text', rect: note.rect, contents: 'reply', reply: { to: note.ref } });
  await doc.page(note.page).annotations.create({ subtype: 'stamp', box: { x: 200, y: 200, width: 50, height: 50 } }, {
    resources: { appearance: fixture({ content: '1 0 0 rg 0 0 100 100 re f\n' }) },
  });
  await doc.forms.setValue(baseline.fields[0].ref, { value: 'new value' });
  const draft = await buildDraft(doc, 'hash', 4, baseline);
  assert.equal(draft.removed.length, 1);
  assert.equal(draft.removed[0].index, 1);
  assert.deepEqual(draft.formValues, { SharedName: { value: 'new value' } });
  assert.deepEqual(decodeDraft(encodeDraft(draft)), draft);
  const reopened = await engine.open({ kind: 'bytes', bytes: bytes.slice() });
  await restoreDraft(reopened, decodeDraft(encodeDraft(draft)), await captureBaseline(reopened));
  const all = (await reopened.annotations.list()).annotations;
  assert.equal(all.filter(a => a.contents === 'changed original').length, 1);
  const replies = all.filter(a => a.contents === 'reply');
  assert.equal(replies.length, 1);
  assert.equal(annotationKey(replies[0].reply.to), annotationKey(all.find(a => a.contents === 'changed original').ref));
  assert.ok(!all.some(a => a.contents === 'delete this note'));
  const stamp = all.find(a => a.subtype === 'stamp');
  assert.ok((await reopened.page(stamp.page).annotations.downloadResource(stamp.ref, 'appearance')).byteLength > 0);
  assert.equal((await reopened.forms.list()).fields[0].value, 'new value');
});

test('a rebased draft after rewrite restores only edits made during the merge', async t => {
  const { engine, doc, baseline } = await setup(t);
  const note = baseline.annotations[0];
  await doc.page(note.page).annotations.update(note.ref, { contents: 'saved checkpoint' });
  const merged = await doc.download({ mode: 'rewrite' });
  const checkpoint = await captureBaseline(doc);
  await doc.page(note.page).annotations.update(note.ref, { contents: 'concurrent edit' });
  const draft = await buildDraft(doc, 'merged-hash', 2, checkpoint);
  const reopened = await engine.open({ kind: 'bytes', bytes: merged });
  await restoreDraft(reopened, draft, await captureBaseline(reopened));
  const all = (await reopened.annotations.list()).annotations;
  assert.equal(all.length, 2);
  assert.equal(all.filter(a => a.contents === 'concurrent edit').length, 1);
  assert.ok(all.some(a => a.contents === 'delete this note'));
});

test('unchanged documents produce no annotation bundle or form writes', async t => {
  const { doc, baseline } = await setup(t);
  const draft = await buildDraft(doc, 'hash', 0, baseline);
  assert.equal(draft.bundle, null);
  assert.deepEqual(draft.removed, []);
  assert.deepEqual(draft.formValues, {});
});

test('foreign swap formats and prototype-bearing JSON are rejected', () => {
  assert.throws(() => decodeDraft('VIM swap contents'));
  assert.throws(() => decodeDraft('{"format":"pdf.ts/swp","version":9}'));
  assert.throws(() => decodeDraft('{"__proto__":{"polluted":true}}'));
  assert.throws(() => decodeDraft(JSON.stringify({ format: 'pdf.ts/swp', version: 1, baseVersion: 'old', revision: 1, targets: [], removed: [], upsert: [], formValues: {} })), /not a supported/);
});


test('draft preserves checkbox and multi-select values through native form value shapes', async t => {
  const { engine, doc } = await setup(t);
  const page = (await doc.pages.list()).pages[0].ref;
  await doc.forms.create({ kind: 'checkbox', name: 'Agree', widgets: [{ page, box: { x: 30, y: 40, width: 20, height: 20 } }] });
  await doc.forms.create({ kind: 'listbox', name: 'Choices', multiSelect: true, options: ['A', 'B', 'C'].map(value => ({ value, label: value })), widgets: [{ page, box: { x: 80, y: 40, width: 100, height: 60 } }] });
  const base = await doc.download({ mode: 'rewrite' });
  const editing = await engine.open({ kind: 'bytes', bytes: base.slice() });
  const baseline = await captureBaseline(editing);
  await editing.forms.setValue(baseline.fields.find(f => f.name === 'Agree').ref, { checked: true });
  await editing.forms.setValue(baseline.fields.find(f => f.name === 'Choices').ref, { selectedValues: ['A', 'C'] });
  const draft = await buildDraft(editing, 'base', 2, baseline);
  assert.deepEqual(draft.formValues.Agree, { checked: true });
  assert.deepEqual(draft.formValues.Choices, { selectedValues: ['A', 'C'] });
  const reopened = await engine.open({ kind: 'bytes', bytes: base });
  await restoreDraft(reopened, decodeDraft(encodeDraft(draft)), await captureBaseline(reopened));
  const fields = (await reopened.forms.list()).fields;
  assert.equal(fields.find(f => f.name === 'Agree').checked, true);
  assert.deepEqual(fields.find(f => f.name === 'Choices').selectedValues, ['A', 'C']);
});


test('repeated small annotation drafts stay bounded instead of embedding the PDF or accumulating history', async t => {
  const { doc, bytes, baseline } = await setup(t, { content: '% padding to expose accidental PDF embedding\n'.repeat(8192) });
  const original = Uint8Array.from(bytes);
  const note = baseline.annotations[0];
  let firstSize;
  for (const contents of ['小批注', 'a longer annotation', '小批注', '小批注']) {
    await doc.page(note.page).annotations.update(note.ref, { contents });
    const snapshot = await buildDraft(doc, 'base', 1, baseline);
    // Normalize the timestamp so the same net edit must serialize identically in size.
    snapshot.updatedAt = '2026-01-01T00:00:00Z';
    const encoded = encodeDraft(snapshot);
    const size = Buffer.byteLength(encoded, 'utf8');
    assert.ok(size < 16 * 1024, `one small note produced an unexpectedly large draft: ${size} bytes`);
    assert.equal(snapshot.bundle.items.length, 1, 'only the changed note belongs in this draft');
    if (firstSize === undefined) firstSize = size;
    else if (contents === '小批注') assert.equal(size, firstSize, 'returning to the same net edit must not accumulate history');
    assert.deepEqual(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), original, 'draft capture must not mutate original PDF bytes');
  }
});

import { viewerFeaturesFixture } from './support/viewer-features-fixture.mjs';
const outlineShape = outline => outline.items.map(item => ({
  ...item, ref: undefined, parent: outline.items.findIndex(parent => parent.ref.objectNumber === item.parent?.objectNumber),
}));

test('outline drafts restore hierarchy, order, names and new destinations without replacing original actions', async t => {
  const engine = localEngine({ runtime: { prefer: 'wasm' }, defaultFallbackFonts: false });
  t.after(() => engine.destroy());
  const bytes = viewerFeaturesFixture();
  const doc = await engine.open({ kind: 'bytes', bytes });
  const baseline = await captureBaseline(doc);
  const [chapter, nested, second, website] = baseline.outline.items;
  await doc.outline.update(chapter.ref, { title: 'Renamed chapter', bold: true, color: '#ff0000' });
  await doc.outline.move([second.ref], chapter.ref, 'end');
  await doc.outline.move([nested.ref], null, { after: chapter.ref });
  const page = (await doc.pages.list()).pages[1].ref;
  await doc.outline.create({ title: 'New sibling', target: { kind: 'goto', destination: { kind: 'fit', page } } }, { position: { after: nested.ref } });
  await doc.outline.update(website.ref, { title: 'External reference' });
  const draft = decodeDraft(encodeDraft(await buildDraft(doc, 'base', 5, baseline)));
  const recovered = await engine.open({ kind: 'bytes', bytes: bytes.slice() });
  await restoreDraft(recovered, draft, await captureBaseline(recovered));
  assert.deepEqual(outlineShape(await recovered.outline.get()), outlineShape(await doc.outline.get()));
  const rewritten = await recovered.download({ mode: 'rewrite' });
  const saved = await engine.open({ kind: 'bytes', bytes: rewritten });
  assert.deepEqual(outlineShape(await saved.outline.get()), outlineShape(await doc.outline.get()));
  assert.ok((await saved.outline.get()).items.find(item => item.title === 'External reference').action);
});

test('outline drafts rebase after a PDF rewrite and retain new items across further edits', async t => {
  const { engine, doc } = await setup(t);
  const created = (await doc.outline.create({ title: 'Saved item' })).item;
  const bytes = await doc.download({ mode: 'rewrite' });
  const baseline = await captureBaseline(doc);
  await doc.outline.update(created.ref, { title: 'Edited after merge' });
  await doc.outline.create({ title: 'New child' }, { parent: created.ref });
  const draft = decodeDraft(encodeDraft(await buildDraft(doc, 'merged', 2, baseline)));
  const recovered = await engine.open({ kind: 'bytes', bytes });
  await restoreDraft(recovered, draft, await captureBaseline(recovered));
  assert.deepEqual(outlineShape(await recovered.outline.get()), outlineShape(await doc.outline.get()));
});

test('outline recovery supports reversed ancestry and removes only discarded original items', async t => {
  const { engine, doc } = await setup(t);
  const root = (await doc.outline.create({ title: 'Root' })).item;
  const child = (await doc.outline.create({ title: 'Child' }, { parent: root.ref })).item;
  const removed = (await doc.outline.create({ title: 'Removed' })).item;
  const bytes = await doc.download({ mode: 'rewrite' });
  const baseline = await captureBaseline(doc);
  await doc.outline.move([child.ref], null, 'start');
  await doc.outline.move([root.ref], child.ref, 'end');
  await doc.outline.delete(removed.ref);
  const recovered = await engine.open({ kind: 'bytes', bytes });
  await restoreDraft(recovered, await buildDraft(doc, 'base', 3, baseline), await captureBaseline(recovered));
  assert.deepEqual(outlineShape(await recovered.outline.get()), outlineShape(await doc.outline.get()));
});

test('drafts without outline edits remain compatible and invalid hierarchy is rejected', async t => {
  const { doc, baseline } = await setup(t);
  const draft = await buildDraft(doc, 'base', 0, baseline);
  assert.equal(draft.outline, undefined);
  assert.deepEqual(decodeDraft(encodeDraft(draft)), draft);
  for (const items of [
    [{ baseIndex: null, parent: 0, patch: { title: 'cycle' } }],
    [{ baseIndex: 0, parent: null, patch: { title: 'one' } }, { baseIndex: 0, parent: null, patch: { title: 'duplicate' } }],
  ]) assert.throws(() => decodeDraft(encodeDraft({ ...draft, outline: { items } })), /Invalid draft outline/);
});
