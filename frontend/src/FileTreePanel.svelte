<script module lang="ts">
  export type SortMode = 'alphabetic' | 'alphabetic_desc' | 'modified' | 'modified_asc' | 'created' | 'created_asc'
  export type FileTreeItem = { name: string; is_directory: boolean; modified_time: number | null; created_time?: number | null }
  export type DirectorySnapshot = {
    workspace_id: string
    path: string
    items: FileTreeItem[] | null
    loading: boolean
    stale: boolean
    error: string | null
  }
  export type TreeContextTarget =
    | { kind: 'file'; path: string }
    | { kind: 'folder'; path: string }
    | { kind: 'empty' }
</script>

<script lang="ts">
  import { onDestroy, tick, untrack, type Snippet } from 'svelte'
  import Icon from './Icon.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import PanelResizeHandle from './PanelResizeHandle.svelte'
  import { isKnownExternalFile, isMarkdownPath } from './fileActions'
  import type { FileIconId } from './fileIcons'

  type TreeRow =
    | { kind: 'item'; path: string; item: FileTreeItem; depth: number }
    | { kind: 'status'; path: string; message: string; depth: number; error: boolean }

  const sortGroups: { mode: SortMode; label: string }[][] = [
    [
      { mode: 'alphabetic', label: 'File name (A to Z)' },
      { mode: 'alphabetic_desc', label: 'File name (Z to A)' },
    ],
    [
      { mode: 'modified', label: 'Modified time (new to old)' },
      { mode: 'modified_asc', label: 'Modified time (old to new)' },
    ],
    [
      { mode: 'created', label: 'Created time (new to old)' },
      { mode: 'created_asc', label: 'Created time (old to new)' },
    ],
  ]

  let {
    open,
    width,
    workspaceId,
    loadingWorkspace,
    directories,
    expandedFolders,
    sortMode,
    activeFileKey,
    watcherError,
    creating,
    moving,
    fileIconFor,
    normalizePathKey,
    onResize,
    onOpenFile,
    onToggleFolder,
    onRevealFolder,
    onChangeSort,
    onRefresh,
    onCreateEntry,
    onDeleteEntry,
    onContextMenu,
    footer,
  }: {
    open: boolean
    width: number
    workspaceId: string | null
    loadingWorkspace: boolean
    directories: Record<string, DirectorySnapshot>
    expandedFolders: string[]
    sortMode: SortMode
    activeFileKey: string | null
    watcherError: string | null
    creating: boolean
    moving: boolean
    fileIconFor: (name: string) => FileIconId
    normalizePathKey: (path: string) => string
    onResize: (width: number) => void
    onOpenFile: (path: string, newTab: boolean) => void | Promise<void>
    onToggleFolder: (path: string) => void | Promise<void>
    onRevealFolder: (path: string) => Promise<boolean>
    onChangeSort: (mode: SortMode) => void | Promise<void>
    onRefresh: (path: string | null) => void | Promise<void>
    onCreateEntry: (kind: 'note' | 'folder') => void | Promise<void>
    onDeleteEntry: (path: string, isDirectory: boolean) => void | Promise<void>
    onContextMenu: (target: TreeContextTarget, x: number, y: number, trigger: HTMLElement) => void
    footer?: Snippet
  } = $props()

  const rowHeight = 28
  const overscan = 8
  const refreshIndicatorDelay = 400

  let sortMenuOpen = $state(false)
  let treeQuery = $state('')
  let searchResults = $state<{ path: string; is_directory: boolean }[]>([])
  let searchStatus = $state('')
  let searchToken = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let scrollTop = $state(0)
  let viewportHeight = $state(0)
  let viewport: HTMLDivElement | undefined = $state()
  let showWorkspaceLoading = $state(false)
  let delayedRefreshes = $state<string[]>([])
  const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()

  let rootDirectory = $derived(directories[''])
  let expandedSet = $derived(new Set(expandedFolders))
  let workspaceLoadingPending = $derived(loadingWorkspace || Boolean(rootDirectory?.loading && rootDirectory.items === null))
  let visibleTree = $derived(buildVisibleTree())
  let startRow = $derived(Math.max(0, Math.min(visibleTree.length, Math.floor(scrollTop / rowHeight) - overscan)))
  let endRow = $derived(Math.min(visibleTree.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan))
  let renderedRows = $derived(visibleTree.slice(startRow, endRow))

  function clearRefreshTimers() {
    for (const timer of refreshTimers.values()) clearTimeout(timer)
    refreshTimers.clear()
  }

  onDestroy(() => {
    clearTimeout(searchTimer)
    clearRefreshTimers()
  })

  // Reset panel-local scroll, search, and delayed refresh timers only when the active workspace actually changes.
  let lastWorkspaceId = untrack(() => workspaceId)
  $effect(() => {
    const nextWorkspaceId = workspaceId
    if (nextWorkspaceId === lastWorkspaceId) return
    lastWorkspaceId = nextWorkspaceId
    untrack(() => {
      clearTimeout(searchTimer)
      searchToken += 1
      treeQuery = ''
      searchResults = []
      searchStatus = ''
      sortMenuOpen = false
      scrollTop = 0
      if (viewport) viewport.scrollTop = 0
      clearRefreshTimers()
      delayedRefreshes = []
    })
  })

  $effect(() => {
    if (!workspaceLoadingPending) { showWorkspaceLoading = false; return }
    const timer = setTimeout(() => { showWorkspaceLoading = true }, refreshIndicatorDelay)
    return () => clearTimeout(timer)
  })

  $effect(() => {
    const currentViewport = viewport
    if (open && currentViewport && currentViewport.scrollTop !== scrollTop) {
      currentViewport.scrollTop = scrollTop
    }
  })

  $effect(() => {
    const refreshing = new Set(Object.values(directories)
      .filter((directory) => directory.items !== null && !directory.error && (directory.loading || directory.stale))
      .map((directory) => directory.path))
    for (const [path, timer] of refreshTimers) {
      if (!refreshing.has(path)) {
        clearTimeout(timer)
        refreshTimers.delete(path)
      }
    }
    const finished = delayedRefreshes.filter((path) => !refreshing.has(path))
    if (finished.length) delayedRefreshes = delayedRefreshes.filter((path) => refreshing.has(path))
    for (const path of refreshing) {
      if (refreshTimers.has(path) || delayedRefreshes.includes(path)) continue
      refreshTimers.set(path, setTimeout(() => {
        refreshTimers.delete(path)
        delayedRefreshes = [...delayedRefreshes, path]
      }, refreshIndicatorDelay))
    }
  })

  function buildVisibleTree(): TreeRow[] {
    const rows: TreeRow[] = []
    function addChildren(parent: string, depth: number) {
      for (const item of directories[parent]?.items ?? []) {
        const path = parent ? `${parent}/${item.name}` : item.name
        rows.push({ kind: 'item', path, item, depth })
        if (!item.is_directory || !expandedSet.has(path)) continue
        const dir = directories[path]
        if (dir?.items) addChildren(path, depth + 1)
        if (dir?.error) rows.push({ kind: 'status', path, message: `Refresh failed: ${dir.error}`, depth: depth + 1, error: true })
        else if ((!dir || dir.loading || dir.stale) && (!dir?.items || delayedRefreshes.includes(path))) rows.push({ kind: 'status', path, message: dir?.items ? 'Refreshing...' : 'Loading...', depth: depth + 1, error: false })
      }
    }
    addChildren('', 0)
    return rows
  }

  function searchFiles() {
    clearTimeout(searchTimer)
    const token = ++searchToken
    const id = workspaceId
    const query = treeQuery.trim()
    searchResults = []
    searchStatus = query ? 'Searching...' : ''
    if (!id || !query) return
    searchTimer = setTimeout(async () => {
      try {
        const result = await window.pywebview?.api?.search_workspace(id, query)
        if (!result || token !== searchToken || id !== workspaceId) return
        searchResults = result.items
        searchStatus = result.error
          ? 'Some folders could not be searched.'
          : result.truncated
            ? 'Showing the first 500 results.'
            : result.items.length ? '' : 'No matches.'
      } catch (error) {
        if (token === searchToken && id === workspaceId) searchStatus = 'Search failed.'
        console.error(error)
      }
    }, 250)
  }

  async function openSearchResult(path: string, isDirectory: boolean, newTab = false) {
    if (!isDirectory) {
      await onOpenFile(path, newTab)
      return
    }
    const id = workspaceId
    const token = searchToken
    if (!id) return
    const revealed = await onRevealFolder(path)
    if (token !== searchToken || id !== workspaceId) return
    if (revealed) {
      treeQuery = ''
      searchFiles()
    } else {
      searchStatus = 'Could not open the folder.'
    }
  }

  function keyboardContextCoords(el: HTMLElement): { x: number; y: number } {
    const rect = el.getBoundingClientRect()
    return { x: Math.round(rect.left + Math.min(rect.width / 2, 48)), y: Math.round(rect.bottom + 2) }
  }

  function isContextMenuShortcut(event: KeyboardEvent): boolean {
    return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
  }

  function openMouseContext(event: MouseEvent, target: TreeContextTarget) {
    if (target.kind === 'empty' && !workspaceId) return
    event.preventDefault()
    if (target.kind !== 'empty') event.stopPropagation()
    onContextMenu(target, event.clientX, event.clientY, event.currentTarget as HTMLElement)
  }

  function openKeyboardContext(event: KeyboardEvent, target: TreeContextTarget): boolean {
    if (!isContextMenuShortcut(event)) return false
    if (target.kind === 'empty' && !workspaceId) return false
    event.preventDefault()
    event.stopPropagation()
    const el = event.currentTarget as HTMLElement
    const { x, y } = keyboardContextCoords(el)
    onContextMenu(target, x, y, el)
    return true
  }

  function handleEntryShortcut(event: KeyboardEvent, target: TreeContextTarget): boolean {
    if (openKeyboardContext(event, target)) return true
    if (
      target.kind !== 'empty'
      && event.key === 'Delete'
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
      && !event.shiftKey
      && !moving
    ) {
      event.preventDefault()
      event.stopPropagation()
      void onDeleteEntry(target.path, target.kind === 'folder')
      return true
    }
    return false
  }

  async function handleTreeKeydown(event: KeyboardEvent) {
    if (event.key !== 'Tab' || !(event.target instanceof HTMLButtonElement) || !viewport) return
    const entry = event.target.closest<HTMLElement>('[data-row-index]')
    if (!entry) return
    const buttons = Array.from(entry.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const position = buttons.indexOf(event.target)
    if ((!event.shiftKey && position < buttons.length - 1) || (event.shiftKey && position > 0)) return
    const current = Number(entry.dataset.rowIndex)
    const direction = event.shiftKey ? -1 : 1
    let next = current + direction
    while (next >= 0 && next < visibleTree.length) {
      const row = visibleTree[next]
      if (row.kind === 'item' || (row.kind === 'status' && row.error)) break
      next += direction
    }
    if (next < 0 || next >= visibleTree.length) return
    event.preventDefault()
    const top = next * rowHeight
    if (top < viewport.scrollTop || top + rowHeight > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = Math.max(0, top - viewport.clientHeight / 2)
      scrollTop = viewport.scrollTop
    }
    await tick()
    if (!viewport) return
    const nextButtons = viewport.querySelectorAll<HTMLButtonElement>(`[data-row-index="${next}"] button`)
    nextButtons[event.shiftKey ? nextButtons.length - 1 : 0]?.focus()
  }

  function handleTreeScroll(event: Event) {
    if (!(event.currentTarget instanceof HTMLDivElement)) return
    const element = event.currentTarget
    scrollTop = element.scrollTop
    const focusedRow = document.activeElement?.closest<HTMLElement>('[data-row-index]')
    if (!focusedRow || !element.contains(focusedRow)) return
    const index = Number(focusedRow.dataset.rowIndex)
    const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
    const last = Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan
    if (index < first || index >= last) element.focus({ preventScroll: true })
  }

  function selectSort(mode: SortMode) {
    sortMenuOpen = false
    void onChangeSort(mode)
  }
</script>

{#if open}
  <aside class="file-tree" aria-label="Workspace file tree" inert={moving}>
    <div class="tree-heading">
      <h2>Files</h2>
      <div class="tree-actions">
        <details class="sort-control" bind:open={sortMenuOpen}>
          <summary aria-label="Sort files" aria-disabled={!workspaceId} title="Sort files" onclick={(event) => { if (!workspaceId) event.preventDefault() }}><Icon name="sort" /></summary>
          <PopupMenu class="sort-menu" label="Sort files">
            {#each sortGroups as group, index}
              {#if index > 0}<div class="popup-menu-divider"></div>{/if}
              {#each group as option}
                <button class="popup-menu-item" aria-pressed={sortMode === option.mode} onclick={() => selectSort(option.mode)}>{option.label}{#if sortMode === option.mode}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
              {/each}
            {/each}
          </PopupMenu>
        </details>
        <button class="icon-button" onclick={() => onRefresh(null)} disabled={!workspaceId} aria-label="Refresh file tree" title="Refresh file tree"><Icon name="refresh" /></button>
        <button class="icon-button" disabled={!workspaceId || creating} onclick={() => onCreateEntry('note')} aria-label="New note" title="New note"><Icon name="file-plus" /></button>
        <button class="icon-button" disabled={!workspaceId || creating} onclick={() => onCreateEntry('folder')} aria-label="New folder" title="New folder"><Icon name="folder-plus" /></button>
      </div>
    </div>
    {#if workspaceId}
      <input class="file-search" type="search" aria-label="Search files" placeholder="Search files..." bind:value={treeQuery} oninput={(event) => { treeQuery = event.currentTarget.value; searchFiles() }} />
      {#if treeQuery.trim()}
        <div class="tree-viewport search-results">
          {#if searchStatus}<p class="tree-status-message" role="status">{searchStatus}</p>{/if}
          {#each searchResults as result (result.path)}
            <button
              class="search-result"
              title={result.path}
              onclick={(event) => openSearchResult(result.path, result.is_directory, event.ctrlKey || event.metaKey)}
              onmousedown={(event) => { if (event.button === 1 && !result.is_directory && !isKnownExternalFile(result.path)) event.preventDefault() }}
              onauxclick={(event) => { if (event.button === 1 && !result.is_directory && !isKnownExternalFile(result.path)) { event.preventDefault(); void onOpenFile(result.path, true) } }}
              oncontextmenu={(event) => openMouseContext(event, result.is_directory ? { kind: 'folder', path: result.path } : { kind: 'file', path: result.path })}
              onkeydown={(event) => handleEntryShortcut(event, result.is_directory ? { kind: 'folder', path: result.path } : { kind: 'file', path: result.path })}
            ><Icon name={result.is_directory ? 'chevron-right' : fileIconFor(result.path)} class={result.is_directory ? '' : `file-icon-${fileIconFor(result.path)}`} /><span>{result.path}</span></button>
          {/each}
        </div>
      {:else}
        {#if watcherError}<p class="tree-alert" role="alert">File watcher: {watcherError}. Refresh manually.</p>{/if}
        {#if rootDirectory?.error}<p class="tree-alert" role="alert">{rootDirectory.error} <button class="text-button" onclick={() => onRefresh('')}>Retry</button></p>{/if}
        {#if rootDirectory?.loading && (rootDirectory.items ? delayedRefreshes.includes('') : showWorkspaceLoading)}<p class="tree-status-message" aria-live="polite">{rootDirectory.items ? 'Refreshing...' : 'Loading workspace...'}</p>{/if}
        {#if rootDirectory?.items?.length === 0 && !rootDirectory.loading}<p class="tree-status-message">This workspace is empty.</p>{/if}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="tree-viewport"
          bind:this={viewport}
          bind:clientHeight={viewportHeight}
          tabindex="-1"
          aria-label="Scrollable file tree"
          onscroll={handleTreeScroll}
          oncontextmenu={(event) => openMouseContext(event, { kind: 'empty' })}
          onkeydown={(event) => { if (event.target === event.currentTarget) openKeyboardContext(event, { kind: 'empty' }) }}
        >
          <ul class="tree-list">
            <li aria-hidden="true" style={`height: ${startRow * rowHeight}px`}></li>
            {#each renderedRows as row, index (row.kind === 'item' ? `item:${row.path}` : `status:${row.path}`)}
              <li class="tree-entry" data-row-index={startRow + index}>
                {#each Array(row.depth) as _, level}
                  <span class="tree-indent-guide" aria-hidden="true" style={`left: ${11 + level * 20}px`}></span>
                {/each}
                {#if row.kind === 'item'}
                  <div class="tree-row" style={`padding-left: ${row.depth * 20}px`}>
                    {#if row.item.is_directory}
                      <button
                        class="tree-folder"
                        onclick={() => onToggleFolder(row.path)}
                        oncontextmenu={(event) => openMouseContext(event, { kind: 'folder', path: row.path })}
                        onkeydown={(event) => { if (!handleEntryShortcut(event, { kind: 'folder', path: row.path })) void handleTreeKeydown(event) }}
                        aria-expanded={expandedSet.has(row.path)}
                      >
                        <span class="tree-disclosure" class:collapsed={!expandedSet.has(row.path)}><Icon name={expandedSet.has(row.path) ? 'chevron-down' : 'chevron-right'} /></span>
                        <span class="tree-label" title={row.item.name}>{row.item.name}</span>
                      </button>
                    {:else}
                      {@const selected = Boolean(activeFileKey && normalizePathKey(row.path) === activeFileKey)}
                      <button
                        class="tree-file"
                        class:tree-note={isMarkdownPath(row.path)}
                        class:selected={selected}
                        aria-current={selected ? 'true' : undefined}
                        title={row.item.name}
                        onclick={(event) => onOpenFile(row.path, event.ctrlKey || event.metaKey)}
                        onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(row.path)) event.preventDefault() }}
                        onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(row.path)) { event.preventDefault(); void onOpenFile(row.path, true) } }}
                        oncontextmenu={(event) => openMouseContext(event, { kind: 'file', path: row.path })}
                        onkeydown={(event) => { if (!handleEntryShortcut(event, { kind: 'file', path: row.path })) void handleTreeKeydown(event) }}
                      >
                        <Icon name={fileIconFor(row.item.name)} class={`tree-icon file-icon-${fileIconFor(row.item.name)}`} />
                        <span class="tree-label">{row.item.name}</span>
                      </button>
                    {/if}
                  </div>
                {:else}
                  <div class="tree-status" style={`padding-left: ${row.depth * 20}px`}>
                    <span title={row.message}>{row.message}</span> {#if row.error}<button class="text-button" onclick={() => onRefresh(row.path)} onkeydown={handleTreeKeydown}>Retry</button>{/if}
                  </div>
                {/if}
              </li>
            {/each}
            <li aria-hidden="true" style={`height: ${(visibleTree.length - endRow) * rowHeight}px`}></li>
          </ul>
        </div>
      {/if}
    {:else if loadingWorkspace}
      {#if showWorkspaceLoading}<p class="tree-status-message" role="status">Loading workspace...</p>{/if}
    {:else}
      <p class="tree-status-message">Choose a workspace below to see its files.</p>
    {/if}
    <PanelResizeHandle side="left" {width} onresize={onResize} />
    {@render footer?.()}
  </aside>
{/if}
