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
      const notes = new Map([
        ['a.md', { content: '# Note A\n', version: '1', has_bom: false }],
        ['but.md', { content: '# But\n', version: '1', has_bom: false }],
        ['docs/b.md', { content: '# Note B\n', version: '1', has_bom: false }],
        ['keep.md', { content: '# Keep\n', version: '1', has_bom: false }],
      ]);
      const dirs = new Map([
        ['', [
          { name: 'docs', is_directory: true, modified_time: null },
          { name: 'a.md', is_directory: false, modified_time: null },
          { name: 'but.md', is_directory: false, modified_time: null },
          { name: 'keep.md', is_directory: false, modified_time: null },
        ]],
        ['docs', [
          { name: 'b.md', is_directory: false, modified_time: null },
        ]],
      ]);
      const visibleDirs = new Set(['']);
      let revision = 1;
      let deletionMode = sessionStorage.getItem('mockDeletionMode') || 'recycle_bin';
      let nextDeleteWarning = null;
      let failNextDelete = false;
      window.deletedCalls = [];
      window.setDeletionModeCalls = [];
      window.setMockDeletionMode = (mode) => {
        deletionMode = mode;
        sessionStorage.setItem('mockDeletionMode', mode);
      };
      window.setNextDeleteWarning = (warning) => { nextDeleteWarning = warning; };
      window.failNextDeleteCall = () => { failNextDelete = true; };

      const snap = () => ({
        workspace_id: 'w',
        revision: revision++,
        watcher_error: null,
        directories: [...visibleDirs].map((dir) => ({
          workspace_id: 'w',
          path: dir,
          items: [...(dirs.get(dir) ?? [])],
          loading: false,
          stale: false,
          error: null,
        })),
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
            new_notes_folder: 'docs',
            deletion_mode: deletionMode,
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
          set_deletion_mode: async (_id, mode) => {
            deletionMode = mode;
            window.setDeletionModeCalls.push(mode);
          },
          open_workspace: async () => snap(),
          get_tree: async () => snap(),
          refresh_tree: async () => snap(),
          set_directory_visible: async (_id, dir, visible) => {
            if (visible) visibleDirs.add(dir);
            else visibleDirs.delete(dir);
            return snap();
          },
          set_open_files: async () => {},
          read_note: async (_id, p) => {
            const entry = notes.get(p);
            if (!entry) throw Error(`Missing: ${p}`);
            return { path: p, ...entry };
          },
          delete_entry: async (_id, target, expectedMode) => {
            if (failNextDelete) {
              failNextDelete = false;
              throw Error('Permission denied');
            }
            if (expectedMode !== deletionMode) {
              throw Error('Deletion mode changed before deleting.');
            }
            window.deletedCalls.push({ target, mode: deletionMode, expectedMode });
            const isDirectory = dirs.has(target);
            const slash = target.lastIndexOf('/');
            const parent = slash >= 0 ? target.slice(0, slash) : '';
            const name = slash >= 0 ? target.slice(slash + 1) : target;
            dirs.set(parent, (dirs.get(parent) ?? []).filter((item) => item.name !== name));
            if (isDirectory) {
              dirs.delete(target);
              visibleDirs.delete(target);
              for (const key of [...notes.keys()]) {
                if (key.startsWith(`${target}/`)) notes.delete(key);
              }
            } else {
              notes.delete(target);
            }
            const warning = nextDeleteWarning;
            nextDeleteWarning = null;
            return { path: target, is_directory: isDirectory, mode: deletionMode, warning };
          },
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'a.md', exact: true }).waitFor();

    // 1. Delete key inside editor must NOT trigger file deletion.
    await page.getByRole('button', { name: 'a.md', exact: true }).click();
    const panelA = page.locator('.note-panel[data-note-path="a.md"]:not(.inactive)');
    await panelA.waitFor();
    await panelA.locator('.cm-content').click();
    await page.keyboard.type(' unsaved');
    await page.keyboard.press('Delete');
    assert.equal(await page.locator('.delete-prompt-dialog').count(), 0);

    // 2. Delete key on focused tree row for dirty file focuses Cancel, traps Tab, and Escape closes & restores focus.
    const rowA = page.getByRole('button', { name: 'a.md', exact: true });
    await rowA.focus();
    await page.keyboard.press('Delete');
    const dialog = page.locator('.delete-prompt-dialog');
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes('a.md'));
    assert.ok((await dialog.innerText()).includes('Discard changes and delete'));
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Cancel');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Discard changes and delete');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Cancel');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'a.md');
    assert.equal(await page.locator('.document-tab-select', { hasText: 'a.md' }).count(), 1);

    // 3. Failed delete keeps tab open and shows error.
    await page.evaluate(() => window.failNextDeleteCall());
    await rowA.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await dialog.waitFor();
    await dialog.getByRole('button', { name: 'Discard changes and delete' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'a.md' }).count(), 1);
    assert.ok((await page.locator('.workspace-message').innerText()).includes('Could not delete'));
    assert.equal(await page.locator('.workspace-message.error').count(), 1);

    // 4. Confirmed delete closes dirty tab and removes item from tree.
    await rowA.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await dialog.waitFor();
    await dialog.getByRole('button', { name: 'Discard changes and delete' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'a.md' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'a.md', exact: true }).count(), 0);
    assert.ok((await page.locator('.workspace-message').innerText()).includes('Moved "a.md" to Recycle Bin.'));
    assert.equal(await page.locator('.workspace-message.warning, .workspace-message.error').count(), 0);
    await page.locator('.workspace-message').waitFor({ state: 'hidden', timeout: 7000 });

    // 4b. Filenames containing "but" must not misclassify an info notice as warning/error.
    await page.getByRole('button', { name: 'but.md', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await dialog.waitFor();
    await dialog.getByRole('button', { name: 'Move to Recycle Bin' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.ok((await page.locator('.workspace-message').innerText()).includes('Moved "but.md" to Recycle Bin.'));
    assert.equal(await page.locator('.workspace-message.warning, .workspace-message.error').count(), 0);
    await page.getByRole('button', { name: 'Dismiss notification' }).click();
    assert.equal(await page.locator('.workspace-message').count(), 0);

    // 5. Switch Deletion mode to Permanently delete in Settings and delete folder with open nested file + partial warning.
    await page.getByRole('button', { name: 'docs', exact: true }).click();
    await page.getByRole('button', { name: 'b.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="docs/b.md"]:not(.inactive)').waitFor();
    await page.locator('.settings-menu > summary').click();
    await page.getByRole('button', { name: 'Open Settings' }).click();
    await page.locator('summary[aria-label="Deletion mode"]').click();
    await page.getByRole('button', { name: 'Permanently delete', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.setDeletionModeCalls), ['permanent']);

    await page.evaluate(() => window.setNextDeleteWarning('Deleted, but the default new notes folder setting could not be updated.'));
    await page.getByRole('button', { name: 'docs', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes('Permanently delete folder?'));
    await dialog.getByRole('button', { name: 'Delete permanently' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'b.md' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'docs', exact: true }).count(), 0);
    assert.ok((await page.locator('.workspace-message').innerText()).includes('default new notes folder'));

    // 6. Unsupported custom_folder mode blocks deletion without opening confirmation dialog.
    await page.evaluate(() => window.setMockDeletionMode('custom_folder'));
    await page.reload();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'keep.md', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    assert.equal(await dialog.count(), 0);
    assert.ok((await page.locator('.workspace-message').innerText()).includes('not supported yet'));

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless delete checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
