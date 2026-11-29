import assert from 'node:assert/strict';
import { withViewer, dropPdf } from '../support/browser-viewer.mjs';
import { viewerFeaturesFixture } from '../support/viewer-features-fixture.mjs';

await withViewer(async (page, errors) => {
  page.setDefaultTimeout(10000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await dropPdf(page, viewerFeaturesFixture(), 'outline-editing.pdf');
  const currentPage = page.getByRole('textbox', { name: 'Current page', exact: true });
  await currentPage.waitFor();
  await page.mouse.move(640, 880);
  await currentPage.fill('2'); await currentPage.press('Enter');
  await page.getByRole('button', { name: 'Open outline', exact: true }).click();
  const row = title => page.locator('[data-outline-bookmark]').filter({ has: page.locator('span', { hasText: new RegExp(`^${title}$`) }) });
  const titles = () => page.locator('[data-outline-bookmark] > span:first-child').allTextContents();
  const menu = async title => { await row(title).click({ button: 'right' }); await page.getByRole('menu', { name: 'Outline actions' }).waitFor(); };
  const action = async (title, label) => { await menu(title); await page.getByRole('menuitem', { name: label, exact: true }).click(); };
  await menu('Chapter One');
  assert.equal(await page.locator('[aria-label="Current page"]').inputValue(), '2', 'right click must not follow the outline destination');
  assert.equal(await page.getByRole('menuitem', { name: 'Move up', exact: true }).getAttribute('aria-disabled'), 'true');
  assert.equal(await page.getByRole('menuitem', { name: 'Promote level', exact: true }).getAttribute('aria-disabled'), 'true');
  assert.equal(await page.getByRole('menuitem', { name: 'Demote level', exact: true }).getAttribute('aria-disabled'), 'true');
  const boxes = await page.getByRole('menuitem').evaluateAll(items => items.map(item => item.getBoundingClientRect().y));
  assert.ok(boxes.every((y, i) => i === 0 || y > boxes[i - 1]), 'menu commands must be vertical');
  await page.keyboard.press('Escape');
  // Highlight the end rows to exercise the visible corners of the menu.
  await menu('Chapter Two');
  const outlineMenu = page.getByRole('menu', { name: 'Outline actions' });
  for (const [label, first] of [['Move up', true], ['Add after at same level', false]]) {
    const item = outlineMenu.getByRole('menuitem', { name: label, exact: true });
    await item.hover();
    await item.and(page.locator('[data-highlighted]')).waitFor();
    const geometry = await item.evaluate((element, firstRow) => {
      const frame = element.closest('[role="menu"]');
      const outer = frame.getBoundingClientRect();
      const inner = element.getBoundingClientRect();
      const corners = firstRow ? ['borderTopLeftRadius', 'borderTopRightRadius'] : ['borderBottomLeftRadius', 'borderBottomRightRadius'];
      const radii = node => corners.map(corner => parseFloat(getComputedStyle(node)[corner]));
      return {
        outerRadii: radii(frame),
        innerRadii: radii(element),
        left: Math.round(inner.left - outer.left),
        right: Math.round(outer.right - inner.right),
        edge: Math.round(firstRow ? inner.top - outer.top : outer.bottom - inner.bottom),
      };
    }, first);
    assert.deepEqual(geometry.innerRadii.map(radius => radius + geometry.left),
      geometry.outerRadii, `${label} has concentric corners`);
    assert.equal(geometry.right, geometry.left, `${label} has even horizontal insets`);
    assert.equal(geometry.edge, geometry.left, `${label} has an even edge inset`);
  }
  await page.keyboard.press('Escape');
  await action('Chapter One', 'Rename');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Introduction');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await row('Introduction').waitFor();
  await action('Introduction', 'Move down');
  await page.waitForFunction(() => document.querySelector('[data-outline-bookmark] > span')?.textContent === 'Chapter Two');
  assert.deepEqual(await titles(), ['Chapter Two', 'Introduction', 'Nested Section', 'Reference Website']);
  await action('Introduction', 'Move up');
  await page.waitForFunction(() => document.querySelector('[data-outline-bookmark] > span')?.textContent === 'Introduction');
  await action('Chapter Two', 'Demote level');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-outline-bookmark]')].find(e => e.textContent.includes('Chapter Two'))?.style.getPropertyValue('--outline-indent') === '18px');
  await action('Chapter Two', 'Promote level');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-outline-bookmark]')].find(e => e.textContent.includes('Chapter Two'))?.style.getPropertyValue('--outline-indent') === '0px');
  await action('Introduction', 'Add after at same level');
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  assert.equal(await page.getByRole('button', { name: 'Add', exact: true }).isDisabled(), true);
  await name.fill('Current page bookmark'); await name.press('Enter');
  await row('Current page bookmark').waitFor();
  assert.deepEqual(await titles(), ['Introduction', 'Nested Section', 'Current page bookmark', 'Chapter Two', 'Reference Website']);
  assert.equal(await row('Current page bookmark').locator('span').last().textContent(), '2');
  assert.equal(await row('Current page bookmark').evaluate(e => e.style.getPropertyValue('--outline-indent')), '0px');
  await row('Current page bookmark').focus();
  await page.keyboard.press('Control+z');
  await row('Current page bookmark').waitFor({ state: 'detached' });
  await row('Introduction').focus();
  await page.keyboard.press('Control+Shift+z');
  await row('Current page bookmark').waitFor();
  await menu('Reference Website');
  assert.equal(await page.getByRole('menuitem', { name: 'Move down', exact: true }).getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');
  await row('Current page bookmark').focus(); await page.keyboard.press('Shift+F10');
  await page.getByRole('menu', { name: 'Outline actions' }).waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  console.log('PASS vertical outline menu, concentric corners, boundaries, rename, subtree moves, levels, keyboard menu, undo/redo and current-page sibling creation');
});
