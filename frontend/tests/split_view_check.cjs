const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');

(async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const baseUrl = `http://127.0.0.1:${port}`;
  const vite = spawn(
    process.execPath,
    [path.resolve(__dirname, '../node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: path.resolve(__dirname, '..'), stdio: 'ignore' },
  );
  let browser;
  try {
    for (let attempt = 0; ; attempt++) {
      try { if ((await fetch(baseUrl)).ok) break; } catch {}
      if (attempt >= 100 || vite.exitCode !== null) throw Error('Vite did not start');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.addInitScript(() => {
      const state = new EventTarget();
      const longLines = Array.from({ length: 80 }, (_, index) => `Line ${index + 1} content`).join('\n');
      const notes = new Map([
        ['alpha.md', { content: '# Alpha Heading\n\nAlpha body.\n', version: '1', has_bom: false }],
        ['beta.md', { content: `# Beta Heading\n\n${longLines}\n`, version: '1', has_bom: false }],
        ['gamma.md', { content: '# Gamma Heading\n\nGamma body.\n', version: '1', has_bom: false }],
      ]);
      const textFiles = new Map([
        ['helper.py', { ok: true, content: 'def greet():\n    return "hi"\n', version: '1', has_bom: false, size_bytes: 30 }],
      ]);
      const dirs = new Map([
        ['', [
          { name: 'alpha.md', is_directory: false, modified_time: null },
          { name: 'beta.md', is_directory: false, modified_time: null },
          { name: 'gamma.md', is_directory: false, modified_time: null },
          { name: 'helper.py', is_directory: false, modified_time: null },
        ]],
      ]);
      let revision = 1;
      window.saveCalls = [];
      const snap = () => ({
        workspace_id: 'w',
        revision: revision++,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [...(dirs.get('') ?? [])],
          loading: false,
          stale: false,
          error: null,
        }],
      });

      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: [],
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
            automatic_link_update: true,
            new_notes_folder: '.',
            deletion_mode: 'recycle_bin',
            appearance: {
              theme: 'warm-charcoal',
              surface_mode: 'seamless',
              page_width: '96ch',
              fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
              font_sizes: { ui: 14, body: 16, monospace: 14 },
              font_weights: { ui: 400, body: 400, monospace: 400 },
              file_icons: { set: 'minimal', extensions: {} },
            },
          }),
          open_workspace: async () => snap(),
          get_tree: async () => snap(),
          refresh_tree: async () => snap(),
          set_open_files: async () => {},
          read_note: async (_id, p) => {
            const entry = notes.get(p);
            if (!entry) throw Error(`Missing: ${p}`);
            return { path: p, ...entry };
          },
          save_note: async (_id, p, content) => {
            window.saveCalls.push({ path: p, content });
            const nextVersion = String(Number(notes.get(p)?.version ?? '1') + 1);
            notes.set(p, { content, version: nextVersion, has_bom: false });
            return { path: p, content, version: nextVersion, has_bom: false };
          },
          read_text_file: async (_id, p) => ({ path: p, ...textFiles.get(p) }),
          delete_entry: async (_id, target) => {
            dirs.set('', (dirs.get('') ?? []).filter((item) => item.name !== target));
            notes.delete(target);
            return { path: target, is_directory: false, mode: 'recycle_bin', warning: null };
          },
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'alpha.md', exact: true }).waitFor();

    // 1. Single tab: Open in split view is disabled.
    await page.getByRole('button', { name: 'alpha.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)').waitFor();
    await page.locator('.document-tab-select', { hasText: 'alpha.md' }).click({ button: 'right' });
    const menu = page.locator('.context-menu');
    await menu.waitFor();
    assert.equal(await menu.getByRole('menuitem', { name: 'Open in split view', exact: true }).isDisabled(), true);
    await page.keyboard.press('Escape');

    // 2. Open beta.md in new tab and split it into right pane.
    await page.getByRole('button', { name: 'beta.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.note-panel[data-note-path="beta.md"]:not(.inactive)').waitFor();
    await page.locator('.document-tab-select', { hasText: 'beta.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in split view', exact: true }).click();

    const separator = page.getByRole('separator', { name: 'Resize split view' });
    await separator.waitFor();
    // Both editors visible simultaneously!
    assert.equal(await page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)').count(), 1);
    assert.equal(await page.locator('.note-panel[data-note-path="beta.md"]:not(.inactive)').count(), 1);

    // 3. Resize split view via keyboard and verify left column width changes.
    const leftBefore = (await page.locator('.document-tabs[data-pane="left"]').boundingBox()).width;
    await separator.focus();
    await page.keyboard.press('ArrowRight');
    const leftAfter = (await page.locator('.document-tabs[data-pane="left"]').boundingBox()).width;
    assert.ok(leftAfter > leftBefore + 10, `Expected left pane to widen (${leftBefore} -> ${leftAfter})`);

    // 4. Contents panel follows the focused pane, and clicking between panes updates Back/Forward history!
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();
    await page.locator('.pane-editor-slot[data-pane="left"] .cm-content').click();
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    // Clicking Back after focusing Alpha editor should return to Beta (right pane), and Forward back to Alpha!
    await page.locator('.pane-editor-slot[data-pane="left"] button[aria-label="Navigate back"]').click();
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="right"].pane-unfocused').count(), 0);
    await page.locator('.pane-editor-slot[data-pane="right"] button[aria-label="Navigate forward"]').click();
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="left"].pane-unfocused').count(), 0);

    await page.locator('.pane-editor-slot[data-pane="right"] .cm-content').click();
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();

    // 4b. Narrow viewport (800px) with Files + Contents + Split open must not clip the right pane.
    await page.setViewportSize({ width: 800, height: 800 });
    const hostBox = await page.locator('.document-host').boundingBox();
    const rightSlotBox = await page.locator('.pane-editor-slot[data-pane="right"]:not(.inactive)').boundingBox();
    assert.ok(hostBox && rightSlotBox, 'Expected document-host and right pane to be visible at 800px');
    assert.ok(
      rightSlotBox.x + rightSlotBox.width <= hostBox.x + hostBox.width + 1,
      `Right pane clipped at 800px: right=${rightSlotBox.x + rightSlotBox.width}, hostRight=${hostBox.x + hostBox.width}`,
    );
    await page.setViewportSize({ width: 1280, height: 800 });

    // 5. Opening a file from the file tree opens in the focused (right) pane; clicking already-open alpha.md focuses left pane without duplicating.
    await page.getByRole('button', { name: 'helper.py', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).waitFor();
    assert.equal(await page.locator('.document-tab-select', { hasText: 'helper.py' }).count(), 1);

    await page.getByRole('button', { name: 'alpha.md', exact: true }).click();
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    assert.equal(await page.locator('.document-tab-select', { hasText: 'alpha.md' }).count(), 1);

    // 5b. Closing an inactive tab in the OTHER pane keeps focus on the left pane.
    // Right pane has [beta.md (inactive), helper.py (active)]. Focus is on left pane (alpha.md).
    // Close beta.md? Wait: we need beta.md for step 6, so open gamma.md in right pane, focus left, close gamma.md in right pane!
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).click();
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();
    await page.locator('.pane-editor-slot[data-pane="left"] .cm-content').click();
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    // Now left pane is focused (alpha.md), right pane has [beta.md (active), helper.py (inactive)].
    await page.locator('.document-tabs[data-pane="right"] button[aria-label="Close helper.py"]').click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).waitFor({ state: 'detached' });
    // Left pane must STILL be focused, so opening gamma.md (Ctrl+Click) must open in the LEFT pane, leaving right pane on beta.md!
    assert.equal(await page.locator('.document-tabs[data-pane="left"].pane-unfocused').count(), 0);
    await page.getByRole('button', { name: 'gamma.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'gamma.md' }).waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'gamma.md' }).count(), 0);
    assert.equal(await page.locator('.note-panel[data-note-path="beta.md"]:not(.inactive)').count(), 1);
    // Re-open helper.py in right pane for step 7 and close gamma.md in left pane so step 8 can test deleting gamma.md cleanly.
    await page.locator('.document-tabs[data-pane="left"] button[aria-label="Close gamma.md"]').click();
    await page.locator('.pane-editor-slot[data-pane="right"] .cm-content').click();
    await page.getByRole('button', { name: 'helper.py', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).waitFor();

    // 6. Manual-save dirty tab transfer preserves unsaved content, cursor, scroll, and undo history without autosaving!
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).click();
    const betaEditor = page.locator('.note-panel[data-note-path="beta.md"] .cm-content');
    const betaScroller = page.locator('.note-panel[data-note-path="beta.md"] .cm-scroller');
    await betaEditor.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('DRAFT ');
    assert.ok((await betaEditor.innerText()).includes('DRAFT # Beta Heading'));
    assert.equal((await page.evaluate(() => window.saveCalls)).length, 0);
    // Scroll down and verify scrollTop survives pane transfer.
    await betaScroller.evaluate((el) => { el.scrollTop = 240; });
    const scrollBefore = await betaScroller.evaluate((el) => el.scrollTop);
    assert.ok(scrollBefore > 100, `Expected beta.md to scroll (${scrollBefore})`);

    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move to left pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'beta.md' }).waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).count(), 0);
    // Unsaved edits preserved, zero save calls!
    assert.ok((await betaEditor.innerText()).includes('DRAFT # Beta Heading'));
    assert.equal((await page.evaluate(() => window.saveCalls)).length, 0);
    // Scroll position preserved (not reset to 0)!
    const scrollAfter = await betaScroller.evaluate((el) => el.scrollTop);
    assert.ok(scrollAfter > 100, `Expected scrollTop to survive pane transfer (${scrollBefore} -> ${scrollAfter})`);
    // Cursor position preserved (typing inserts right after "DRAFT ") and undo history preserved!
    await page.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="beta.md"] .cm-content');
      if (content instanceof HTMLElement) content.focus();
    });
    await page.keyboard.type('!');
    assert.ok((await betaEditor.innerText()).includes('DRAFT !# Beta Heading'), 'Expected cursor to remain right after "DRAFT " after pane transfer');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    assert.ok(!(await betaEditor.innerText()).includes('DRAFT '), 'Expected Ctrl+Z to undo edits after pane transfer');

    // 7. Close split view merges tabs into single pane.
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Close split view', exact: true }).click();
    await separator.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'alpha.md' }).count(), 1);
    assert.equal(await page.locator('.document-tab-select', { hasText: 'beta.md' }).count(), 1);
    assert.equal(await page.locator('.document-tab-select', { hasText: 'helper.py' }).count(), 1);

    // 8. Re-open split with gamma.md, then delete gamma.md -> right pane empties and auto-collapses split view.
    await page.getByRole('button', { name: 'gamma.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tab-select', { hasText: 'gamma.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in split view', exact: true }).click();
    await separator.waitFor();
    await page.getByRole('button', { name: 'gamma.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await page.locator('.delete-prompt-dialog').getByRole('button', { name: 'Move to Recycle Bin' }).click();
    await separator.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'gamma.md' }).count(), 0);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless split view checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
