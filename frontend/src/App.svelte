<script module lang="ts">
  import type {
    AppearanceFonts,
    AppearanceFontSizes,
    AppearanceFontWeights,
    AppearancePatch,
    AppearanceView,
    DocumentKind,
    EditorPreferences,
    EditorStatus,
    EditorViewSettings,
    FlatOutlineHeading,
    LoadedFileSnapshot,
    PageWidthPreset,
    SurfaceMode,
    TextFileReadResult,
  } from './sharedTypes'

  type SortMode = 'alphabetic' | 'alphabetic_desc' | 'modified' | 'modified_asc' | 'created' | 'created_asc'
  type FileTreeItem = { name: string; is_directory: boolean; modified_time: number | null; created_time?: number | null }
  type DirectorySnapshot = {
    workspace_id: string; path: string; items: FileTreeItem[] | null
    loading: boolean; stale: boolean; error: string | null
  }
  type TreeSnapshot = {
    workspace_id: string; revision: number; directories: DirectorySnapshot[]
    watcher_error: string | null
  }
  type TreeRow =
    | { kind: 'item'; path: string; item: FileTreeItem; depth: number }
    | { kind: 'status'; path: string; message: string; depth: number; error: boolean }
  type NoteSnapshot = LoadedFileSnapshot
  type DocumentTab = { key: string; path: string; kind: DocumentKind }
  type DocumentEditorHandle = {
    save: (expected?: string) => Promise<boolean>
    prepareClose: () => Promise<boolean>
    waitForLoad: () => Promise<void>
    waitForSave: () => Promise<boolean>
    resumeAfterFailedClose: () => void
    scheduleExternalCheck: () => void
    checkExternalNow: () => Promise<void>
    hasUnsavedWork: () => boolean
    closeStatus: () => EditorStatus
    discardForClose: () => Promise<void>
    relocatePath: (newPath: string) => void
    reloadAfterMove: (expectedContent?: string) => Promise<void>
    jumpToHeading?: (id: string) => void
    navigateToFragment?: (fragment: string) => Promise<void>
  }
  type WorkspaceAppearance = {
    theme: string
    surface_mode: string
    page_width?: string
    fonts?: Partial<AppearanceFonts>
    font_sizes?: Partial<AppearanceFontSizes>
    font_weights?: Partial<AppearanceFontWeights>
    file_icons: { set: string; extensions: Record<string, string> }
  }
  type AppearanceState = AppearanceView & {
    file_icons: WorkspaceAppearance['file_icons']
  }
  type TreeApi = {
    ping: () => Promise<string>
    get_settings: () => Promise<{ workspaces: string[]; blocked_extensions: string[]; debug?: boolean; editor: { autosave: boolean; auto_reload: boolean; reload_notice: boolean } }>
    set_debug: (enabled: boolean) => Promise<void>
    set_editor_preference: (name: string, value: boolean) => Promise<void>
    get_workspace_settings: (path: string) => Promise<{ automatic_link_update: boolean; appearance: WorkspaceAppearance; new_notes_folder: string }>
    set_new_items_folder: (id: string, folder: string) => Promise<void>
    search_workspace: (id: string, query: string) => Promise<{ items: { path: string; is_directory: boolean }[]; truncated: boolean; error: string | null }>
    set_workspace_appearance: (workspace_id: string, appearance: AppearancePatch) => Promise<void>
    open_workspace: (path: string) => Promise<TreeSnapshot>
    get_tree: (id: string) => Promise<TreeSnapshot>
    set_directory_visible: (id: string, path: string, visible: boolean) => Promise<TreeSnapshot>
    set_tree_sort: (id: string, sort: SortMode) => Promise<TreeSnapshot>
    refresh_tree: (id: string, path: string | null) => Promise<TreeSnapshot>
    read_note: (id: string, path: string) => Promise<NoteSnapshot>
    read_text_file?: (id: string, path: string) => Promise<TextFileReadResult>
    list_plan_notes: (id: string) => Promise<string[]>
    read_plan_notes: (id: string, paths: string[], start: number, maxBytes: number, maxNotes: number) => Promise<{ notes: NoteSnapshot[]; next_index: number }>
    plan_link_targets_batch: (id: string, source: string, destination: string, notes: { path: string; targets: string[] }[]) => Promise<(string | null)[][]>
    commit_move: (id: string, source: string, destination: string, snapshots: { path: string; version: string }[] | null, rewrites: NoteSnapshot[]) => Promise<{ destination: string; updated: string[]; failures: { path: string; error: string }[] }>
    create_note: (id: string, directory: string, name: string) => Promise<string>
    create_directory: (id: string, directory: string, name: string) => Promise<string>
    resolve_note_link: (id: string, note: string, href: string) => Promise<{ path: string; fragment: string }>
    open_workspace_file: (id: string, path: string) => Promise<boolean>
    reveal_workspace_file: (id: string, path: string) => Promise<void>
    set_blocked_extensions: (extensions: string[]) => Promise<void>
    media_url: (id: string) => Promise<string>
    open_external_link: (url: string) => Promise<void>
    save_note: (id: string, path: string, content: string, version: string, hasBom?: boolean) => Promise<NoteSnapshot>
    save_text_file?: (id: string, path: string, content: string, version: string, hasBom?: boolean) => Promise<LoadedFileSnapshot>
    set_open_files?: (id: string, paths: string[]) => Promise<void>
    set_open_notes?: (id: string, paths: string[]) => Promise<void>
    finish_close: () => Promise<void>
  }
  declare global {
    interface Window {
      pywebview?: { api?: TreeApi; state: EventTarget }
    }
  }
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte'
  import Icon from './Icon.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import ContextMenu, { type ContextMenuItem } from './ContextMenu.svelte'
  import PanelResizeHandle from './PanelResizeHandle.svelte'
  import { fileIconFor as classifyFileIcon, isFileIconId } from './fileIcons'
  import { setFileIconColors } from './fileIconColors'
  import NoteEditor from './NoteEditor.svelte'
  import TextEditor from './TextEditor.svelte'
  import OutlinePanel from './OutlinePanel.svelte'
  import SettingsView from './SettingsView.svelte'
  import { fileOpenKind, formatUnopenableFileMessage, isKnownExternalFile, isMarkdownPath, openWorkspaceFile } from './fileActions'
  import { planMoveLinks } from './markdownLinkPlan'

  const defaultAppearance: AppearanceState = {
    theme: 'warm-charcoal',
    surface_mode: 'seamless',
    page_width: '96ch',
    fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
    font_sizes: { ui: 14, body: 16, monospace: 14 },
    font_weights: { ui: 400, body: 400, monospace: 400 },
    file_icons: { set: 'minimal', extensions: {} },
  }
  const genericFontFamilies = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', '-apple-system', 'ui-sans-serif', 'ui-serif', 'ui-monospace'])
  const defaultCssFonts: Record<keyof AppearanceFonts, string> = {
    ui: "'Segoe UI', system-ui, -apple-system, sans-serif",
    body: "'Palatino Linotype', 'Book Antiqua', Georgia, serif",
    monospace: "'Cascadia Code', Consolas, 'Courier New', monospace",
  }
  function toCssFontStack(kind: keyof AppearanceFonts, stack: string[]): string {
    const cleaned = stack.map((item) => item.trim()).filter(Boolean)
    if (cleaned.length === 0) return defaultCssFonts[kind]
    if (cleaned.length === 1) {
      if (kind === 'ui' && cleaned[0] === 'system-ui') return defaultCssFonts.ui
      if (kind === 'body' && cleaned[0] === 'serif') return defaultCssFonts.body
      if (kind === 'monospace' && cleaned[0] === 'monospace') return defaultCssFonts.monospace
    }
    return cleaned.map((name) => (genericFontFamilies.has(name) || /^['"].*['"]$/.test(name) ? name : `'${name.replace(/'/g, "\\'")}'`)).join(', ')
  }
  const pageWidthPresets: { value: PageWidthPreset; label: string; title: string }[] = [
    { value: '74ch', label: 'Readable', title: 'Readable width (74ch)' },
    { value: '96ch', label: 'Wide', title: 'Wide width (96ch)' },
    { value: '100%', label: 'Full', title: 'Full width (100%)' },
  ]
  const defaultEditorPreferences: EditorPreferences = { autosave: false, auto_reload: true, reload_notice: true }
  const settingsTabKey = '__acornwiki_settings__'

  let ready = $state(false)
  let message = $state('Waiting for backend...')
  let workspaces = $state<string[]>([])
  let workspacesLoaded = $state(false)
  let workspaceMessage = $state('')
  let blockedExtensions = $state('')
  let blockedMessage = $state('')
  let blockedSaving = $state(false)
  let blockedPendingCount = 0
  let blockedSaveQueue: Promise<boolean> = Promise.resolve(true)
  let editorPreferences = $state<EditorPreferences>(defaultEditorPreferences)
  let editorPreferencesLoaded = $state(false)
  let debugEnabled = $state(false)
  let debugSaving = $state(false)
  let debugMessage = $state('')
  let editorPreferenceSaving = $state<Partial<Record<keyof EditorPreferences, boolean>>>({})
  let settingsMessage = $state('')
  let loadingWorkspace = $state(false)
  let selectedWorkspace = $state<string | null>(null)
  let workspaceId = $state<string | null>(null)
  let appearance = $state<AppearanceState>(defaultAppearance)
  let committedAppearance: AppearanceState = defaultAppearance
  let pendingAppearancePatches: { id: string; patch: AppearancePatch }[] = []
  let appearanceSaveQueue: Promise<void> = Promise.resolve()
  let viewMenuOpen = $state(false)
  let editorViewSettings = $state<Record<DocumentKind, EditorViewSettings>>({
    markdown: { lineNumbers: false, wordWrap: true },
    text: { lineNumbers: true, wordWrap: false },
  })
  let unopenableFile = $state<{ path: string; message: string } | null>(null)
  let contextMenu = $state<{
    x: number
    y: number
    label: string
    items: ContextMenuItem[]
    trigger: HTMLElement | null
  } | null>(null)
  let appearanceSaving = $state(false)
  let settingsOpen = $state(false)
  let filePanelOpen = $state(true)
  let outlineOpen = $state(true)
  let tabOutlines = $state<Record<string, FlatOutlineHeading[]>>({})
  let workspacePicker: HTMLDetailsElement | undefined = $state()
  let noteTabs = $state<DocumentTab[]>([])
  let activeTabKey = $state<string | null>(null)
  let settingsTabOpen = $state(false)
  let tabStatuses = $state<Record<string, EditorStatus>>({})
  let editors: Record<string, DocumentEditorHandle | undefined> = {}
  const pendingInitialSnapshots = new Map<string, LoadedFileSnapshot>()
  function takeInitialSnapshot(key: string): LoadedFileSnapshot | undefined {
    const snapshot = pendingInitialSnapshots.get(key)
    pendingInitialSnapshots.delete(key)
    return snapshot
  }
  let bulkClose = $state<{ paths: string[]; error: string; busy: boolean; cancelable: boolean } | null>(null)
  let bulkCloseChoice: ((choice: 'save' | 'discard' | 'cancel') => void) | undefined
  let bulkCancelRequested = false
  let movePrompt = $state<{ paths: string[]; error: string; busy: boolean } | null>(null)
  let movePromptChoice: ((choice: 'save' | 'cancel') => void) | undefined
  let nextTabId = 0
  let deferredExternalCheck = false
  let tabMutationQueue: Promise<void> = Promise.resolve()
  let tabsLocked = $state(false)
  let closeRequestActive = false
  let activeTab = $derived(noteTabs.find((tab) => tab.key === activeTabKey) ?? null)
  let selectedNote = $derived(activeTab?.path ?? null)
  let activeDocumentKind = $derived<DocumentKind | null>(activeTab?.kind ?? null)
  let activeViewSettings = $derived(activeDocumentKind ? editorViewSettings[activeDocumentKind] : null)
  function workspaceLabel(path: string): string { return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path }
  let workspaceName = $derived(selectedWorkspace ? workspaceLabel(selectedWorkspace) : '')
  let navHistory = $state<string[]>([])
  let navIndex = $state(-1)
  let canGoBack = $derived(navIndex > 0)
  let canGoForward = $derived(navIndex >= 0 && navIndex < navHistory.length - 1)
  let settingsTabActive = $derived(activeTabKey === settingsTabKey)
  let openTabs = $derived(noteTabs.length > 0 || settingsTabOpen)
  let activeMarkdownKey = $derived(activeTab?.kind === 'markdown' ? activeTab.key : null)
  let activeOutline = $derived(activeMarkdownKey ? tabOutlines[activeMarkdownKey] : undefined)
  let showRightPanel = $derived(activeTab?.kind === 'markdown' && outlineOpen)
  let filesWidth = $state(264)
  let contentsWidth = $state(224)
  let layoutWidth = $state(0)
  const activityWidth = 42
  const minimumEditorWidth = 300
  const minimumFilesWidth = 180
  const minimumContentsWidth = 160
  // Preserve the chosen widths while the available space temporarily constrains the panels.
  let panelWidths = $derived.by(() => {
    if (layoutWidth <= 720) return { files: filesWidth, contents: contentsWidth }
    const available = layoutWidth - activityWidth - minimumEditorWidth
    const files = filePanelOpen ? Math.min(filesWidth, available - (showRightPanel ? minimumContentsWidth : 0)) : 0
    const contents = showRightPanel ? Math.min(contentsWidth, available - files) : 0
    return { files, contents }
  })

  function resizePanel(side: 'left' | 'right', width: number) {
    const available = layoutWidth - activityWidth - minimumEditorWidth
    if (side === 'left') {
      filesWidth = Math.max(minimumFilesWidth, Math.min(width, available - panelWidths.contents))
    } else {
      contentsWidth = Math.max(minimumContentsWidth, Math.min(width, available - panelWidths.files))
    }
  }
  let latestRevision = -1
  let sortMode = $state<SortMode>('alphabetic')
  let sortMenuOpen = $state(false)
  let directories = $state.raw<Record<string, DirectorySnapshot>>({})
  let expandedFolders = $state<string[]>([])
  let creationFolder = $state('')
  let creationFolderInput = $state('.')
  let folderSettingsMessage = $state('')
  let treeQuery = $state('')
  let searchResults = $state<{ path: string; is_directory: boolean }[]>([])
  let searchStatus = $state('')
  let searchToken = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let creating = $state(false)
  let moving = $state(false)
  let automaticLinkUpdate = true
  let watcherError = $state<string | null>(null)
  let visibleTree = $derived(buildVisibleTree())
  let rootDirectory = $derived(directories[''])
  let workspaceLoadingPending = $derived(loadingWorkspace || Boolean(rootDirectory?.loading && rootDirectory.items === null))
  let showWorkspaceLoading = $state(false)
  const rowHeight = 28
  const overscan = 8
  let scrollTop = $state(0)
  let viewportHeight = $state(0)
  let viewport: HTMLDivElement | undefined = $state()
  const refreshIndicatorDelay = 400
  let delayedRefreshes = $state<string[]>([])
  const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
  $effect(() => {
    if (!workspaceLoadingPending) { showWorkspaceLoading = false; return }
    const timer = setTimeout(() => { showWorkspaceLoading = true }, refreshIndicatorDelay)
    return () => clearTimeout(timer)
  })
  let startRow = $derived(Math.max(0, Math.min(visibleTree.length, Math.floor(scrollTop / rowHeight) - overscan)))
  let endRow = $derived(Math.min(visibleTree.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan))
  let renderedRows = $derived(visibleTree.slice(startRow, endRow))
  $effect(() => {
    document.documentElement.dataset.theme = appearance.theme
    setFileIconColors(document.documentElement)
  })
  $effect(() => {
    const root = document.documentElement
    root.dataset.surface = appearance.surface_mode
    root.style.setProperty('--page-width', appearance.page_width)
    root.style.setProperty('--font-ui', toCssFontStack('ui', appearance.fonts.ui))
    root.style.setProperty('--font-body', toCssFontStack('body', appearance.fonts.body))
    root.style.setProperty('--font-mono', toCssFontStack('monospace', appearance.fonts.monospace))
    root.style.setProperty('--font-size-ui', `${appearance.font_sizes.ui}px`)
    root.style.setProperty('--font-size-body', `${appearance.font_sizes.body}px`)
    root.style.setProperty('--font-size-mono', `${appearance.font_sizes.monospace}px`)
    root.style.setProperty('--font-weight-ui', String(appearance.font_weights.ui))
    root.style.setProperty('--font-weight-body', String(appearance.font_weights.body))
    root.style.setProperty('--font-weight-mono', String(appearance.font_weights.monospace))
  })

  $effect(() => {
    const currentViewport = viewport
    if (filePanelOpen && currentViewport && currentViewport.scrollTop !== scrollTop) {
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

  function applySnapshot(snapshot: TreeSnapshot) {
    if (snapshot.workspace_id !== workspaceId || snapshot.revision < latestRevision) return
    latestRevision = snapshot.revision
    directories = Object.fromEntries(snapshot.directories.map((directory) => [directory.path, directory]))
    watcherError = snapshot.watcher_error
  }

  async function syncTree(): Promise<boolean> {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return false
    try { applySnapshot(await api.get_tree(id)); return true }
    catch (error) { if (id === workspaceId) console.error(error); return false }
  }

  onMount(() => {
    let subscribedState: EventTarget | undefined
    function handleStateChange(event: Event) {
      const detail = (event as CustomEvent<{ key: string }>).detail
      if (detail?.key === 'file_tree_revision') { void syncTree(); scheduleNoteChecks() }
      if (detail?.key === 'note_revision') scheduleNoteChecks()
      if (detail?.key === 'close_request') void closeWindow()
    }
    async function closeWindow() {
      if (moving || closeRequestActive || tabsLocked) return
      closeRequestActive = true
      try {
        const closed = await serializeTabAction(async () => await closeAllTabsInMutation())
        if (closed) await window.pywebview?.api?.finish_close()
      } finally { closeRequestActive = false }
    }
    function updateBridgeStatus() {
      const webview = window.pywebview
      if (!ready && webview?.api && webview.state) {
        subscribedState = webview.state
        subscribedState.addEventListener('change', handleStateChange)
        ready = true
        message = 'Backend connected.'
        void loadWorkspaces()
        void syncTree()
      }
    }
    function onFocus() { void refreshTree(null); scheduleNoteChecks() }
    function onKeydown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return
      const instance = activeTabKey && activeTabKey !== settingsTabKey ? editors[activeTabKey] : undefined
      if (!instance) return
      event.preventDefault()
      if (tabsLocked) return
      if (!instance.closeStatus().dirty) {
        void instance.checkExternalNow()
        return
      }
      void instance.save()
    }
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!noteTabs.some((tab) => editors[tab.key]?.hasUnsavedWork())) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('pywebviewready', updateBridgeStatus)
    window.addEventListener('focus', onFocus)
    window.addEventListener('keydown', onKeydown)
    window.addEventListener('beforeunload', beforeUnload)
    updateBridgeStatus()
    return () => {
      window.removeEventListener('pywebviewready', updateBridgeStatus)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('beforeunload', beforeUnload)
      subscribedState?.removeEventListener('change', handleStateChange)
      for (const timer of refreshTimers.values()) clearTimeout(timer)
      refreshTimers.clear()
    }
  })

  async function ping() {
    try { message = await window.pywebview?.api?.ping() ?? message }
    catch (error) { message = 'Could not connect to the backend.'; console.error(error) }
  }
  async function loadWorkspaces() {
    const api = window.pywebview?.api
    if (!api) return
    try {
      const settings = await api.get_settings()
      workspaces = settings.workspaces
      blockedExtensions = (settings.blocked_extensions ?? []).join(', ')
      editorPreferences = settings.editor ?? defaultEditorPreferences
      debugEnabled = settings.debug ?? false
      editorPreferencesLoaded = true
      workspacesLoaded = true
    }
    catch (error) { workspaceMessage = 'Could not load workspaces.'; console.error(error) }
  }

  async function setDebug(input: HTMLInputElement) {
    const api = window.pywebview?.api
    if (!api || debugSaving) return
    const enabled = input.checked
    debugSaving = true
    debugMessage = ''
    try {
      await api.set_debug(enabled)
      debugEnabled = enabled
      debugMessage = 'Restart the application to apply this change.'
    } catch (error) {
      input.checked = debugEnabled
      debugMessage = 'Could not save debug settings.'
      console.error(error)
    } finally { debugSaving = false }
  }

  function serializeTabAction<T>(action: () => Promise<T>): Promise<T> {
    const pending = tabMutationQueue.then(action, action)
    tabMutationQueue = pending.then(() => undefined, () => undefined)
    return pending
  }

  function notePathKey(path: string): string {
    const normalized = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '')
    const windows = /^win/i.test(navigator.platform || '') || /windows/i.test(navigator.userAgent)
    return windows ? normalized.toLowerCase() : normalized
  }

  async function updateOpenNotes(tabs: DocumentTab[], id = workspaceId): Promise<boolean> {
    const api = window.pywebview?.api
    const register = api?.set_open_files ?? api?.set_open_notes
    if (!api || !id || !register) return true
    try {
      await register.call(api, id, tabs.map((tab) => tab.path))
      return true
    } catch (error) {
      workspaceMessage = 'Could not update the open file list.'
      console.error(error)
      return false
    }
  }

  function toggleEditorViewSetting(setting: keyof EditorViewSettings) {
    if (!activeDocumentKind) return
    editorViewSettings = {
      ...editorViewSettings,
      [activeDocumentKind]: {
        ...editorViewSettings[activeDocumentKind],
        [setting]: !editorViewSettings[activeDocumentKind][setting],
      },
    }
    viewMenuOpen = false
  }

  function updateTabOutline(key: string, headings: FlatOutlineHeading[]) {
    tabOutlines = { ...tabOutlines, [key]: headings }
  }

  function toggleOutlinePanel() {
    outlineOpen = !outlineOpen
  }

  function jumpToHeading(id: string) {
    if (!activeMarkdownKey) return
    editors[activeMarkdownKey]?.jumpToHeading?.(id)
  }

  function updateTabStatus(key: string, status: EditorStatus) {
    tabStatuses = { ...tabStatuses, [key]: status }
  }

  async function checkRegisteredNotes() {
    await tick()
    await Promise.allSettled(noteTabs.map(async (tab) => {
      const instance = editors[tab.key]
      if (!instance) return
      await instance.waitForLoad()
      await instance.checkExternalNow()
    }))
  }

  function scheduleNoteChecks() {
    if (moving) { deferredExternalCheck = true; return }
    for (const tab of noteTabs) editors[tab.key]?.scheduleExternalCheck()
  }

  function recordNavigation(path: string) {
    if (navIndex >= 0 && navHistory[navIndex] === path) return
    navHistory = [...navHistory.slice(0, navIndex + 1), path]
    navIndex = navHistory.length - 1
  }

  function removeUnavailableHistoryItem(index: number) {
    const next = navHistory.filter((_, itemIndex) => itemIndex !== index)
    let nextIndex = index < navIndex ? navIndex - 1 : navIndex
    // Collapse adjacent duplicates exposed when removing the item between them.
    const collapsed: string[] = []
    for (let i = 0; i < next.length; i += 1) {
      if (collapsed.length > 0 && collapsed[collapsed.length - 1] === next[i]) {
        if (i <= nextIndex) nextIndex -= 1
        continue
      }
      collapsed.push(next[i])
    }
    navHistory = collapsed
    navIndex = collapsed.length ? Math.max(0, Math.min(nextIndex, collapsed.length - 1)) : -1
  }

  async function openFile(path: string, fragment?: string, options?: { newTab?: boolean; historyDelta?: number }) {
    const requestedWorkspaceId = workspaceId
    const newTab = Boolean(options?.newTab)
    return serializeTabAction(async () => {
      if (!requestedWorkspaceId || requestedWorkspaceId !== workspaceId || tabsLocked) return
      const historyIndex = options?.historyDelta === undefined ? undefined : navIndex + options.historyDelta
      if (historyIndex !== undefined) {
        const target = navHistory[historyIndex]
        if (!target) return
        path = target
      }
      unopenableFile = null
      workspaceMessage = ''
      const markdown = isMarkdownPath(path)
      if (!markdown && isKnownExternalFile(path)) {
        if (historyIndex === undefined) await openTreeFile(path)
        else removeUnavailableHistoryItem(historyIndex)
        return
      }
      const pathKey = notePathKey(path)
      const existing = noteTabs.find((tab) => notePathKey(tab.path) === pathKey)
      if (existing) {
        activeTabKey = existing.key
        if (historyIndex === undefined) recordNavigation(existing.path)
        else navIndex = historyIndex
        if (fragment && existing.kind === 'markdown') {
          await tick()
          await editors[existing.key]?.navigateToFragment?.(fragment)
        }
        return
      }
      const key = `tab-${++nextTabId}`
      const kind: DocumentKind = markdown ? 'markdown' : 'text'
      tabsLocked = true
      try {
        let initialSnapshot: LoadedFileSnapshot | undefined
        if (kind === 'text') {
          const api = window.pywebview?.api
          if (!api?.read_text_file) {
            if (historyIndex === undefined) await openTreeFile(path)
            return
          }
          try {
            const result = await api.read_text_file(requestedWorkspaceId, path)
            if (requestedWorkspaceId !== workspaceId) return
            if (!result.ok) {
              unopenableFile = { path, message: formatUnopenableFileMessage(path, result) }
              if (historyIndex !== undefined) removeUnavailableHistoryItem(historyIndex)
              return
            }
            initialSnapshot = {
              path: result.path,
              content: result.content,
              version: result.version,
              has_bom: result.has_bom,
            }
          } catch (error) {
            if (requestedWorkspaceId === workspaceId) workspaceMessage = 'Could not open the file.'
            if (requestedWorkspaceId === workspaceId && historyIndex !== undefined) removeUnavailableHistoryItem(historyIndex)
            console.error(error)
            return
          }
        }
        // Freeze the current editor before checking whether replacing its tab is safe.
        await tick()
        const currentIndex = !newTab && activeTabKey && activeTabKey !== settingsTabKey
          ? noteTabs.findIndex((tab) => tab.key === activeTabKey)
          : -1
        const currentTab = currentIndex >= 0 ? noteTabs[currentIndex] : undefined
        const currentEditor = currentTab ? editors[currentTab.key] : undefined
        const currentStatus = currentTab ? (currentEditor?.closeStatus() ?? tabStatuses[currentTab.key]) : undefined
        const canReplace = Boolean(
          currentTab &&
          !currentEditor?.hasUnsavedWork() &&
          !currentStatus?.dirty &&
          !currentStatus?.saving &&
          !currentStatus?.conflict,
        )
        const newEntry: DocumentTab = { key, path, kind }
        const next = canReplace && currentTab
          ? noteTabs.map((tab, index) => (index === currentIndex ? newEntry : tab))
          : [...noteTabs, newEntry]
        if (!(await updateOpenNotes(next))) return
        if (canReplace && currentTab) {
          pendingInitialSnapshots.delete(currentTab.key)
          const nextStatuses = { ...tabStatuses }
          delete nextStatuses[currentTab.key]
          tabStatuses = nextStatuses
          const nextOutlines = { ...tabOutlines }
          delete nextOutlines[currentTab.key]
          tabOutlines = nextOutlines
        }
        if (initialSnapshot) pendingInitialSnapshots.set(key, initialSnapshot)
        noteTabs = next
        activeTabKey = key
        if (historyIndex === undefined) recordNavigation(path)
        else navIndex = historyIndex
      } finally { tabsLocked = false }
      await checkRegisteredNotes()
      if (fragment && kind === 'markdown') await editors[key]?.navigateToFragment?.(fragment)
    })
  }

  function activateNote(key: string) {
    void serializeTabAction(async () => {
      if (tabsLocked) return
      const tab = noteTabs.find((item) => item.key === key)
      if (!tab) return
      activeTabKey = key
      recordNavigation(tab.path)
    })
  }

  function navigateBack() {
    if (!canGoBack || tabsLocked) return
    void openFile('', undefined, { historyDelta: -1 })
  }

  function navigateForward() {
    if (!canGoForward || tabsLocked) return
    void openFile('', undefined, { historyDelta: 1 })
  }

  function chooseBulkClose(choice: 'save' | 'discard' | 'cancel') {
    if (choice === 'cancel' && bulkClose && !bulkClose.cancelable) return
    if (bulkClose?.busy && choice !== 'cancel') return
    const resolve = bulkCloseChoice
    bulkCloseChoice = undefined
    if (choice === 'cancel' && !resolve) bulkCancelRequested = true
    resolve?.(choice)
  }

  async function closeTabsInMutation(
    targetKeys: Set<string>,
    options: { closeSettings?: boolean; nextActiveKey?: string | null } = {},
  ): Promise<boolean> {
    const id = workspaceId
    const targets = noteTabs.filter((tab) => targetKeys.has(tab.key))
    const remaining = noteTabs.filter((tab) => !targetKeys.has(tab.key))
    if (targets.length === 0) {
      if (options.closeSettings && settingsTabOpen) {
        settingsTabOpen = false
        if (activeTabKey === settingsTabKey) activeTabKey = options.nextActiveKey ?? noteTabs[0]?.key ?? null
      }
      return id && noteTabs.length === 0 ? await updateOpenNotes([], id) : true
    }
    if (!id) return true
    tabsLocked = true
    bulkCancelRequested = false
    const inFlight = targets.filter((tab) => editors[tab.key]?.closeStatus().saving)
    bulkClose = inFlight.length ? { paths: [], error: '', busy: true, cancelable: true } : null
    try {
      await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
      if (bulkCancelRequested) return false
      await tick()
      const dirtyTabs = targets.filter((tab) => {
        const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
        return status?.dirty || status?.saving
      })
      if (dirtyTabs.length) {
        bulkClose = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: false, cancelable: true }
        let choice = await new Promise<'save' | 'discard' | 'cancel'>((resolve) => { bulkCloseChoice = resolve })
        while (choice !== 'cancel') {
          bulkClose = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: true, cancelable: true }
          if (choice === 'save') {
            const results = await Promise.all(targets.map(async (tab) => {
              const instance = editors[tab.key]
              const status = instance?.closeStatus() ?? tabStatuses[tab.key]
              if (!instance || (!status?.dirty && !status?.saving)) return true
              return instance.save()
            }))
            if (bulkCancelRequested) return false
            await tick()
            if (bulkCancelRequested) return false
            const unresolved = targets.filter((tab) => {
              const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
              return status?.dirty || status?.saving
            })
            if (results.every(Boolean) && unresolved.length === 0) break
            bulkClose = {
              paths: unresolved.length ? unresolved.map((tab) => tab.path) : dirtyTabs.map((tab) => tab.path),
              error: 'Some notes could not be saved. Resolve their conflicts or discard all changes to close.',
              busy: false,
              cancelable: true,
            }
            choice = await new Promise<'save' | 'discard' | 'cancel'>((resolve) => { bulkCloseChoice = resolve })
            continue
          }
          await Promise.all(targets.map((tab) => editors[tab.key]?.discardForClose()))
          if (bulkCancelRequested) return false
          break
        }
        if (choice === 'cancel') return false
      } else bulkClose = null
      if (bulkClose) bulkClose = { ...bulkClose, busy: true, cancelable: false }
      if (!(await updateOpenNotes(remaining, id))) {
        workspaceMessage = 'The open file list could not be cleared. Open tabs are still open.'
        return false
      }
      for (const key of targetKeys) pendingInitialSnapshots.delete(key)
      noteTabs = remaining
      const nextStatuses = { ...tabStatuses }
      const nextOutlines = { ...tabOutlines }
      for (const key of targetKeys) {
        delete nextStatuses[key]
        delete nextOutlines[key]
      }
      tabStatuses = nextStatuses
      tabOutlines = nextOutlines
      if (options.closeSettings) settingsTabOpen = false
      const stillOpen = (key: string | null | undefined) =>
        Boolean(key && ((key === settingsTabKey && settingsTabOpen) || remaining.some((tab) => tab.key === key)))
      if (!stillOpen(activeTabKey)) {
        activeTabKey = stillOpen(options.nextActiveKey)
          ? (options.nextActiveKey ?? null)
          : (remaining[remaining.length - 1]?.key ?? (settingsTabOpen ? settingsTabKey : null))
      }
      return true
    } finally {
      bulkCloseChoice = undefined
      bulkCancelRequested = false
      bulkClose = null
      tabsLocked = false
    }
  }

  async function closeAllTabsInMutation(): Promise<boolean> {
    return closeTabsInMutation(new Set(noteTabs.map((tab) => tab.key)), { closeSettings: false })
  }

  async function closeOtherTabs(keepKey: string) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const targetKeys = new Set(noteTabs.filter((tab) => tab.key !== keepKey).map((tab) => tab.key))
      const closeSettings = keepKey !== settingsTabKey
      if (await closeTabsInMutation(targetKeys, { closeSettings, nextActiveKey: keepKey })) {
        await checkRegisteredNotes()
      }
    })
  }

  async function closeTabsToRight(fromKey: string) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId || fromKey === settingsTabKey) return
      const index = noteTabs.findIndex((tab) => tab.key === fromKey)
      if (index === -1) return
      const targetKeys = new Set(noteTabs.slice(index + 1).map((tab) => tab.key))
      if (await closeTabsInMutation(targetKeys, { closeSettings: true, nextActiveKey: fromKey })) {
        await checkRegisteredNotes()
      }
    })
  }

  async function closeAllOpenTabs() {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const targetKeys = new Set(noteTabs.map((tab) => tab.key))
      await closeTabsInMutation(targetKeys, { closeSettings: true, nextActiveKey: null })
    })
  }

  async function closeNoteTab(key: string) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const tab = noteTabs.find((item) => item.key === key)
      const instance = editors[key]
      if (!tab || !instance) return
      tabsLocked = true
      const previousActiveKey = activeTabKey
      const previousIndex = noteTabs.findIndex((item) => item.key === key)
      activeTabKey = key
      await tick()
      try {
        if (!(await instance.prepareClose())) return
        const next = noteTabs.filter((item) => item.key !== key)
        if (!(await updateOpenNotes(next))) { instance.resumeAfterFailedClose(); return }
        noteTabs = next
        const nextStatuses = { ...tabStatuses }
        delete nextStatuses[key]
        tabStatuses = nextStatuses
        const nextOutlines = { ...tabOutlines }
        delete nextOutlines[key]
        tabOutlines = nextOutlines
        activeTabKey = previousActiveKey === key
          ? (next[Math.min(previousIndex, next.length - 1)]?.key ?? (settingsTabOpen ? settingsTabKey : null))
          : (previousActiveKey && (next.some((item) => item.key === previousActiveKey) || previousActiveKey === settingsTabKey) ? previousActiveKey : (next[Math.min(previousIndex, next.length - 1)]?.key ?? null))
        await checkRegisteredNotes()
      } finally {
        tabsLocked = false
        const activeTab = noteTabs.find((item) => item.key === activeTabKey)
        if (activeTab) recordNavigation(activeTab.path)
      }
    })
  }

  function openSettingsTab() {
    settingsOpen = false
    void serializeTabAction(async () => {
      if (tabsLocked) return
      settingsTabOpen = true
      activeTabKey = settingsTabKey
    })
  }

  function closeSettingsTab() {
    void serializeTabAction(async () => {
      if (tabsLocked) return
      settingsTabOpen = false
      if (activeTabKey === settingsTabKey) activeTabKey = noteTabs[0]?.key ?? null
      const activeTab = noteTabs.find((item) => item.key === activeTabKey)
      if (activeTab) recordNavigation(activeTab.path)
    })
  }

  async function setEditorPreference(key: keyof EditorPreferences, input: HTMLInputElement) {
    const api = window.pywebview?.api
    if (!api || editorPreferenceSaving[key]) return
    const value = input.checked
    editorPreferenceSaving = { ...editorPreferenceSaving, [key]: true }
    settingsMessage = ''
    try {
      await api.set_editor_preference(key, value)
      editorPreferences = { ...editorPreferences, [key]: value }
    }
    catch (error) {
      input.checked = editorPreferences[key]
      settingsMessage = 'Could not save editor settings.'
      console.error(error)
    } finally { editorPreferenceSaving = { ...editorPreferenceSaving, [key]: false } }
  }
  function updateBlockedExtensions(transform: (current: string[]) => string[]): Promise<boolean> {
    const run = blockedSaveQueue.then(async () => {
      const api = window.pywebview?.api
      if (!api || !editorPreferencesLoaded) return false
      const current = blockedExtensions.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean)
      const next = transform(current)
      if (next.length === current.length && next.every((item, index) => item === current[index])) return true
      blockedMessage = ''
      try {
        await api.set_blocked_extensions(next)
        blockedExtensions = next.join(', ')
        blockedMessage = 'Blocked extensions saved.'
        return true
      } catch (error) {
        blockedMessage = 'Could not save blocked extensions. Use extensions such as .exe.'
        console.error(error)
        return false
      }
    })
    blockedPendingCount += 1
    blockedSaving = true
    blockedSaveQueue = run.then(() => true, () => false)
    return run.finally(() => {
      blockedPendingCount -= 1
      blockedSaving = blockedPendingCount > 0
    })
  }
  async function openTreeFile(path: string) {
    if (!workspaceId) return
    try { await openWorkspaceFile(workspaceId, path) }
    catch (error) { workspaceMessage = 'Could not open the file.'; console.error(error) }
  }
  async function revealTreeEntry(path: string) {
    const api = window.pywebview?.api
    if (!api?.reveal_workspace_file || !workspaceId) return
    try { await api.reveal_workspace_file(workspaceId, path) }
    catch (error) { workspaceMessage = 'Could not reveal the item in Explorer.'; console.error(error) }
  }
  function openFileInNewTabFromMenu(path: string) {
    if (!isMarkdownPath(path) && isKnownExternalFile(path)) {
      const name = path.split(/[\\/]/).pop() ?? path
      unopenableFile = {
        path,
        message: `${name} cannot be opened in a tab. Some file types can run code on your computer; open with the default app only if you trust this file.`,
      }
      return
    }
    void openFile(path, undefined, { newTab: true })
  }
  function closeContextMenu(restoreFocus = false) {
    const trigger = contextMenu?.trigger
    contextMenu = null
    if (restoreFocus && trigger?.isConnected) trigger.focus()
  }
  function showContextMenu(x: number, y: number, label: string, items: ContextMenuItem[], trigger: HTMLElement | null) {
    if (bulkClose || movePrompt) return
    contextMenu = { x, y, label, items, trigger }
  }
  function keyboardContextCoords(el: HTMLElement): { x: number; y: number } {
    const rect = el.getBoundingClientRect()
    return { x: Math.round(rect.left + Math.min(rect.width / 2, 48)), y: Math.round(rect.bottom + 2) }
  }
  function isContextMenuShortcut(event: KeyboardEvent): boolean {
    return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
  }
  function fileContextItems(path: string): ContextMenuItem[] {
    return [
      { kind: 'action', id: 'open', label: 'Open', disabled: tabsLocked, onSelect: () => void openFile(path) },
      { kind: 'action', id: 'open-new-tab', label: 'Open in new tab', disabled: tabsLocked, onSelect: () => openFileInNewTabFromMenu(path) },
      { kind: 'action', id: 'open-default', label: 'Open with default app', onSelect: () => void openTreeFile(path) },
      { kind: 'action', id: 'reveal', label: 'Reveal in Explorer', onSelect: () => void revealTreeEntry(path) },
      { kind: 'divider' },
      { kind: 'action', id: 'rename', label: 'Rename', disabled: tabsLocked || moving, onSelect: () => void renameEntry(path, false) },
      { kind: 'action', id: 'move', label: 'Move...', disabled: tabsLocked || moving, onSelect: () => void moveEntry(path, false) },
    ]
  }
  function folderContextItems(path: string): ContextMenuItem[] {
    return [
      { kind: 'action', id: 'new-note', label: 'New note', disabled: creating || moving, onSelect: () => void createEntry('note', path) },
      { kind: 'action', id: 'new-folder', label: 'New folder', disabled: creating || moving, onSelect: () => void createEntry('folder', path) },
      { kind: 'action', id: 'reveal', label: 'Reveal in Explorer', onSelect: () => void revealTreeEntry(path) },
      { kind: 'divider' },
      { kind: 'action', id: 'rename', label: 'Rename', disabled: tabsLocked || moving, onSelect: () => void renameEntry(path, true) },
      { kind: 'action', id: 'move', label: 'Move...', disabled: tabsLocked || moving, onSelect: () => void moveEntry(path, true) },
    ]
  }
  function treeEmptyContextItems(): ContextMenuItem[] {
    return [
      { kind: 'action', id: 'new-note', label: 'New note', disabled: creating || moving, onSelect: () => void createEntry('note', '') },
      { kind: 'action', id: 'new-folder', label: 'New folder', disabled: creating || moving, onSelect: () => void createEntry('folder', '') },
      { kind: 'action', id: 'refresh', label: 'Refresh', onSelect: () => void refreshTree('') },
    ]
  }
  function tabContextItems(key: string, filePath?: string): ContextMenuItem[] {
    const isSettings = key === settingsTabKey
    const totalTabs = noteTabs.length + (settingsTabOpen ? 1 : 0)
    const tabIndex = isSettings ? noteTabs.length : noteTabs.findIndex((tab) => tab.key === key)
    const hasRightTabs = !isSettings && tabIndex !== -1 && (tabIndex < noteTabs.length - 1 || settingsTabOpen)
    const items: ContextMenuItem[] = [
      { kind: 'action', id: 'close', label: 'Close', disabled: tabsLocked, onSelect: () => { if (isSettings) closeSettingsTab(); else void closeNoteTab(key) } },
      { kind: 'action', id: 'close-others', label: 'Close others', disabled: tabsLocked || totalTabs <= 1, onSelect: () => void closeOtherTabs(key) },
      { kind: 'action', id: 'close-right', label: 'Close to the right', disabled: tabsLocked || !hasRightTabs, onSelect: () => void closeTabsToRight(key) },
      { kind: 'action', id: 'close-all', label: 'Close all', disabled: tabsLocked || totalTabs === 0, onSelect: () => void closeAllOpenTabs() },
    ]
    if (!isSettings && filePath) {
      items.push({ kind: 'divider' })
      items.push({ kind: 'action', id: 'rename', label: 'Rename', disabled: tabsLocked || moving, onSelect: () => void renameEntry(filePath, false) })
      items.push({ kind: 'action', id: 'move', label: 'Move...', disabled: tabsLocked || moving, onSelect: () => void moveEntry(filePath, false) })
      items.push({ kind: 'divider' })
      items.push({ kind: 'action', id: 'reveal', label: 'Reveal in Explorer', onSelect: () => void revealTreeEntry(filePath) })
    }
    return items
  }
  function openFileContextMenu(event: MouseEvent, path: string) {
    event.preventDefault()
    event.stopPropagation()
    showContextMenu(event.clientX, event.clientY, 'File actions', fileContextItems(path), event.currentTarget as HTMLElement)
  }
  function openFolderContextMenu(event: MouseEvent, path: string) {
    event.preventDefault()
    event.stopPropagation()
    showContextMenu(event.clientX, event.clientY, 'Folder actions', folderContextItems(path), event.currentTarget as HTMLElement)
  }
  function openTreeEmptyContextMenu(event: MouseEvent) {
    if (!workspaceId) return
    event.preventDefault()
    showContextMenu(event.clientX, event.clientY, 'Workspace tree actions', treeEmptyContextItems(), event.currentTarget as HTMLElement)
  }
  function openTabContextMenu(event: MouseEvent, key: string, filePath?: string) {
    event.preventDefault()
    event.stopPropagation()
    showContextMenu(event.clientX, event.clientY, 'Tab actions', tabContextItems(key, filePath), event.currentTarget as HTMLElement)
  }
  function handleContextKeydown(event: KeyboardEvent, label: string, buildItems: () => ContextMenuItem[]) {
    if (!isContextMenuShortcut(event)) return
    event.preventDefault()
    event.stopPropagation()
    const target = event.currentTarget as HTMLElement
    const { x, y } = keyboardContextCoords(target)
    showContextMenu(x, y, label, buildItems(), target)
  }
  async function selectWorkspace(path: string) {
    return serializeTabAction(async () => {
      const api = window.pywebview?.api
      if (!api || appearanceSaving || moving) return
      if (!(await closeAllTabsInMutation())) return
      if (workspacePicker) workspacePicker.open = false
      loadingWorkspace = true
      workspaceMessage = ''
      unopenableFile = null
      settingsMessage = ''
      folderSettingsMessage = ''
      selectedWorkspace = null
      workspaceId = null
      navHistory = []
      navIndex = -1
      appearance = { ...defaultAppearance, file_icons: { set: 'minimal', extensions: {} } }
      committedAppearance = appearance
      pendingAppearancePatches = []
      appearanceSaving = false
      latestRevision = -1
      directories = {}
      expandedFolders = []
      creationFolder = ''
      creationFolderInput = '.'
      treeQuery = ''
      searchToken++
      scrollTop = 0
      if (viewport) viewport.scrollTop = 0
      sortMode = 'alphabetic'
      try {
        const preferences = await api.get_workspace_settings(path)
        const snapshot = await api.open_workspace(path)
        workspaceId = snapshot.workspace_id
        selectedWorkspace = path
        automaticLinkUpdate = preferences.automatic_link_update !== false
        creationFolder = !preferences.new_notes_folder || preferences.new_notes_folder === '.' ? '' : preferences.new_notes_folder
        creationFolderInput = preferences.new_notes_folder || '.'
        appearance = normalizeAppearance(preferences.appearance)
        committedAppearance = appearance
        pendingAppearancePatches = []
        applySnapshot(snapshot)
        await syncTree()
      } catch (error) {
        workspaceMessage = `Could not open workspace: ${path}. Check the folder and its settings.`
        console.error(error)
      } finally { loadingWorkspace = false }
    })
  }
  function toggleFilePanel() {
    filePanelOpen = !filePanelOpen
  }
  function normalizeAppearance(value: WorkspaceAppearance): AppearanceState {
    if (value.theme !== 'warm-charcoal' && value.theme !== 'warm-paper') {
      console.warn(`Unsupported workspace theme "${value.theme}". Using Warm Charcoal in the interface.`)
    }
    if (value.surface_mode !== 'framed' && value.surface_mode !== 'seamless') {
      console.warn(`Unsupported workspace surface "${value.surface_mode}". Using Seamless in the interface.`)
    }
    if (value.file_icons.set !== 'minimal') {
      console.warn(`Unsupported workspace file icon set "${value.file_icons.set}". Using the minimal icon set in the interface.`)
    }
    for (const [extension, icon] of Object.entries(value.file_icons.extensions)) {
      if (!isFileIconId(icon)) console.warn(`Unsupported icon ID "${icon}" for "${extension}". Using that extension's minimal default icon.`)
    }
    const rawWidth = typeof value.page_width === 'string' ? value.page_width : defaultAppearance.page_width
    const widthMatch = /^(\d+(?:\.\d+)?)(ch|rem|px|vw|%)$/.exec(rawWidth)
    const pageWidth = widthMatch && Number(widthMatch[1]) > 0 ? rawWidth : defaultAppearance.page_width
    const normalizeStack = (raw: unknown, fallback: string[]) => (Array.isArray(raw) && raw.every((item) => typeof item === 'string') && raw.length ? [...raw] : [...fallback])
    const normalizeSize = (raw: unknown, fallback: number) => (typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : fallback)
    const normalizeWeight = (raw: unknown, fallback: number) => (typeof raw === 'number' && Number.isInteger(raw) && raw >= 100 && raw <= 900 ? raw : fallback)
    return {
      theme: value.theme === 'warm-paper' ? 'warm-paper' : 'warm-charcoal',
      surface_mode: value.surface_mode === 'framed' ? 'framed' : 'seamless',
      page_width: pageWidth,
      fonts: {
        ui: normalizeStack(value.fonts?.ui, defaultAppearance.fonts.ui),
        body: normalizeStack(value.fonts?.body, defaultAppearance.fonts.body),
        monospace: normalizeStack(value.fonts?.monospace, defaultAppearance.fonts.monospace),
      },
      font_sizes: {
        ui: normalizeSize(value.font_sizes?.ui, defaultAppearance.font_sizes.ui),
        body: normalizeSize(value.font_sizes?.body, defaultAppearance.font_sizes.body),
        monospace: normalizeSize(value.font_sizes?.monospace, defaultAppearance.font_sizes.monospace),
      },
      font_weights: {
        ui: normalizeWeight(value.font_weights?.ui, defaultAppearance.font_weights.ui),
        body: normalizeWeight(value.font_weights?.body, defaultAppearance.font_weights.body),
        monospace: normalizeWeight(value.font_weights?.monospace, defaultAppearance.font_weights.monospace),
      },
      file_icons: value.file_icons,
    }
  }
  function fileIconFor(name: string) {
    return classifyFileIcon(name, appearance.file_icons.extensions)
  }
  function setAppearance(patch: AppearancePatch): Promise<void> {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return Promise.resolve()
    const entry = { id, patch }
    pendingAppearancePatches.push(entry)
    appearanceSaving = true
    appearance = { ...appearance, ...patch }
    workspaceMessage = ''
    settingsMessage = ''
    const run = async () => {
      try {
        if (id !== workspaceId) return
        await api.set_workspace_appearance(id, patch)
        if (id === workspaceId) committedAppearance = { ...committedAppearance, ...patch }
      } catch (error) {
        const index = pendingAppearancePatches.indexOf(entry)
        if (index !== -1) pendingAppearancePatches.splice(index, 1)
        if (id === workspaceId) {
          let next = { ...committedAppearance }
          for (const queued of pendingAppearancePatches) {
            if (queued.id === id) next = { ...next, ...queued.patch }
          }
          appearance = next
          settingsMessage = 'Could not save appearance settings.'
          if (!settingsTabActive) workspaceMessage = 'Could not save appearance settings.'
        }
        console.error(error)
        return
      } finally {
        const index = pendingAppearancePatches.indexOf(entry)
        if (index !== -1) pendingAppearancePatches.splice(index, 1)
        if (pendingAppearancePatches.length === 0) appearanceSaving = false
      }
    }
    appearanceSaveQueue = appearanceSaveQueue.then(run, run)
    return appearanceSaveQueue
  }
  async function toggleFolder(path: string) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    const closing = expandedFolders.includes(path)
    const affected = closing ? expandedFolders.filter((p) => p === path || p.startsWith(`${path}/`)) : [path]
    expandedFolders = closing ? expandedFolders.filter((p) => !affected.includes(p)) : [...expandedFolders, path]
    try {
      for (const folder of affected) applySnapshot(await api.set_directory_visible(id, folder, !closing))
    } catch (error) { if (id === workspaceId) { workspaceMessage = 'Could not update the folder.'; console.error(error) } }
  }
  async function createEntry(kind: 'note' | 'folder', targetFolder = creationFolder) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id || creating) return
    const name = window.prompt(kind === 'note' ? 'New note name:' : 'New folder name:')
    if (name === null) return
    creating = true
    workspaceMessage = ''
    try {
      if (kind === 'note') await api.create_note(id, targetFolder, name)
      else await api.create_directory(id, targetFolder, name)
      if (id === workspaceId) {
        if (targetFolder && !expandedFolders.includes(targetFolder)) {
          expandedFolders = [...expandedFolders, targetFolder]
          applySnapshot(await api.set_directory_visible(id, targetFolder, true))
        }
        await syncTree()
      }
    } catch (error) {
      if (id === workspaceId) workspaceMessage = 'Could not create the item. Check its name, location, and whether it already exists.'
      console.error(error)
    } finally { creating = false }
  }
  function chooseMovePrompt(choice: 'save' | 'cancel') {
    if (movePrompt?.busy) return
    const resolve = movePromptChoice
    movePromptChoice = undefined
    resolve?.(choice)
  }

  function isPathUnderMove(path: string, source: string): boolean {
    const key = notePathKey(path)
    const sourceKey = notePathKey(source)
    return key === sourceKey || key.startsWith(`${sourceKey}/`)
  }

  function rebaseMovedPath(path: string, source: string, destination: string): string {
    if (!isPathUnderMove(path, source)) return path
    const normalizedPath = path.replace(/\\/g, '/')
    const normalizedSource = source.replace(/\\/g, '/')
    const suffix = normalizedPath.slice(normalizedSource.length)
    return `${destination}${suffix}`
  }

  function parentDirectories(path: string): string[] {
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
    parts.pop()
    const parents: string[] = []
    let current = ''
    for (const part of parts) {
      current = current ? `${current}/${part}` : part
      parents.push(current)
    }
    return parents
  }

  async function renameEntry(source: string, isDirectory: boolean) {
    if (!workspaceId || moving || tabsLocked) return
    const normalized = source.replace(/\\/g, '/')
    const slash = normalized.lastIndexOf('/')
    const parent = slash >= 0 ? normalized.slice(0, slash) : ''
    const currentName = slash >= 0 ? normalized.slice(slash + 1) : normalized
    const raw = window.prompt(isDirectory ? 'Rename folder to:' : 'Rename file to:', currentName)
    if (raw === null) return
    const trimmed = raw.trim()
    if (!trimmed) {
      workspaceMessage = 'Name cannot be empty.'
      return
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      workspaceMessage = 'Rename cannot contain path separators. Use Move... to change folders.'
      return
    }
    if (trimmed === currentName) return
    const destination = parent ? `${parent}/${trimmed}` : trimmed
    await performMove(normalized, destination, isDirectory)
  }

  async function moveEntry(source: string, isDirectory = false) {
    if (!workspaceId || moving || tabsLocked) return
    const normalized = source.replace(/\\/g, '/')
    const raw = window.prompt('Move to (workspace-relative path, e.g. folder/note.md):', normalized)
    if (raw === null) return
    const destination = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!destination) {
      workspaceMessage = 'Destination path cannot be empty.'
      return
    }
    if (destination === normalized) return
    await performMove(normalized, destination, isDirectory)
  }

  async function performMove(source: string, destination: string, isDirectory: boolean) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      const api = window.pywebview?.api
      const id = requestedWorkspaceId
      if (!api || !id || id !== workspaceId || moving || tabsLocked) return
      if (!isDirectory) {
        const sourceKind = fileOpenKind(source)
        const destKind = fileOpenKind(destination)
        if (sourceKind !== destKind) {
          workspaceMessage = sourceKind === 'markdown'
            ? 'A Markdown note must keep its .md extension.'
            : (destKind === 'markdown'
              ? 'A non-Markdown file cannot be renamed to .md.'
              : 'Cannot change between text and external file types.')
          return
        }
      }
      moving = true
      tabsLocked = true
      deferredExternalCheck = false
      workspaceMessage = ''
      let moved = false
      let movedDestination = destination
      try {
        await tick()
        const affectedTabs = noteTabs.filter((tab) =>
          (automaticLinkUpdate && tab.kind === 'markdown') || isPathUnderMove(tab.path, source),
        )
        const inFlight = affectedTabs.filter((tab) => editors[tab.key]?.closeStatus().saving)
        if (inFlight.length) {
          await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
          await tick()
        }
        const dirtyTabs = affectedTabs.filter((tab) => {
          const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
          return status?.dirty || status?.saving || status?.conflict
        })
        if (dirtyTabs.length) {
          movePrompt = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: false }
          const choice = await new Promise<'save' | 'cancel'>((resolve) => { movePromptChoice = resolve })
          if (choice === 'cancel') return
          movePrompt = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: true }
          const results = await Promise.all(dirtyTabs.map(async (tab) => {
            const instance = editors[tab.key]
            if (!instance) return false
            const status = instance.closeStatus()
            if (status.conflict) return false
            if (!status.dirty && !status.saving) return true
            return instance.save()
          }))
          await tick()
          const stillUnsaved = affectedTabs.filter((tab) => {
            const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
            return status?.dirty || status?.saving || status?.conflict
          })
          if (!results.every(Boolean) || stillUnsaved.length > 0) {
            workspaceMessage = `Could not save before moving: ${stillUnsaved.map((tab) => tab.path).join(', ')}. Resolve any errors or conflicts first.`
            return
          }
          movePrompt = null
        }

        workspaceMessage = automaticLinkUpdate ? 'Preparing link updates...' : 'Moving...'
        const plan = automaticLinkUpdate ? await planMoveLinks(api, id, source, destination) : null
        workspaceMessage = automaticLinkUpdate ? 'Moving and updating links...' : 'Moving...'
        const result = await api.commit_move(id, source, destination, plan?.snapshots ?? null, plan?.rewrites ?? [])
        moved = true
        movedDestination = result.destination

        const rewrittenByKey = new Map<string, string>()
        for (const note of plan?.rewrites ?? []) {
          const nextNotePath = rebaseMovedPath(note.path, source, result.destination)
          rewrittenByKey.set(notePathKey(nextNotePath), note.content)
        }
        const updatedKeys = new Set(result.updated.map((path) => notePathKey(path)))

        noteTabs = noteTabs.map((tab) => {
          if (!isPathUnderMove(tab.path, source)) return tab
          const nextPath = rebaseMovedPath(tab.path, source, result.destination)
          editors[tab.key]?.relocatePath(nextPath)
          return { ...tab, path: nextPath }
        })
        navHistory = navHistory.map((path) => rebaseMovedPath(path, source, result.destination))

        const prevExpanded = new Set(expandedFolders)
        const nextExpanded: string[] = []
        const addExpanded = (folder: string) => {
          if (folder && !nextExpanded.includes(folder)) nextExpanded.push(folder)
        }
        for (const folder of expandedFolders) {
          if (isPathUnderMove(folder, source)) addExpanded(rebaseMovedPath(folder, source, result.destination))
          else addExpanded(folder)
        }
        for (const parent of parentDirectories(result.destination)) addExpanded(parent)
        if (isDirectory && prevExpanded.has(source)) addExpanded(result.destination)
        expandedFolders = nextExpanded
        const syncErrors: string[] = []
        let folderSyncFailed = false
        for (const folder of nextExpanded) {
          if (!prevExpanded.has(folder)) {
            try { applySnapshot(await api.set_directory_visible(id, folder, true)) } catch (error) {
              folderSyncFailed = true
              console.error(error)
            }
          }
        }
        if (folderSyncFailed) syncErrors.push('Could not expand moved folders.')

        if (!(await updateOpenNotes(noteTabs, id))) {
          syncErrors.push('Could not update the open file list.')
        }
        await tick()
        for (const tab of noteTabs) {
          const key = notePathKey(tab.path)
          if (updatedKeys.has(key)) {
            await editors[tab.key]?.reloadAfterMove(rewrittenByKey.get(key))
          }
        }
        if (!(await syncTree())) {
          syncErrors.push('Could not refresh the file tree.')
        }
        const syncNote = syncErrors.length ? ` Interface sync issues: ${syncErrors.join(' ')}` : ''
        workspaceMessage = result.failures.length
          ? `Moved, but some notes could not be updated: ${result.failures.map((item) => `${item.path}: ${item.error}`).join('; ')}.${syncNote}`
          : (syncErrors.length
            ? `Moved to ${result.destination}, but the interface could not finish syncing: ${syncErrors.join(' ')}`
            : (automaticLinkUpdate ? `Moved. Updated links in ${result.updated.length} notes.` : 'Moved.'))
      } catch (error) {
        workspaceMessage = moved
          ? `Moved to ${movedDestination}, but the interface could not finish syncing: ${String(error)}`
          : `Could not complete the move: ${String(error)}`
        console.error(error)
      } finally {
        movePromptChoice = undefined
        movePrompt = null
        moving = false
        tabsLocked = false
        if (moved || deferredExternalCheck) {
          deferredExternalCheck = false
          await checkRegisteredNotes()
        }
      }
    })
  }
  async function changeSortMode(mode: SortMode) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    sortMenuOpen = false
    try {
      const snapshot = await api.set_tree_sort(id, mode)
      if (id !== workspaceId) return
      sortMode = mode
      workspaceMessage = ''
      applySnapshot(snapshot)
    } catch (error) {
      if (id === workspaceId) workspaceMessage = 'Could not change sorting.'
      console.error(error)
    }
  }
  async function saveCreationFolder() {
    const id = workspaceId
    if (!id) return
    try {
      const folder = creationFolderInput.trim() || '.'
      await window.pywebview?.api?.set_new_items_folder(id, folder)
      if (id !== workspaceId) return
      creationFolder = folder === '.' ? '' : folder
      creationFolderInput = folder
      folderSettingsMessage = 'Default folder saved.'
    } catch (error) { folderSettingsMessage = 'Choose an existing folder inside the workspace.'; console.error(error) }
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
        searchStatus = result.error ? 'Some folders could not be searched.' : result.truncated ? 'Showing the first 500 results.' : result.items.length ? '' : 'No matches.'
      } catch (error) { if (token === searchToken) searchStatus = 'Search failed.'; console.error(error) }
    }, 250)
  }
  async function openSearchResult(path: string, isDirectory: boolean, newTab = false) {
    if (!isDirectory) {
      await openFile(path, undefined, { newTab })
      return
    }
    const id = workspaceId
    const api = window.pywebview?.api
    if (!id || !api) return
    try {
      const parts = path.split('/')
      for (let i = 1; i <= parts.length; i++) {
        const folder = parts.slice(0, i).join('/')
        if (!expandedFolders.includes(folder)) {
          applySnapshot(await api.set_directory_visible(id, folder, true))
          if (id !== workspaceId) return
          expandedFolders = [...expandedFolders, folder]
        }
      }
      treeQuery = ''
      searchFiles()
    } catch (error) { searchStatus = 'Could not open the folder.'; console.error(error) }
  }
  async function refreshTree(path: string | null) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    try { applySnapshot(await api.refresh_tree(id, path)) }
    catch (error) { if (id === workspaceId) { workspaceMessage = 'Could not refresh the file tree.'; console.error(error) } }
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
  function buildVisibleTree(): TreeRow[] {
    const rows: TreeRow[] = []
    function addChildren(parent: string, depth: number) {
      for (const item of directories[parent]?.items ?? []) {
        const path = parent ? `${parent}/${item.name}` : item.name
        rows.push({ kind: 'item', path, item, depth })
        if (!item.is_directory || !expandedFolders.includes(path)) continue
        const dir = directories[path]
        if (dir?.items) addChildren(path, depth + 1)
        if (dir?.error) rows.push({ kind: 'status', path, message: `Refresh failed: ${dir.error}`, depth: depth + 1, error: true })
        else if ((!dir || dir.loading || dir.stale) && (!dir?.items || delayedRefreshes.includes(path))) rows.push({ kind: 'status', path, message: dir?.items ? 'Refreshing...' : 'Loading...', depth: depth + 1, error: false })
      }
    }
    addChildren('', 0)
    return rows
  }
</script>

<main class="app-shell">
  <header class="menu-bar" aria-label="Application menu">
    <div class="menu-items" aria-label="Menus">
      <button class="menu-sidebar-toggle" onclick={toggleFilePanel} aria-label="Toggle files panel" aria-pressed={filePanelOpen} title="Toggle files panel"><Icon name={filePanelOpen ? 'panel-left' : 'panel-left-closed'} /></button>
      <button class="menu-item" disabled title="This menu is not available yet">File</button>
      <button class="menu-item" disabled title="This menu is not available yet">Edit</button>
      <details class="view-menu" bind:open={viewMenuOpen}>
        <summary class="menu-item">View</summary>
        <PopupMenu class="view-menu-content" label="View options">
          <button class="popup-menu-item" disabled={!activeViewSettings} aria-pressed={activeViewSettings?.lineNumbers ?? false} onclick={() => toggleEditorViewSetting('lineNumbers')}>Line numbers{#if activeViewSettings?.lineNumbers}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
          <button class="popup-menu-item" disabled={!activeViewSettings} aria-pressed={activeViewSettings?.wordWrap ?? false} onclick={() => toggleEditorViewSetting('wordWrap')}>Word wrap{#if activeViewSettings?.wordWrap}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
        </PopupMenu>
      </details>
      <button class="menu-item" disabled title="This menu is not available yet">Navigate</button>
      <button class="menu-item" disabled title="This menu is not available yet">Help</button>
    </div>
    <button class="menu-sidebar-toggle menu-sidebar-toggle-right" onclick={toggleOutlinePanel} disabled={activeDocumentKind !== 'markdown'} aria-label="Toggle contents panel" aria-pressed={outlineOpen} title="Toggle contents panel"><Icon name={outlineOpen ? 'panel-right' : 'panel-right-closed'} /></button>
  </header>

  <div class="workspace-layout" class:files-hidden={!filePanelOpen} class:outline-open={showRightPanel} bind:clientWidth={layoutWidth} style:--files-width={`${panelWidths.files}px`} style:--contents-width={`${panelWidths.contents}px`}>
    <nav class="activity-bar" aria-label="Application tools">
      <button class="activity-button" class:active={filePanelOpen} onclick={() => filePanelOpen = true} aria-label="Files" aria-pressed={filePanelOpen} title="Files"><Icon name="folder" /></button>
      <button class="activity-button" disabled aria-label="Graph view" title="Graph view is not available yet"><Icon name="network" /></button>
      <button class="activity-button" disabled aria-label="Command palette" title="Command palette is not available yet"><Icon name="terminal" /></button>
      <div class="activity-spacer"></div>
      <details bind:open={settingsOpen} class="settings-menu">
        <summary class="activity-button" aria-label="Settings" title="Settings"><Icon name="settings" /></summary>
        <PopupMenu class="settings-content">
          <button class="popup-menu-item" aria-label="Open Settings" onclick={openSettingsTab}><span>Settings...</span></button>
          <div class="popup-menu-divider"></div>
          <label class="popup-menu-item quick-setting"><input type="checkbox" checked={editorPreferences.autosave} disabled={!editorPreferencesLoaded || editorPreferenceSaving.autosave} onchange={(event) => setEditorPreference('autosave', event.currentTarget)} /><span>Autosave</span>{#if editorPreferences.autosave}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</label>
          <label class="popup-menu-item quick-setting"><input type="checkbox" checked={editorPreferences.auto_reload} disabled={!editorPreferencesLoaded || editorPreferenceSaving.auto_reload} onchange={(event) => setEditorPreference('auto_reload', event.currentTarget)} /><span>Auto-reload unchanged notes</span>{#if editorPreferences.auto_reload}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</label>
          {#if settingsMessage}<p role="alert">{settingsMessage}</p>{/if}
        </PopupMenu>
      </details>
    </nav>

    {#if filePanelOpen}
      <aside class="file-tree" aria-label="Workspace file tree" inert={moving}>
        <div class="tree-heading">
          <h2>Files</h2>
          <div class="tree-actions">
            <details class="sort-control" bind:open={sortMenuOpen}>
              <summary aria-label="Sort files" aria-disabled={!workspaceId} title="Sort files" onclick={(event) => { if (!workspaceId) event.preventDefault() }}><Icon name="sort" /></summary>
              <PopupMenu class="sort-menu" label="Sort files">
                {#each [[{ mode: 'alphabetic', label: 'File name (A to Z)' }, { mode: 'alphabetic_desc', label: 'File name (Z to A)' }], [{ mode: 'modified', label: 'Modified time (new to old)' }, { mode: 'modified_asc', label: 'Modified time (old to new)' }], [{ mode: 'created', label: 'Created time (new to old)' }, { mode: 'created_asc', label: 'Created time (old to new)' }]] as group, index}
                  {#if index > 0}<div class="popup-menu-divider"></div>{/if}
                  {#each group as option}
                    {@const mode = option.mode as SortMode}
                    <button class="popup-menu-item" aria-pressed={sortMode === mode} onclick={() => changeSortMode(mode)}>{option.label}{#if sortMode === mode}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
                  {/each}
                {/each}
              </PopupMenu>
            </details>
            <button class="icon-button" onclick={() => refreshTree(null)} disabled={!workspaceId} aria-label="Refresh file tree" title="Refresh file tree"><Icon name="refresh" /></button>
            <button class="icon-button" disabled={!workspaceId || creating} onclick={() => createEntry('note')} aria-label="New note" title="New note"><Icon name="file-plus" /></button>
            <button class="icon-button" disabled={!workspaceId || creating} onclick={() => createEntry('folder')} aria-label="New folder" title="New folder"><Icon name="folder-plus" /></button>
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
                  onauxclick={(event) => { if (event.button === 1 && !result.is_directory && !isKnownExternalFile(result.path)) { event.preventDefault(); void openFile(result.path, undefined, { newTab: true }) } }}
                  oncontextmenu={(event) => result.is_directory ? openFolderContextMenu(event, result.path) : openFileContextMenu(event, result.path)}
                  onkeydown={(event) => handleContextKeydown(event, result.is_directory ? 'Folder actions' : 'File actions', () => result.is_directory ? folderContextItems(result.path) : fileContextItems(result.path))}
                ><Icon name={result.is_directory ? 'chevron-right' : fileIconFor(result.path)} class={result.is_directory ? '' : `file-icon-${fileIconFor(result.path)}`} /><span>{result.path}</span></button>
              {/each}
            </div>
          {:else}
          {#if watcherError}<p class="tree-alert" role="alert">File watcher: {watcherError}. Refresh manually.</p>{/if}
          {#if rootDirectory?.error}<p class="tree-alert" role="alert">{rootDirectory.error} <button class="text-button" onclick={() => refreshTree('')}>Retry</button></p>{/if}
          {#if rootDirectory?.loading && (rootDirectory.items ? delayedRefreshes.includes('') : showWorkspaceLoading)}<p class="tree-status-message" aria-live="polite">{rootDirectory.items ? 'Refreshing...' : 'Loading workspace...'}</p>{/if}
          {#if rootDirectory?.items?.length === 0 && !rootDirectory.loading}<p class="tree-status-message">This workspace is empty.</p>{/if}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="tree-viewport" bind:this={viewport} bind:clientHeight={viewportHeight} tabindex="-1" aria-label="Scrollable file tree" onscroll={handleTreeScroll} oncontextmenu={openTreeEmptyContextMenu} onkeydown={(event) => { if (event.target === event.currentTarget) handleContextKeydown(event, 'Workspace tree actions', treeEmptyContextItems) }}>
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
                          onclick={() => toggleFolder(row.path)}
                          oncontextmenu={(event) => openFolderContextMenu(event, row.path)}
                          onkeydown={(event) => { handleContextKeydown(event, 'Folder actions', () => folderContextItems(row.path)); if (!event.defaultPrevented) void handleTreeKeydown(event) }}
                          aria-expanded={expandedFolders.includes(row.path)}
                        >
                          <span class="tree-disclosure" class:collapsed={!expandedFolders.includes(row.path)}><Icon name={expandedFolders.includes(row.path) ? 'chevron-down' : 'chevron-right'} /></span>
                          <span class="tree-label" title={row.item.name}>{row.item.name}</span>
                        </button>
                      {:else}
                        <button
                          class="tree-file"
                          class:tree-note={isMarkdownPath(row.path)}
                          class:selected={Boolean(activeTab && notePathKey(row.path) === notePathKey(activeTab.path))}
                          aria-current={activeTab && notePathKey(row.path) === notePathKey(activeTab.path) ? 'true' : undefined}
                          title={row.item.name}
                          onclick={(event) => openFile(row.path, undefined, { newTab: event.ctrlKey || event.metaKey })}
                          onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(row.path)) event.preventDefault() }}
                          onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(row.path)) { event.preventDefault(); void openFile(row.path, undefined, { newTab: true }) } }}
                          oncontextmenu={(event) => openFileContextMenu(event, row.path)}
                          onkeydown={(event) => { handleContextKeydown(event, 'File actions', () => fileContextItems(row.path)); if (!event.defaultPrevented) void handleTreeKeydown(event) }}
                        >
                          <Icon name={fileIconFor(row.item.name)} class={`tree-icon file-icon-${fileIconFor(row.item.name)}`} />
                          <span class="tree-label">{row.item.name}</span>
                        </button>
                      {/if}
                    </div>
                  {:else}
                    <div class="tree-status" style={`padding-left: ${row.depth * 20}px`}>
                      <span title={row.message}>{row.message}</span> {#if row.error}<button class="text-button" onclick={() => refreshTree(row.path)} onkeydown={handleTreeKeydown}>Retry</button>{/if}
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
        <PanelResizeHandle side="left" width={panelWidths.files} onresize={(width) => resizePanel('left', width)} />
        <footer class="sidebar-footer">
          <details bind:this={workspacePicker} class="workspace-picker">
            <summary title={selectedWorkspace ?? 'Select workspace'}><span>{workspaceName || 'Select workspace'}</span><Icon name="chevron-down" size={16} /></summary>
            <PopupMenu class="workspace-picker-menu">
              <strong>Workspaces</strong>
              {#if workspacesLoaded && workspaces.length === 0}<p class="empty-workspaces">No saved workspaces.</p>{/if}
              {#each workspaces as workspace}
                <button class="popup-menu-item workspace-option" class:selected={selectedWorkspace === workspace} aria-label={workspace} aria-current={selectedWorkspace === workspace ? 'page' : undefined} onclick={() => selectWorkspace(workspace)} disabled={loadingWorkspace || moving || appearanceSaving} title={workspace}><span class="workspace-option-details"><span class="workspace-option-name">{workspaceLabel(workspace)}</span><span class="workspace-option-path">{workspace}</span></span>{#if selectedWorkspace === workspace}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</button>
              {/each}
            </PopupMenu>
          </details>
        </footer>
      </aside>
    {/if}

    <section class="document-host" aria-label="Open documents">
      {#if openTabs}
        <div class="document-tabs">
          <div class="document-tabs-list" role="tablist" aria-label="Open tabs">
            {#each noteTabs as tab (tab.key)}
              {@const tabName = tab.path.split(/[\\/]/).pop() ?? tab.path}
              {@const status = tabStatuses[tab.key]}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div class="document-tab" class:active={activeTabKey === tab.key} oncontextmenu={(event) => openTabContextMenu(event, tab.key, tab.path)}>
                <button
                  class="document-tab-select"
                  role="tab"
                  aria-selected={activeTabKey === tab.key}
                  title={tab.path}
                  disabled={tabsLocked}
                  onclick={() => activateNote(tab.key)}
                  onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
                  onauxclick={(event) => { if (event.button === 1 && !tabsLocked) { event.preventDefault(); void closeNoteTab(tab.key) } }}
                  onkeydown={(event) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(tab.key, tab.path))}
                >
                  <span class="document-tab-title">{tabName}</span>
                  {#if status?.conflict}
                    <span class="tab-dirty-indicator conflict" title={status.dirty ? 'Unsaved changes and external conflict' : 'File changed externally'} aria-label={status.dirty ? 'Unsaved changes and external conflict' : 'External conflict'}>●</span>
                  {:else if status?.dirty}
                    <span class="tab-dirty-indicator" title="Unsaved changes" aria-label="Unsaved changes">●</span>
                  {/if}
                </button>
                <button class="document-tab-close" aria-label={`Close ${tabName}`} title={`Close ${tab.path}`} disabled={tabsLocked} onclick={() => closeNoteTab(tab.key)}><Icon name="x" size={14} /></button>
              </div>
            {/each}
            {#if settingsTabOpen}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div class="document-tab settings-document-tab" class:active={settingsTabActive} oncontextmenu={(event) => openTabContextMenu(event, settingsTabKey)}>
                <button
                  class="document-tab-select"
                  role="tab"
                  aria-selected={settingsTabActive}
                  disabled={tabsLocked}
                  onclick={openSettingsTab}
                  onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
                  onauxclick={(event) => { if (event.button === 1 && !tabsLocked) { event.preventDefault(); closeSettingsTab() } }}
                  onkeydown={(event) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(settingsTabKey))}
                >Settings</button>
                <button class="document-tab-close" aria-label="Close Settings" title="Close Settings" disabled={tabsLocked} onclick={closeSettingsTab}><Icon name="x" size={14} /></button>
              </div>
            {/if}
          </div>
        </div>
        <div class="document-host-body" inert={Boolean(bulkClose || movePrompt)}>
          {#each noteTabs as tab (tab.key)}
            {#if tab.kind === 'markdown'}
              <NoteEditor
                bind:this={editors[tab.key]}
                tabKey={tab.key}
                notePath={tab.path}
                active={activeTabKey === tab.key}
                freezeEditors={tabsLocked}
                workspaceId={workspaceId ?? ''}
                {workspaceName}
                {editorPreferences}
                showLineNumbers={editorViewSettings.markdown.lineNumbers}
                wordWrap={editorViewSettings.markdown.wordWrap}
                readSurface={appearance.surface_mode}
                onSetReadSurface={(surface) => setAppearance({ surface_mode: surface })}
                pageWidth={appearance.page_width}
                {pageWidthPresets}
                onSetPageWidth={(width) => setAppearance({ page_width: width })}
                {canGoBack}
                {canGoForward}
                onNavigateBack={navigateBack}
                onNavigateForward={navigateForward}
                onRename={() => void renameEntry(tab.path, false)}
                onOpenFile={openFile}
                onStatusChange={updateTabStatus}
                onOutlineChange={updateTabOutline}
              />
            {:else}
              <TextEditor
                bind:this={editors[tab.key]}
                tabKey={tab.key}
                filePath={tab.path}
                takeInitialSnapshot={() => takeInitialSnapshot(tab.key)}
                active={activeTabKey === tab.key}
                freezeEditors={tabsLocked}
                workspaceId={workspaceId ?? ''}
                {workspaceName}
                {editorPreferences}
                showLineNumbers={editorViewSettings.text.lineNumbers}
                wordWrap={editorViewSettings.text.wordWrap}
                {canGoBack}
                {canGoForward}
                onNavigateBack={navigateBack}
                onNavigateForward={navigateForward}
                onRename={() => void renameEntry(tab.path, false)}
                onStatusChange={updateTabStatus}
              />
            {/if}
          {/each}
          {#if settingsTabOpen}
            <SettingsView
              active={settingsTabActive}
              {workspaceId}
              {appearance}
              {appearanceSaving}
              {editorPreferences}
              {editorPreferencesLoaded}
              {debugEnabled}
              {debugSaving}
              {debugMessage}
              {editorPreferenceSaving}
              {settingsMessage}
              bind:creationFolderInput
              {folderSettingsMessage}
              {blockedExtensions}
              {blockedMessage}
              {blockedSaving}
              {ready}
              connectionMessage={message}
              onSetAppearance={setAppearance}
              onSetEditorPreference={setEditorPreference}
              onSaveCreationFolder={saveCreationFolder}
              onUpdateBlockedExtensions={updateBlockedExtensions}
              onPing={ping}
              onSetDebug={setDebug}
            />
          {/if}
        </div>
      {:else if workspaceId}
        <section class="empty-state"><h2>No note selected</h2><p>Choose a Markdown file from the workspace tree.</p></section>
      {:else if selectedWorkspace}
        <section class="empty-state"><h2>No note selected</h2><p>Choose a workspace to see its files.</p></section>
      {:else if !loadingWorkspace}
        <section class="empty-state" aria-live="polite">
          <h2>Select a workspace</h2><p>Choose a workspace from the file panel.</p>
        </section>
      {/if}
      {#if unopenableFile}
        {@const blocked = unopenableFile}
        <div role="alert" class="workspace-notice-banner">
          <span>{blocked.message}</span>
          <span class="workspace-notice-actions">
            <button onclick={() => { void openTreeFile(blocked.path); unopenableFile = null }}>Open with default app</button>
            <button onclick={() => { unopenableFile = null }}>Dismiss</button>
          </span>
        </div>
      {/if}
      {#if workspaceMessage}<p role={workspaceMessage.startsWith('Could not') ? 'alert' : 'status'} class="workspace-message">{workspaceMessage}</p>{/if}
    </section>

    <OutlinePanel
      open={showRightPanel}
      noteKey={activeMarkdownKey}
      headings={activeOutline}
      width={panelWidths.contents}
      onResize={(width) => resizePanel('right', width)}
      onJump={jumpToHeading}
    />
  </div>
  <footer class="status-bar">
    <span>{selectedWorkspace ?? 'No workspace selected'}</span>
    <span>{selectedNote ?? 'No note open'} · {appearance.theme === 'warm-paper' ? 'Warm Paper' : 'Warm Charcoal'}</span>
  </footer>
  {#if bulkClose}
    <div class="bulk-close-backdrop">
      <div class="bulk-close-dialog" role="alertdialog" aria-modal="true" aria-labelledby="bulk-close-title" aria-describedby="bulk-close-description">
        <h2 id="bulk-close-title">Close open tabs?</h2>
        <p id="bulk-close-description">Choose what to do with unsaved edits before the tabs close.</p>
        {#if bulkClose.paths.length}
          <ul class="bulk-close-list">{#each bulkClose.paths as path}<li>{path}</li>{/each}</ul>
        {:else if bulkClose.busy}
          <p class="bulk-close-wait">Finishing a save already in progress…</p>
        {/if}
        {#if bulkClose.error}<p class="bulk-close-error" role="alert">{bulkClose.error}</p>{/if}
        {#if !bulkClose.cancelable}<p class="bulk-close-wait" aria-live="polite">Closing note tabs…</p>
        {:else if bulkClose.busy && bulkClose.paths.length}<p class="bulk-close-wait" aria-live="polite">Saving open notes…</p>{/if}
        <div class="bulk-close-actions">
          <button class="text-button" disabled={!bulkClose.cancelable} onclick={() => chooseBulkClose('cancel')}>Cancel</button>
          <button class="text-button" disabled={bulkClose.busy || !bulkClose.paths.length} onclick={() => chooseBulkClose('discard')}>Discard all</button>
          <button class="primary-button" disabled={bulkClose.busy || !bulkClose.paths.length} onclick={() => chooseBulkClose('save')}>Save all</button>
        </div>
      </div>
    </div>
  {/if}
  {#if movePrompt}
    <div class="bulk-close-backdrop">
      <div class="bulk-close-dialog move-prompt-dialog" role="alertdialog" aria-modal="true" aria-labelledby="move-prompt-title" aria-describedby="move-prompt-description">
        <h2 id="move-prompt-title">Save changes before moving?</h2>
        <p id="move-prompt-description">Save unsaved changes in these open files before continuing, or cancel the move.</p>
        <ul class="bulk-close-list">{#each movePrompt.paths as path}<li>{path}</li>{/each}</ul>
        {#if movePrompt.error}<p class="bulk-close-error" role="alert">{movePrompt.error}</p>{/if}
        {#if movePrompt.busy}<p class="bulk-close-wait" aria-live="polite">Saving open files…</p>{/if}
        <div class="bulk-close-actions">
          <button class="text-button" disabled={movePrompt.busy} onclick={() => chooseMovePrompt('cancel')}>Cancel</button>
          <button class="primary-button" disabled={movePrompt.busy} onclick={() => chooseMovePrompt('save')}>Save and continue</button>
        </div>
      </div>
    </div>
  {/if}
  <ContextMenu
    open={Boolean(contextMenu)}
    x={contextMenu?.x ?? 0}
    y={contextMenu?.y ?? 0}
    label={contextMenu?.label ?? 'Context menu'}
    items={contextMenu?.items ?? []}
    onClose={closeContextMenu}
  />
</main>
