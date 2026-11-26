<script module lang="ts">
  import type {
    AppearanceFonts,
    AppearanceFontSizes,
    AppearanceFontWeights,
    AppearancePatch,
    AppearanceView,
    DeletionMode,
    DocumentKind,
    EditorPreferences,
    EditorStatus,
    EditorViewSettings,
    FlatOutlineHeading,
    LoadedFileSnapshot,
    PageWidthPreset,
    SupportedDeletionMode,
    SurfaceMode,
    TextFileReadResult,
  } from './sharedTypes'

  import type { DirectorySnapshot, SortMode, TreeContextTarget } from './FileTreePanel.svelte'

  type TreeSnapshot = {
    workspace_id: string; revision: number; directories: DirectorySnapshot[]
    watcher_error: string | null
  }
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
    choose_workspace_directory: () => Promise<string | null>
    add_workspace: (path: string) => Promise<string[]>
    remove_workspace: (path: string) => Promise<string[]>
    relocate_workspace: (oldPath: string, newPath: string) => Promise<string[]>
    set_editor_preference: (name: string, value: boolean) => Promise<void>
    get_workspace_settings: (path: string) => Promise<{ automatic_link_update: boolean; appearance: WorkspaceAppearance; new_notes_folder: string; deletion_mode?: DeletionMode }>
    set_new_items_folder: (id: string, folder: string) => Promise<void>
    set_deletion_mode?: (id: string, mode: SupportedDeletionMode) => Promise<void>
    delete_entry?: (id: string, path: string, expectedMode: SupportedDeletionMode) => Promise<{ path: string; is_directory: boolean; mode: string; warning: string | null }>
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
  import FileTreePanel from './FileTreePanel.svelte'
  import PaneTabBar, { type PaneTabEntry } from './PaneTabBar.svelte'
  import { fileIconFor as classifyFileIcon, isFileIconId } from './fileIcons'
  import { setFileIconColors } from './fileIconColors'
  import NoteEditor from './NoteEditor.svelte'
  import TextEditor from './TextEditor.svelte'
  import OutlinePanel from './OutlinePanel.svelte'
  import SettingsView from './SettingsView.svelte'
  import {
    activateTab,
    activeKeyOfFocusedPane,
    collapseSplit,
    createSplitLayout,
    findTabPane,
    focusPane,
    moveTabToPane,
    openTabInFocusedPane,
    openTabInSplit,
    removeTabs,
    type PaneId,
    type SplitLayoutState,
  } from './splitLayout'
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
  let workspaceListBusy = $state(false)
  type WorkspaceNoticeKind = 'info' | 'progress' | 'warning' | 'error'
  let workspaceNotice = $state<{ text: string; kind: WorkspaceNoticeKind } | null>(null)
  function setWorkspaceMessage(text: string, kind: WorkspaceNoticeKind = 'error') {
    workspaceNotice = text ? { text, kind } : null
  }
  function clearWorkspaceMessage() {
    workspaceNotice = null
  }
  // Keep progress visible until the operation finishes; completed notices expire.
  $effect(() => {
    const current = workspaceNotice
    if (!current || current.kind === 'progress') return
    const timer = window.setTimeout(() => {
      if (workspaceNotice === current) workspaceNotice = null
    }, current.kind === 'info' ? 5000 : 12000)
    return () => window.clearTimeout(timer)
  })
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
  let splitLayout = $state<SplitLayoutState>(createSplitLayout())
  let splitRatio = $state(0.5)
  let splitHostEl = $state<HTMLDivElement | null>(null)
  let activeTabKey = $derived(activeKeyOfFocusedPane(splitLayout))
  let splitOpen = $derived(splitLayout.splitOpen)
  let focusedPane = $derived(splitLayout.focusedPane)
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
  let activeFileKey = $derived(activeTab ? notePathKey(activeTab.path) : null)
  let activeDocumentKind = $derived<DocumentKind | null>(activeTab?.kind ?? null)
  let activeViewSettings = $derived(activeDocumentKind ? editorViewSettings[activeDocumentKind] : null)
  function workspaceLabel(path: string): string { return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path }
  let workspaceName = $derived(selectedWorkspace ? workspaceLabel(selectedWorkspace) : '')
  let navHistory = $state<string[]>([])
  let navIndex = $state(-1)
  let canGoBack = $derived(navIndex > 0)
  let canGoForward = $derived(navIndex >= 0 && navIndex < navHistory.length - 1)
  let settingsTabActive = $derived(
    splitLayout.panes.left.activeKey === settingsTabKey
    || (splitLayout.splitOpen && splitLayout.panes.right.activeKey === settingsTabKey),
  )
  let openTabs = $derived(noteTabs.length > 0 || settingsTabOpen)
  function isTabVisible(key: string): boolean {
    return splitLayout.panes.left.activeKey === key
      || (splitLayout.splitOpen && splitLayout.panes.right.activeKey === key)
  }
  function paneEntries(pane: PaneId): PaneTabEntry[] {
    const byKey = new Map(noteTabs.map((tab) => [tab.key, tab]))
    const entries: PaneTabEntry[] = []
    for (const key of splitLayout.panes[pane].tabKeys) {
      if (key === settingsTabKey) {
        if (settingsTabOpen) entries.push({ kind: 'settings', key })
        continue
      }
      const tab = byKey.get(key)
      if (!tab) continue
      const title = tab.path.split(/[\\/]/).pop() ?? tab.path
      entries.push({
        kind: 'document',
        key: tab.key,
        path: tab.path,
        title,
        icon: fileIconFor(title),
        status: tabStatuses[tab.key],
      })
    }
    return entries
  }
  let leftPaneTabs = $derived(paneEntries('left'))
  let rightPaneTabs = $derived(splitOpen ? paneEntries('right') : [])
  let activeMarkdownKey = $derived(activeTab?.kind === 'markdown' ? activeTab.key : null)
  let activeOutline = $derived(activeMarkdownKey ? tabOutlines[activeMarkdownKey] : undefined)
  let showRightPanel = $derived(activeTab?.kind === 'markdown' && outlineOpen)
  let filesWidth = $state(264)
  let contentsWidth = $state(224)
  let layoutWidth = $state(0)
  const activityWidth = 42
  const minimumEditorWidth = 300
  const minimumSplitEditorWidth = 366
  const minimumFilesWidth = 180
  const minimumContentsWidth = 160
  let effectiveMinimumEditorWidth = $derived(splitOpen ? minimumSplitEditorWidth : minimumEditorWidth)
  // Preserve the chosen widths while the available space temporarily constrains the panels.
  let panelWidths = $derived.by(() => {
    if (layoutWidth <= 720) return { files: filesWidth, contents: contentsWidth }
    const available = Math.max(0, layoutWidth - activityWidth - effectiveMinimumEditorWidth)
    const files = filePanelOpen
      ? Math.max(0, Math.min(filesWidth, available - (showRightPanel ? minimumContentsWidth : 0)))
      : 0
    const contents = showRightPanel ? Math.max(0, Math.min(contentsWidth, available - files)) : 0
    return { files, contents }
  })

  function resizePanel(side: 'left' | 'right', width: number) {
    const available = Math.max(0, layoutWidth - activityWidth - effectiveMinimumEditorWidth)
    if (side === 'left') {
      filesWidth = Math.max(minimumFilesWidth, Math.min(width, available - panelWidths.contents))
    } else {
      contentsWidth = Math.max(minimumContentsWidth, Math.min(width, available - panelWidths.files))
    }
  }
  let latestRevision = -1
  let sortMode = $state<SortMode>('alphabetic')
  let directories = $state.raw<Record<string, DirectorySnapshot>>({})
  let expandedFolders = $state<string[]>([])
  let creationFolder = $state('')
  let creationFolderInput = $state('.')
  let folderSettingsMessage = $state('')
  let deletionMode = $state<DeletionMode>('recycle_bin')
  let deletionModeSaving = $state(false)
  let deletionModeMessage = $state('')
  let deletePrompt = $state<{ path: string; isDirectory: boolean; mode: SupportedDeletionMode; dirtyPaths: string[]; busy: boolean } | null>(null)
  let deletePromptChoice: ((choice: 'confirm' | 'cancel') => void) | undefined
  let deleteDialogEl = $state<HTMLDivElement | null>(null)
  let deleteDialogCancelButton = $state<HTMLButtonElement | null>(null)
  let creating = $state(false)
  let moving = $state(false)
  let automaticLinkUpdate = true
  let watcherError = $state<string | null>(null)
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
    catch (error) { setWorkspaceMessage('Could not load workspaces.'); console.error(error) }
  }

  async function manageWorkspace(action: 'add' | 'remove' | 'relocate', path = '') {
    const api = window.pywebview?.api
    if (!api || workspaceListBusy || loadingWorkspace || moving || appearanceSaving || deletionModeSaving) return
    const isActive = Boolean(selectedWorkspace && notePathKey(path) === notePathKey(selectedWorkspace))
    if (action === 'remove' && !window.confirm('Remove this workspace from the list? Its files will not be deleted.')) return
    if (action === 'relocate' && isActive) {
      setWorkspaceMessage('Switch workspaces before changing this workspace path.', 'warning')
      return
    }
    workspaceListBusy = true
    try {
      if (action === 'remove') {
        workspaces = await api.remove_workspace(path)
        setWorkspaceMessage(
          isActive
            ? 'Removed from saved workspaces. It will stay open until you switch workspaces.'
            : 'Workspace removed from the list.',
          'info',
        )
      } else {
        const selected = await api.choose_workspace_directory()
        if (!selected) return
        workspaces = action === 'add'
          ? await api.add_workspace(selected)
          : await api.relocate_workspace(path, selected)
        setWorkspaceMessage(action === 'add' ? 'Workspace added.' : 'Workspace path updated.', 'info')
      }
    } catch (error) {
      setWorkspaceMessage(`Could not update workspaces: ${String(error)}`, 'error')
    } finally { workspaceListBusy = false }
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
      setWorkspaceMessage('Could not update the open file list.')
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
      clearWorkspaceMessage()
      const markdown = isMarkdownPath(path)
      if (!markdown && isKnownExternalFile(path)) {
        if (historyIndex === undefined) await openTreeFile(path)
        else removeUnavailableHistoryItem(historyIndex)
        return
      }
      const pathKey = notePathKey(path)
      const existing = noteTabs.find((tab) => notePathKey(tab.path) === pathKey)
      if (existing) {
        splitLayout = activateTab(splitLayout, existing.key)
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
            if (requestedWorkspaceId === workspaceId) setWorkspaceMessage('Could not open the file.')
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
        splitLayout = openTabInFocusedPane(splitLayout, key, canReplace && currentTab ? currentTab.key : null)
        if (historyIndex === undefined) recordNavigation(path)
        else navIndex = historyIndex
      } finally { tabsLocked = false }
      await checkRegisteredNotes()
      if (fragment && kind === 'markdown') await editors[key]?.navigateToFragment?.(fragment)
    })
  }

  function recordFocusedTabNavigation(layout: SplitLayoutState = splitLayout) {
    const focusedKey = activeKeyOfFocusedPane(layout)
    if (!focusedKey || focusedKey === settingsTabKey) return
    const tab = noteTabs.find((item) => item.key === focusedKey)
    if (tab) recordNavigation(tab.path)
  }

  function handleFocusPane(pane: PaneId) {
    if (tabsLocked) return
    const nextLayout = focusPane(splitLayout, pane)
    if (nextLayout === splitLayout) return
    splitLayout = nextLayout
    recordFocusedTabNavigation(nextLayout)
  }

  function activateNote(key: string) {
    void serializeTabAction(async () => {
      if (tabsLocked) return
      if (key === settingsTabKey) {
        if (!settingsTabOpen) return
        splitLayout = activateTab(splitLayout, settingsTabKey)
        return
      }
      const tab = noteTabs.find((item) => item.key === key)
      if (!tab) return
      splitLayout = activateTab(splitLayout, key)
      recordNavigation(tab.path)
    })
  }

  function openSplitForTab(key: string) {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const result = openTabInSplit(splitLayout, key)
      if (!result.ok) {
        setWorkspaceMessage(result.reason, 'warning')
        return
      }
      splitLayout = result.state
      recordFocusedTabNavigation(result.state)
    })
  }

  function moveTabAcrossPanes(key: string, targetPane: PaneId) {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const result = moveTabToPane(splitLayout, key, targetPane)
      if (!result.ok) {
        setWorkspaceMessage(result.reason, 'warning')
        return
      }
      splitLayout = result.state
      recordFocusedTabNavigation(result.state)
    })
  }

  function closeSplitView() {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const result = collapseSplit(splitLayout)
      if (!result.ok) {
        setWorkspaceMessage(result.reason, 'warning')
        return
      }
      splitLayout = result.state
      recordFocusedTabNavigation(result.state)
    })
  }

  function beginSplitResize(event: PointerEvent) {
    if (event.button !== 0 || !splitHostEl) return
    event.preventDefault()
    const host = splitHostEl
    const onMove = (moveEvent: PointerEvent) => {
      const rect = host.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = (moveEvent.clientX - rect.left) / rect.width
      splitRatio = Math.min(0.8, Math.max(0.2, ratio))
    }
    const onStop = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onStop)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onStop)
  }

  function handleSplitResizeKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      splitRatio = Math.max(0.2, +(splitRatio - 0.05).toFixed(2))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      splitRatio = Math.min(0.8, +(splitRatio + 0.05).toFixed(2))
    }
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
        splitLayout = removeTabs(splitLayout, new Set([settingsTabKey]), options.nextActiveKey)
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
        setWorkspaceMessage('The open file list could not be cleared. Open tabs are still open.')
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
      const keysToRemove = new Set(targetKeys)
      if (options.closeSettings) keysToRemove.add(settingsTabKey)
      splitLayout = removeTabs(splitLayout, keysToRemove, options.nextActiveKey)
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
      const pane = findTabPane(splitLayout, keepKey)
      const paneKeys = pane ? splitLayout.panes[pane].tabKeys : noteTabs.map((tab) => tab.key)
      const otherKeys = paneKeys.filter((key) => key !== keepKey)
      const targetKeys = new Set(otherKeys.filter((key) => key !== settingsTabKey))
      const closeSettings = otherKeys.includes(settingsTabKey)
      if (await closeTabsInMutation(targetKeys, { closeSettings, nextActiveKey: keepKey })) {
        await checkRegisteredNotes()
      }
    })
  }

  async function closeTabsToRight(fromKey: string) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const pane = findTabPane(splitLayout, fromKey)
      if (!pane) return
      const paneKeys = splitLayout.panes[pane].tabKeys
      const index = paneKeys.indexOf(fromKey)
      if (index === -1) return
      const rightKeys = paneKeys.slice(index + 1)
      const targetKeys = new Set(rightKeys.filter((key) => key !== settingsTabKey))
      const closeSettings = rightKeys.includes(settingsTabKey)
      if (await closeTabsInMutation(targetKeys, { closeSettings, nextActiveKey: fromKey })) {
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
      const pane = findTabPane(splitLayout, key)
      const previousFocusedPane = splitLayout.focusedPane
      const previousPaneActive = pane ? splitLayout.panes[pane].activeKey : null
      const needsPrompt = instance.hasUnsavedWork() || Boolean(tabStatuses[key]?.dirty || tabStatuses[key]?.saving)
      if (needsPrompt) {
        splitLayout = activateTab(splitLayout, key)
        await tick()
      }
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
        const afterRemove = removeTabs(
          splitLayout,
          new Set([key]),
          previousPaneActive && previousPaneActive !== key ? previousPaneActive : null,
        )
        splitLayout = afterRemove.splitOpen ? focusPane(afterRemove, previousFocusedPane) : afterRemove
        await checkRegisteredNotes()
      } finally {
        tabsLocked = false
        recordFocusedTabNavigation()
      }
    })
  }

  function openSettingsTab() {
    settingsOpen = false
    void serializeTabAction(async () => {
      if (tabsLocked) return
      settingsTabOpen = true
      splitLayout = openTabInFocusedPane(splitLayout, settingsTabKey)
    })
  }

  function closeSettingsTab() {
    void serializeTabAction(async () => {
      if (tabsLocked) return
      settingsTabOpen = false
      splitLayout = removeTabs(splitLayout, new Set([settingsTabKey]))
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
    catch (error) { setWorkspaceMessage('Could not open the file.'); console.error(error) }
  }
  async function revealTreeEntry(path: string) {
    const api = window.pywebview?.api
    if (!api?.reveal_workspace_file || !workspaceId) return
    try { await api.reveal_workspace_file(workspaceId, path) }
    catch (error) { setWorkspaceMessage('Could not reveal the item in Explorer.'); console.error(error) }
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
  function isProtectedPath(path: string): boolean {
    const normalized = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!normalized || normalized === '.') return true
    return normalized.split('/')[0].toLowerCase() === '.acornwiki'
  }
  function fileContextItems(path: string): ContextMenuItem[] {
    return [
      { kind: 'action', id: 'open', label: 'Open', disabled: tabsLocked, onSelect: () => void openFile(path) },
      { kind: 'action', id: 'open-new-tab', label: 'Open in new tab', disabled: tabsLocked, onSelect: () => openFileInNewTabFromMenu(path) },
      { kind: 'action', id: 'open-default', label: 'Open with default app', onSelect: () => void openTreeFile(path) },
      { kind: 'action', id: 'reveal', label: 'Reveal in Explorer', onSelect: () => void revealTreeEntry(path) },
      { kind: 'divider' },
      { kind: 'action', id: 'rename', label: 'Rename', disabled: tabsLocked || moving, onSelect: () => void renameEntry(path, false) },
      { kind: 'action', id: 'move', label: 'Move', disabled: tabsLocked || moving, onSelect: () => void moveEntry(path, false) },
      { kind: 'divider' },
      { kind: 'action', id: 'delete', label: 'Delete', disabled: tabsLocked || moving || deletionModeSaving || isProtectedPath(path), onSelect: () => void deleteEntry(path, false) },
    ]
  }
  function folderContextItems(path: string): ContextMenuItem[] {
    return [
      { kind: 'action', id: 'new-note', label: 'New note', disabled: creating || moving, onSelect: () => void createEntry('note', path) },
      { kind: 'action', id: 'new-folder', label: 'New folder', disabled: creating || moving, onSelect: () => void createEntry('folder', path) },
      { kind: 'action', id: 'reveal', label: 'Reveal in Explorer', onSelect: () => void revealTreeEntry(path) },
      { kind: 'divider' },
      { kind: 'action', id: 'rename', label: 'Rename', disabled: tabsLocked || moving, onSelect: () => void renameEntry(path, true) },
      { kind: 'action', id: 'move', label: 'Move', disabled: tabsLocked || moving, onSelect: () => void moveEntry(path, true) },
      { kind: 'divider' },
      { kind: 'action', id: 'delete', label: 'Delete', disabled: tabsLocked || moving || deletionModeSaving || isProtectedPath(path), onSelect: () => void deleteEntry(path, true) },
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
    const pane = findTabPane(splitLayout, key) ?? 'left'
    const paneKeys = splitLayout.panes[pane].tabKeys
    const tabIndex = paneKeys.indexOf(key)
    const hasRightTabs = tabIndex !== -1 && tabIndex < paneKeys.length - 1
    const items: ContextMenuItem[] = [
      { kind: 'action', id: 'close', label: 'Close', disabled: tabsLocked, onSelect: () => { if (isSettings) closeSettingsTab(); else void closeNoteTab(key) } },
      { kind: 'action', id: 'close-others', label: 'Close others', disabled: tabsLocked || paneKeys.length <= 1, onSelect: () => void closeOtherTabs(key) },
      { kind: 'action', id: 'close-right', label: 'Close to the right', disabled: tabsLocked || !hasRightTabs, onSelect: () => void closeTabsToRight(key) },
      { kind: 'action', id: 'close-all', label: 'Close all', disabled: tabsLocked || totalTabs === 0, onSelect: () => void closeAllOpenTabs() },
    ]
    items.push({ kind: 'divider' })
    if (!splitOpen) {
      items.push({
        kind: 'action',
        id: 'open-split',
        label: 'Open in split view',
        disabled: tabsLocked || moving || totalTabs <= 1,
        onSelect: () => openSplitForTab(key),
      })
    } else {
      items.push({
        kind: 'action',
        id: pane === 'left' ? 'move-right-pane' : 'move-left-pane',
        label: pane === 'left' ? 'Move to right pane' : 'Move to left pane',
        disabled: tabsLocked || moving,
        onSelect: () => moveTabAcrossPanes(key, pane === 'left' ? 'right' : 'left'),
      })
      items.push({
        kind: 'action',
        id: 'close-split',
        label: 'Close split view',
        disabled: tabsLocked || moving,
        onSelect: () => closeSplitView(),
      })
    }
    if (!isSettings && filePath) {
      items.push({ kind: 'divider' })
      items.push({ kind: 'action', id: 'rename', label: 'Rename', disabled: tabsLocked || moving, onSelect: () => void renameEntry(filePath, false) })
      items.push({ kind: 'action', id: 'move', label: 'Move', disabled: tabsLocked || moving, onSelect: () => void moveEntry(filePath, false) })
      items.push({ kind: 'divider' })
      items.push({ kind: 'action', id: 'reveal', label: 'Reveal in Explorer', onSelect: () => void revealTreeEntry(filePath) })
    }
    return items
  }
  function handleTreeContextMenu(target: TreeContextTarget, x: number, y: number, trigger: HTMLElement) {
    if (target.kind === 'file') {
      showContextMenu(x, y, 'File actions', fileContextItems(target.path), trigger)
    } else if (target.kind === 'folder') {
      showContextMenu(x, y, 'Folder actions', folderContextItems(target.path), trigger)
    } else if (workspaceId) {
      showContextMenu(x, y, 'Workspace tree actions', treeEmptyContextItems(), trigger)
    }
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
      if (!api || appearanceSaving || deletionModeSaving || moving) return
      if (!(await closeAllTabsInMutation())) return
      if (workspacePicker) workspacePicker.open = false
      loadingWorkspace = true
      clearWorkspaceMessage()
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
      deletionMode = 'recycle_bin'
      deletionModeSaving = false
      deletionModeMessage = ''
      sortMode = 'alphabetic'
      try {
        const preferences = await api.get_workspace_settings(path)
        const snapshot = await api.open_workspace(path)
        workspaceId = snapshot.workspace_id
        selectedWorkspace = path
        automaticLinkUpdate = preferences.automatic_link_update !== false
        creationFolder = !preferences.new_notes_folder || preferences.new_notes_folder === '.' ? '' : preferences.new_notes_folder
        creationFolderInput = preferences.new_notes_folder || '.'
        deletionMode = preferences.deletion_mode === 'permanent' || preferences.deletion_mode === 'custom_folder'
          ? preferences.deletion_mode
          : 'recycle_bin'
        appearance = normalizeAppearance(preferences.appearance)
        committedAppearance = appearance
        pendingAppearancePatches = []
        applySnapshot(snapshot)
        await syncTree()
      } catch (error) {
        setWorkspaceMessage(`Could not open workspace: ${path}. Check the folder and its settings.`)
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
    clearWorkspaceMessage()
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
          if (!settingsTabActive) setWorkspaceMessage('Could not save appearance settings.')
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
    } catch (error) { if (id === workspaceId) { setWorkspaceMessage('Could not update the folder.'); console.error(error) } }
  }
  async function createEntry(kind: 'note' | 'folder', targetFolder = creationFolder) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id || creating) return
    const name = window.prompt(kind === 'note' ? 'New note name:' : 'New folder name:')
    if (name === null) return
    creating = true
    clearWorkspaceMessage()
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
      if (id === workspaceId) setWorkspaceMessage('Could not create the item. Check its name, location, and whether it already exists.')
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
      setWorkspaceMessage('Name cannot be empty.')
      return
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      setWorkspaceMessage('Rename cannot contain path separators. Use Move to change folders.')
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
      setWorkspaceMessage('Destination path cannot be empty.')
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
          setWorkspaceMessage(sourceKind === 'markdown'
            ? 'A Markdown note must keep its .md extension.'
            : (destKind === 'markdown'
              ? 'A non-Markdown file cannot be renamed to .md.'
              : 'Cannot change between text and external file types.'))
          return
        }
      }
      moving = true
      tabsLocked = true
      deferredExternalCheck = false
      clearWorkspaceMessage()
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
            setWorkspaceMessage(`Could not save before moving: ${stillUnsaved.map((tab) => tab.path).join(', ')}. Resolve any errors or conflicts first.`)
            return
          }
          movePrompt = null
        }

        setWorkspaceMessage(automaticLinkUpdate ? 'Preparing link updates...' : 'Moving...', 'progress')
        const plan = automaticLinkUpdate ? await planMoveLinks(api, id, source, destination) : null
        setWorkspaceMessage(automaticLinkUpdate ? 'Moving and updating links...' : 'Moving...', 'progress')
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
        if (result.failures.length) {
          setWorkspaceMessage(
            `Moved, but some notes could not be updated: ${result.failures.map((item) => `${item.path}: ${item.error}`).join('; ')}.${syncNote}`,
            'warning',
          )
        } else if (syncErrors.length) {
          setWorkspaceMessage(
            `Moved to ${result.destination}, but the interface could not finish syncing: ${syncErrors.join(' ')}`,
            'warning',
          )
        } else {
          setWorkspaceMessage(
            automaticLinkUpdate ? `Moved. Updated links in ${result.updated.length} notes.` : 'Moved.',
            'info',
          )
        }
      } catch (error) {
        if (moved) {
          setWorkspaceMessage(
            `Moved to ${movedDestination}, but the interface could not finish syncing: ${String(error)}`,
            'warning',
          )
        } else {
          setWorkspaceMessage(`Could not complete the move: ${String(error)}`, 'error')
        }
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
  function chooseDeletePrompt(choice: 'confirm' | 'cancel') {
    const resolve = deletePromptChoice
    deletePromptChoice = undefined
    resolve?.(choice)
  }

  function handleDeleteDialogKeydown(event: KeyboardEvent) {
    if (!deletePrompt) return
    if (event.key === 'Escape') {
      if (!deletePrompt.busy) {
        event.preventDefault()
        event.stopPropagation()
        chooseDeletePrompt('cancel')
      }
      return
    }
    if (event.key === 'Tab' && deleteDialogEl) {
      const focusable = Array.from(deleteDialogEl.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      if (!focusable.length) return
      const currentIndex = focusable.indexOf(document.activeElement as HTMLButtonElement)
      event.preventDefault()
      const nextIndex = event.shiftKey
        ? (currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1)
        : (currentIndex === -1 || currentIndex >= focusable.length - 1 ? 0 : currentIndex + 1)
      focusable[nextIndex].focus()
    }
  }

  async function setDeletionMode(mode: SupportedDeletionMode) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api?.set_deletion_mode || !id || deletionModeSaving || moving || tabsLocked) return
    deletionModeSaving = true
    deletionModeMessage = ''
    try {
      await api.set_deletion_mode(id, mode)
      if (id !== workspaceId) return
      deletionMode = mode
      deletionModeMessage = 'Deletion mode saved.'
    } catch (error) {
      if (id === workspaceId) deletionModeMessage = 'Could not save deletion mode.'
      console.error(error)
    } finally {
      if (id === workspaceId) deletionModeSaving = false
    }
  }

  async function deleteEntry(targetPath: string, isDirectory: boolean) {
    const requestedWorkspaceId = workspaceId
    const normalized = targetPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!requestedWorkspaceId || moving || tabsLocked || deletionModeSaving || deletePrompt || bulkClose || movePrompt) return
    if (isProtectedPath(normalized)) {
      setWorkspaceMessage('Workspace settings folder cannot be deleted.')
      return
    }
    if (deletionMode !== 'recycle_bin' && deletionMode !== 'permanent') {
      setWorkspaceMessage('Custom trash folder deletion is not supported yet. Choose System recycle bin or Permanently delete in Settings.')
      return
    }
    const activeMode: SupportedDeletionMode = deletionMode
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return serializeTabAction(async () => {
      const api = window.pywebview?.api
      const id = requestedWorkspaceId
      if (!api?.delete_entry || !id || id !== workspaceId || moving || tabsLocked || deletionModeSaving) return
      moving = true
      tabsLocked = true
      deferredExternalCheck = false
      clearWorkspaceMessage()
      let deleted = false
      const displayName = normalized.split('/').pop() ?? normalized
      try {
        await tick()
        const matchesDeleted = (candidate: string) => (
          isDirectory
            ? isPathUnderMove(candidate, normalized)
            : notePathKey(candidate) === notePathKey(normalized)
        )
        const affectedTabs = noteTabs.filter((tab) => matchesDeleted(tab.path))
        if (affectedTabs.length) {
          await Promise.all(affectedTabs.map((tab) => editors[tab.key]?.waitForLoad()))
          const inFlight = affectedTabs.filter((tab) => editors[tab.key]?.closeStatus().saving)
          if (inFlight.length) {
            await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
          }
          await tick()
        }
        const dirtyTabs = affectedTabs.filter((tab) => {
          const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
          return status?.dirty || status?.saving || status?.conflict
        })

        deletePrompt = {
          path: normalized,
          isDirectory,
          mode: activeMode,
          dirtyPaths: dirtyTabs.map((tab) => tab.path),
          busy: false,
        }
        await tick()
        deleteDialogCancelButton?.focus()
        const choice = await new Promise<'confirm' | 'cancel'>((resolve) => { deletePromptChoice = resolve })
        if (choice === 'cancel') return

        deletePrompt = { ...deletePrompt, busy: true }
        const result = await api.delete_entry(id, normalized, activeMode)
        deleted = true
        deletePrompt = null

        const removedKeys = new Set(affectedTabs.map((tab) => tab.key))
        if (removedKeys.size > 0) {
          await Promise.all(affectedTabs.map((tab) => editors[tab.key]?.discardForClose()))
          const remainingTabs = noteTabs.filter((tab) => !removedKeys.has(tab.key))
          noteTabs = remainingTabs
          for (const key of removedKeys) {
            delete tabStatuses[key]
            delete tabOutlines[key]
          }
          splitLayout = removeTabs(splitLayout, removedKeys)
        }

        expandedFolders = expandedFolders.filter((folder) => !matchesDeleted(folder))
        if (creationFolder && matchesDeleted(creationFolder) && !result.warning) {
          creationFolder = ''
          creationFolderInput = '.'
        }

        const syncErrors: string[] = []
        if (!(await updateOpenNotes(noteTabs, id))) {
          syncErrors.push('Could not update the open file list.')
        }
        await tick()
        if (!(await syncTree())) {
          syncErrors.push('Could not refresh the file tree.')
        }

        const syncNote = syncErrors.length ? ` Interface sync issues: ${syncErrors.join(' ')}` : ''
        if (result.warning) {
          setWorkspaceMessage(`${result.warning}${syncNote}`, 'warning')
        } else if (syncErrors.length) {
          setWorkspaceMessage(
            `Deleted "${displayName}", but the interface could not finish syncing: ${syncErrors.join(' ')}`,
            'warning',
          )
        } else {
          setWorkspaceMessage(
            result.mode === 'permanent'
              ? `Permanently deleted "${displayName}".`
              : `Moved "${displayName}" to Recycle Bin.`,
            'info',
          )
        }
      } catch (error) {
        if (!deleted) {
          await syncTree()
          setWorkspaceMessage(`Could not delete "${displayName}": ${String(error)}`, 'error')
        } else {
          setWorkspaceMessage(
            `Deleted "${displayName}", but the interface could not finish syncing: ${String(error)}`,
            'warning',
          )
        }
        console.error(error)
      } finally {
        deletePromptChoice = undefined
        deletePrompt = null
        moving = false
        tabsLocked = false
        if (deleted || deferredExternalCheck) {
          deferredExternalCheck = false
          await checkRegisteredNotes()
        }
        if (previousFocus?.isConnected) {
          await tick()
          previousFocus.focus()
        }
      }
    })
  }

  async function changeSortMode(mode: SortMode) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    try {
      const snapshot = await api.set_tree_sort(id, mode)
      if (id !== workspaceId) return
      sortMode = mode
      clearWorkspaceMessage()
      applySnapshot(snapshot)
    } catch (error) {
      if (id === workspaceId) setWorkspaceMessage('Could not change sorting.')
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
  async function revealFolder(path: string): Promise<boolean> {
    const id = workspaceId
    const api = window.pywebview?.api
    if (!id || !api) return false
    try {
      const parts = path.split('/').filter(Boolean)
      for (let i = 1; i <= parts.length; i++) {
        const folder = parts.slice(0, i).join('/')
        if (!expandedFolders.includes(folder)) {
          applySnapshot(await api.set_directory_visible(id, folder, true))
          if (id !== workspaceId) return false
          expandedFolders = [...expandedFolders, folder]
        }
      }
      return true
    } catch (error) {
      console.error(error)
      return false
    }
  }
  async function refreshTree(path: string | null) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    try { applySnapshot(await api.refresh_tree(id, path)) }
    catch (error) { if (id === workspaceId) { setWorkspaceMessage('Could not refresh the file tree.'); console.error(error) } }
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

    <FileTreePanel
      open={filePanelOpen}
      width={panelWidths.files}
      {workspaceId}
      {loadingWorkspace}
      {directories}
      {expandedFolders}
      {sortMode}
      {activeFileKey}
      {watcherError}
      {creating}
      {moving}
      {fileIconFor}
      normalizePathKey={notePathKey}
      onResize={(width) => resizePanel('left', width)}
      onOpenFile={(path, newTab) => openFile(path, undefined, { newTab })}
      onToggleFolder={toggleFolder}
      onRevealFolder={revealFolder}
      onChangeSort={changeSortMode}
      onRefresh={refreshTree}
      onCreateEntry={(kind) => createEntry(kind)}
      onDeleteEntry={(path, isDirectory) => deleteEntry(path, isDirectory)}
      onContextMenu={handleTreeContextMenu}
    >
      {#snippet footer()}
        <footer class="sidebar-footer">
          <details bind:this={workspacePicker} class="workspace-picker">
            <summary title={selectedWorkspace ?? 'Select workspace'}><span>{workspaceName || 'Select workspace'}</span><Icon name="chevron-down" size={16} /></summary>
            <PopupMenu class="workspace-picker-menu">
              <strong>Workspaces</strong>
              {#if workspacesLoaded && workspaces.length === 0}<p class="empty-workspaces">No saved workspaces.</p>{/if}
              {#each workspaces as workspace}
                <button class="popup-menu-item workspace-option" class:selected={selectedWorkspace === workspace} aria-label={workspace} aria-current={selectedWorkspace === workspace ? 'page' : undefined} onclick={() => selectWorkspace(workspace)} disabled={loadingWorkspace || moving || appearanceSaving || deletionModeSaving || workspaceListBusy} title={workspace}><span class="workspace-option-details"><span class="workspace-option-name">{workspaceLabel(workspace)}</span><span class="workspace-option-path">{workspace}</span></span>{#if selectedWorkspace === workspace}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</button>
              {/each}
            </PopupMenu>
          </details>
        </footer>
      {/snippet}
    </FileTreePanel>

    <section class="document-host" aria-label="Open documents">
      {#if openTabs}
        <div
          class="document-host-grid"
          class:split-open={splitOpen}
          bind:this={splitHostEl}
          style:--split-left={`${Math.round(splitRatio * 1000) / 10}fr`}
          style:--split-right={`${Math.round((1 - splitRatio) * 1000) / 10}fr`}
          inert={Boolean(bulkClose || movePrompt || deletePrompt)}
        >
          <PaneTabBar
            pane="left"
            tabs={leftPaneTabs}
            activeKey={splitLayout.panes.left.activeKey}
            focused={focusedPane === 'left'}
            {splitOpen}
            {tabsLocked}
            onFocusPane={handleFocusPane}
            onActivateTab={activateNote}
            onCloseTab={(key) => { if (key === settingsTabKey) closeSettingsTab(); else void closeNoteTab(key) }}
            onTabContextMenu={openTabContextMenu}
            onTabContextKeydown={(event, key, filePath) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(key, filePath))}
          />
          {#if splitOpen}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
            <div
              class="split-resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize split view"
              aria-valuenow={Math.round(splitRatio * 100)}
              aria-valuemin={20}
              aria-valuemax={80}
              tabindex="0"
              onpointerdown={beginSplitResize}
              onkeydown={handleSplitResizeKeydown}
            ></div>
            <PaneTabBar
              pane="right"
              tabs={rightPaneTabs}
              activeKey={splitLayout.panes.right.activeKey}
              focused={focusedPane === 'right'}
              {splitOpen}
              {tabsLocked}
              onFocusPane={handleFocusPane}
              onActivateTab={activateNote}
              onCloseTab={(key) => { if (key === settingsTabKey) closeSettingsTab(); else void closeNoteTab(key) }}
              onTabContextMenu={openTabContextMenu}
              onTabContextKeydown={(event, key, filePath) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(key, filePath))}
            />
          {/if}
          {#each noteTabs as tab (tab.key)}
            {@const pane = findTabPane(splitLayout, tab.key) ?? 'left'}
            {@const visible = isTabVisible(tab.key)}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="pane-editor-slot"
              class:pane-left={pane === 'left'}
              class:pane-right={pane === 'right'}
              class:pane-focused={pane === focusedPane}
              class:inactive={!visible}
              data-pane={pane}
              onpointerdown={() => handleFocusPane(pane)}
              onfocusin={() => handleFocusPane(pane)}
            >
              {#if tab.kind === 'markdown'}
                <NoteEditor
                  bind:this={editors[tab.key]}
                  tabKey={tab.key}
                  notePath={tab.path}
                  active={visible}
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
                  active={visible}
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
            </div>
          {/each}
          {#if settingsTabOpen}
            {@const settingsPane = findTabPane(splitLayout, settingsTabKey) ?? 'left'}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="pane-editor-slot"
              class:pane-left={settingsPane === 'left'}
              class:pane-right={settingsPane === 'right'}
              class:pane-focused={settingsPane === focusedPane}
              class:inactive={!settingsTabActive}
              data-pane={settingsPane}
              onpointerdown={() => handleFocusPane(settingsPane)}
              onfocusin={() => handleFocusPane(settingsPane)}
            >
              <SettingsView
                active={settingsTabActive}
                {workspaceId}
                {workspaces}
                {selectedWorkspace}
                {workspaceListBusy}
                onManageWorkspace={manageWorkspace}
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
                {deletionMode}
                {deletionModeSaving}
                {deletionModeMessage}
                {blockedExtensions}
                {blockedMessage}
                {blockedSaving}
                {ready}
                connectionMessage={message}
                onSetAppearance={setAppearance}
                onSetEditorPreference={setEditorPreference}
                onSaveCreationFolder={saveCreationFolder}
                onSetDeletionMode={setDeletionMode}
                onUpdateBlockedExtensions={updateBlockedExtensions}
                onPing={ping}
                onSetDebug={setDebug}
              />
            </div>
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
      {#if workspaceNotice}
        <div role={workspaceNotice.kind === 'error' || workspaceNotice.kind === 'warning' ? 'alert' : 'status'} class="workspace-message" class:warning={workspaceNotice.kind === 'warning'} class:error={workspaceNotice.kind === 'error'}>
          <span>{workspaceNotice.text}</span>
          {#if workspaceNotice.kind !== 'progress'}<button type="button" class="workspace-message-dismiss" aria-label="Dismiss notification" onclick={clearWorkspaceMessage}><Icon name="x" size={14} /></button>{/if}
        </div>
      {/if}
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
  {#if deletePrompt}
    <div class="bulk-close-backdrop">
      <div
        class="bulk-close-dialog delete-prompt-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-prompt-title"
        aria-describedby="delete-prompt-description"
        tabindex="-1"
        bind:this={deleteDialogEl}
        onkeydown={handleDeleteDialogKeydown}
      >
        <h2 id="delete-prompt-title">
          {deletePrompt.mode === 'permanent'
            ? `Permanently delete ${deletePrompt.isDirectory ? 'folder' : 'file'}?`
            : `Move ${deletePrompt.isDirectory ? 'folder' : 'file'} to Recycle Bin?`}
        </h2>
        <p id="delete-prompt-description">
          {#if deletePrompt.mode === 'permanent'}
            "{deletePrompt.path}" will be permanently deleted. This cannot be undone.
          {:else}
            "{deletePrompt.path}" will be moved to the system Recycle Bin.
          {/if}
        </p>
        {#if deletePrompt.dirtyPaths.length}
          <p class="bulk-close-error">Unsaved changes in these open files will be discarded:</p>
          <ul class="bulk-close-list">{#each deletePrompt.dirtyPaths as path}<li>{path}</li>{/each}</ul>
        {/if}
        {#if deletePrompt.busy}<p class="bulk-close-wait" aria-live="polite">Deleting…</p>{/if}
        <div class="bulk-close-actions">
          <button class="text-button" bind:this={deleteDialogCancelButton} disabled={deletePrompt.busy} onclick={() => chooseDeletePrompt('cancel')}>Cancel</button>
          <button class="primary-button" disabled={deletePrompt.busy} onclick={() => chooseDeletePrompt('confirm')}>
            {#if deletePrompt.dirtyPaths.length}
              {deletePrompt.mode === 'permanent' ? 'Discard changes and delete permanently' : 'Discard changes and delete'}
            {:else}
              {deletePrompt.mode === 'permanent' ? 'Delete permanently' : 'Move to Recycle Bin'}
            {/if}
          </button>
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
