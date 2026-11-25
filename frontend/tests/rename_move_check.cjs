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
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    await page.addInitScript(() => {
      const state = new EventTarget();
      const longBody = Array.from({ length: 40 }, (_, i) => `Line ${String(i + 1).padStart(2, '0')} filler text`).join('\n');
      const files = new Map([
        ['outside.md', { content: `[Inside](docs/inside.md)\n\n${longBody}\n`, version: '1', has_bom: false }],
        ['docs/inside.md', { content: `[Outside](../outside.md)\n[Sibling](sibling.md)\n`, version: '1', has_bom: false }],
        ['docs/sibling.md', { content: `[Back](inside.md)\n[Root](../outside.md)\n`, version: '1', has_bom: false }],
        ['docs/notes.txt', { content: 'def greet():\n    return 1\n', version: '1', has_bom: false }],
        ['keep/stay.md', { content: '# Stay\n', version: '1', has_bom: false }],
      ]);
      const folders = new Set(['', 'docs', 'keep']);
      const visibleDirs = new Set(['']);
      let revision = 1;
      const listDir = (dir) => {
        const items = [];
        const prefix = dir ? `${dir}/` : '';
        const seenDirs = new Set();
        for (const f of folders) {
          if (!f || f === dir) continue;
          if (!f.startsWith(prefix)) continue;
          const rest = f.slice(prefix.length);
          const name = rest.split('/')[0];
          if (!rest.includes('/') && !seenDirs.has(name)) {
            seenDirs.add(name);
            items.push({ name, is_directory: true, modified_time: null });
          }
        }
        for (const p of files.keys()) {
          if (!p.startsWith(prefix)) continue;
          const rest = p.slice(prefix.length);
          if (!rest.includes('/')) items.push({ name: rest, is_directory: false, modified_time: null });
        }
        items.sort((a, b) => Number(b.is_directory) - Number(a.is_directory) || a.name.localeCompare(b.name));
        return items;
      };
      const snap = () => ({
        workspace_id: 'w',
        revision: revision++,
        watcher_error: null,
        directories: [...visibleDirs].filter((d) => folders.has(d)).map((dir) => ({
          workspace_id: 'w',
          path: dir,
          items: listDir(dir),
          loading: false,
          stale: false,
          error: null,
        })),
      });
      const rebase = (p, src, dst) => (p === src || p.startsWith(`${src}/`) ? `${dst}${p.slice(src.length)}` : p);
      window.failNextSave = false;
      window.failNextPlan = false;
      window.failNextMove = false;
      window.partialFailurePath = null;
      window.commitCalls = [];
      window.openFilesCalls = [];
      window.appearance = {
        theme: 'warm-charcoal', surface_mode: 'seamless', page_width: '96ch',
        fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
        font_sizes: { ui: 14, body: 16, monospace: 14 },
        font_weights: { ui: 400, body: 400, monospace: 400 },
        theme_overrides: {}, custom_themes: {},
        file_icons: { set: 'minimal', extensions: {} },
      };
      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: ['test'], blocked_extensions: [],
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
            automatic_link_update: true, appearance: window.appearance, new_notes_folder: '.',
          }),
          open_workspace: async () => snap(),
          get_tree: async () => snap(),
          refresh_tree: async () => snap(),
          set_directory_visible: async (_id, dir, visible) => {
            if (visible) visibleDirs.add(dir);
            else visibleDirs.delete(dir);
            return snap();
          },
          set_open_files: async (_id, paths) => { window.openFilesCalls.push([...paths]); },
          list_plan_notes: async () => {
            if (window.failNextPlan) { window.failNextPlan = false; throw Error('plan failed'); }
            return [...files.keys()].filter((p) => p.toLowerCase().endsWith('.md'));
          },
          read_plan_notes: async (_id, paths, start, _maxBytes, maxNotes) => {
            const slice = paths.slice(start, start + maxNotes);
            return {
              notes: slice.map((p) => ({ path: p, ...files.get(p) })),
              next_index: start + slice.length,
            };
          },
          plan_link_targets_batch: async (_id, source, destination, notes) => {
            const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
            const joinRel = (base, rel) => {
              const stack = base ? base.split('/') : [];
              for (const part of rel.split('/')) {
                if (!part || part === '.') continue;
                if (part === '..') stack.pop();
                else stack.push(part);
              }
              return stack.join('/');
            };
            const relFrom = (fromDir, toPath) => {
              const a = fromDir ? fromDir.split('/') : [];
              const b = toPath.split('/');
              let i = 0;
              while (i < a.length && i < b.length - 1 && a[i] === b[i]) i += 1;
              return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
            };
            return notes.map(({ path: notePath, targets }) => {
              const oldDir = dirOf(notePath);
              const newNotePath = rebase(notePath, source, destination);
              const newDir = dirOf(newNotePath);
              return targets.map((target) => {
                const resolved = joinRel(oldDir, target);
                const movedTarget = rebase(resolved, source, destination);
                const next = relFrom(newDir, movedTarget);
                return next === target ? null : next;
              });
            });
          },
          read_note: async (_id, p) => {
            const entry = files.get(p);
            if (!entry) throw Error(`missing: ${p}`);
            return { path: p, ...entry };
          },
          save_note: async (_id, p, content, expected, hasBom = false) => {
            if (window.failNextSave) { window.failNextSave = false; throw Error('save failed'); }
            const entry = files.get(p);
            if (!entry || entry.version !== expected) throw Error('conflict');
            entry.content = content;
            entry.has_bom = hasBom;
            entry.version = String(Number(entry.version) + 1);
            return { path: p, ...entry };
          },
          read_text_file: async (_id, p) => {
            const entry = files.get(p);
            if (!entry) throw Error(`missing: ${p}`);
            return { ok: true, path: p, ...entry, size_bytes: entry.content.length };
          },
          save_text_file: async (_id, p, content, expected, hasBom = false) => {
            if (window.failNextSave) { window.failNextSave = false; throw Error('save failed'); }
            const entry = files.get(p);
            if (!entry || entry.version !== expected) throw Error('conflict');
            entry.content = content;
            entry.has_bom = hasBom;
            entry.version = String(Number(entry.version) + 1);
            return { path: p, ...entry };
          },
          commit_move: async (_id, source, destination, _snapshots, rewrites) => {
            window.commitCalls.push({ source, destination, rewrites: rewrites.map((r) => ({ path: r.path, content: r.content })) });
            if (window.failNextMove) { window.failNextMove = false; throw Error('move failed'); }
            const isDir = folders.has(source);
            const nextFiles = new Map();
            for (const [p, entry] of files.entries()) nextFiles.set(rebase(p, source, destination), entry);
            files.clear();
            for (const [p, entry] of nextFiles.entries()) files.set(p, entry);
            if (isDir) {
              const nextFolders = new Set();
              for (const f of folders) nextFolders.add(rebase(f, source, destination));
              const parts = destination.split('/');
              let acc = '';
              for (const part of parts) { acc = acc ? `${acc}/${part}` : part; nextFolders.add(acc); }
              folders.clear();
              for (const f of nextFolders) folders.add(f);
            } else {
              const parts = destination.split('/');
              parts.pop();
              let acc = '';
              for (const part of parts) { acc = acc ? `${acc}/${part}` : part; folders.add(acc); }
            }
            const updated = [];
            const failures = [];
            for (const rw of rewrites) {
              const newPath = rebase(rw.path, source, destination);
              if (window.partialFailurePath && newPath === window.partialFailurePath) {
                failures.push({ path: newPath, error: 'Note changed on disk' });
                continue;
              }
              const entry = files.get(newPath);
              if (entry) {
                entry.content = rw.content;
                entry.version = String(Number(entry.version) + 1);
                updated.push(newPath);
              }
            }
            window.partialFailurePath = null;
            return { destination, updated, failures };
          },
          media_url: async () => 'http://127.0.0.1:12345/image',
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'outside.md', exact: true }).waitFor();

    const menu = page.locator('.context-menu[role="menu"]');

    // Expand unrelated 'keep' folder and 'docs' folder.
    await page.getByRole('button', { name: 'keep', exact: true }).click();
    await page.getByRole('button', { name: 'stay.md', exact: true }).waitFor();
    await page.getByRole('button', { name: 'docs', exact: true }).click();
    await page.getByRole('button', { name: 'inside.md', exact: true }).waitFor();

    // Open outside.md, docs/inside.md, and docs/notes.txt in tabs.
    await page.getByRole('button', { name: 'outside.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="outside.md"] .cm-content').waitFor();
    await page.getByRole('button', { name: 'inside.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.note-panel[data-note-path="docs/inside.md"] .cm-content').waitFor();
    await page.getByRole('button', { name: 'notes.txt', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.text-editor-panel[data-note-path="docs/notes.txt"] .cm-content').waitFor();

    // Scroll outside.md down and check it's preserved after moving docs/ -> archive/docs.
    await page.locator('.document-tab-select', { hasText: 'outside.md' }).click();
    await page.locator('.note-panel[data-note-path="outside.md"] .cm-scroller').evaluate((el) => { el.scrollTop = 180; });
    const scrollBefore = await page.locator('.note-panel[data-note-path="outside.md"] .cm-scroller').evaluate((el) => el.scrollTop);
    assert.ok(scrollBefore > 100);

    // 1. Dirty Markdown note + Cancel aborts move cleanly with tabs untouched.
    await page.locator('.note-panel[data-note-path="outside.md"] .cm-content').click();
    await page.keyboard.type('DRAFT ');
    page.once('dialog', (dialog) => dialog.accept('archive/docs'));
    await page.getByRole('button', { name: 'docs', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move...', exact: true }).click();
    await page.locator('.move-prompt-dialog').waitFor();
    assert.ok((await page.locator('.move-prompt-dialog .bulk-close-list').innerText()).includes('outside.md'));
    await page.locator('.move-prompt-dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.locator('.move-prompt-dialog').waitFor({ state: 'detached' });
    assert.equal((await page.evaluate(() => window.commitCalls)).length, 0);
    assert.equal(await page.locator('.document-tab').count(), 3);

    // 2. Dirty text file inside moved folder also appears in prompt; save failure keeps tabs and content intact.
    await page.locator('.document-tab-select', { hasText: 'notes.txt' }).click();
    await page.locator('.text-editor-panel[data-note-path="docs/notes.txt"] .cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nx = 2');
    await page.locator('.document-tab-select', { hasText: 'outside.md' }).click();

    await page.evaluate(() => { window.failNextSave = true; });
    page.once('dialog', (dialog) => dialog.accept('archive/docs'));
    await page.getByRole('button', { name: 'docs', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move...', exact: true }).click();
    await page.locator('.move-prompt-dialog').waitFor();
    const promptList = await page.locator('.move-prompt-dialog .bulk-close-list').innerText();
    assert.ok(promptList.includes('outside.md') && promptList.includes('docs/notes.txt'));
    await page.locator('.move-prompt-dialog').getByRole('button', { name: 'Save and continue' }).click();
    await page.locator('.workspace-message[role="alert"]').filter({ hasText: 'Could not save before moving' }).waitFor();
    assert.equal((await page.evaluate(() => window.commitCalls)).length, 0);
    assert.equal(await page.locator('.document-tab').count(), 3);

    // 3. Plan failure keeps all tabs open after Save and continue succeeds.
    await page.evaluate(() => { window.failNextPlan = true; });
    page.once('dialog', (dialog) => dialog.accept('archive/docs'));
    await page.getByRole('button', { name: 'docs', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move...', exact: true }).click();
    await page.locator('.move-prompt-dialog').waitFor();
    await page.locator('.move-prompt-dialog').getByRole('button', { name: 'Save and continue' }).click();
    await page.locator('.workspace-message[role="alert"]').filter({ hasText: 'Could not complete the move' }).waitFor();
    assert.equal(await page.locator('.document-tab').count(), 3);

    // 4. Successful folder move (docs -> archive/docs) with partial failure reporting, in-place tab update, link rewrite, preserved unrelated folder & scroll!
    await page.evaluate(() => { window.partialFailurePath = 'archive/docs/sibling.md'; });
    await page.locator('.note-panel[data-note-path="outside.md"] .cm-scroller').evaluate((el) => { el.scrollTop = 180; });
    page.once('dialog', (dialog) => dialog.accept('archive/docs'));
    await page.getByRole('button', { name: 'docs', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move...', exact: true }).click();
    await page.locator('.workspace-message').filter({ hasText: 'archive/docs/sibling.md: Note changed on disk' }).waitFor();

    // All 3 tabs stayed open, active tab is still outside.md, moved tabs updated paths in place!
    assert.equal(await page.locator('.document-tab').count(), 3);
    assert.equal(await page.locator('.document-tab.active .document-tab-title').innerText(), 'outside.md');
    await page.locator('.note-panel[data-note-path="archive/docs/inside.md"]').waitFor({ state: 'attached' });
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.txt"]').waitFor({ state: 'attached' });
    // Scroll position is preserved on outside.md, and line 1 has the updated Markdown link!
    const scrollAfter = await page.locator('.note-panel[data-note-path="outside.md"] .cm-scroller').evaluate((el) => el.scrollTop);
    assert.ok(Math.abs(scrollAfter - 180) <= 5, `Expected scroll preserved near 180, got ${scrollAfter}`);
    await page.locator('.note-panel[data-note-path="outside.md"] .cm-scroller').evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(50);
    assert.ok((await page.locator('.note-panel[data-note-path="outside.md"] .cm-content').innerText()).includes('(archive/docs/inside.md)'));
    await page.locator('.document-tab-select', { hasText: 'inside.md' }).click();
    assert.ok((await page.locator('.note-panel[data-note-path="archive/docs/inside.md"] .cm-content').innerText()).includes('(../../outside.md)'));
    // Unrelated 'keep' folder stayed expanded!
    assert.equal(await page.getByRole('button', { name: 'stay.md', exact: true }).isVisible(), true);

    // 5. Text editor '...' menu Rename changes .txt -> .py (updates language highlighting), and blocks .py -> .md!
    await page.locator('.document-tab-select', { hasText: 'notes.txt' }).click();
    page.once('dialog', (dialog) => dialog.accept('notes.py'));
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.txt"] .note-more-menu > summary').click();
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.txt"] .note-more-content').getByRole('button', { name: 'Rename', exact: true }).click();
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.py"]').waitFor();
    assert.equal(await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.py"] .text-editor-lang').innerText(), 'Python');

    // Attempt .py -> .md and .py -> .pdf are both rejected cleanly without closing tab.
    page.once('dialog', (dialog) => dialog.accept('notes.md'));
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.py"] .note-more-menu > summary').click();
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.py"] .note-more-content').getByRole('button', { name: 'Rename', exact: true }).click();
    await page.locator('.workspace-message').filter({ hasText: 'cannot be renamed to .md' }).waitFor();
    page.once('dialog', (dialog) => dialog.accept('notes.pdf'));
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.py"] .note-more-menu > summary').click();
    await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.py"] .note-more-content').getByRole('button', { name: 'Rename', exact: true }).click();
    await page.locator('.workspace-message').filter({ hasText: 'text and external file types' }).waitFor();
    assert.equal(await page.locator('.text-editor-panel[data-note-path="archive/docs/notes.py"]').count(), 1);

    // 6. Rename via tab context menu rejects path separators, and works for a valid filename!
    page.once('dialog', (dialog) => dialog.accept('bad/name.md'));
    await page.locator('.document-tab-select', { hasText: 'outside.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    await page.locator('.workspace-message').filter({ hasText: 'path separators' }).waitFor();

    page.once('dialog', (dialog) => dialog.accept('home.md'));
    await page.locator('.document-tab-select', { hasText: 'outside.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    await page.locator('.note-panel[data-note-path="home.md"]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'home.md' }).count(), 1);

    assert.deepEqual(pageErrors, []);
    console.log('headless rename and move checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})();
