export type PaneId = 'left' | 'right'

export type PaneState = {
  tabKeys: string[]
  activeKey: string | null
}

export type SplitLayoutState = {
  splitOpen: boolean
  focusedPane: PaneId
  panes: Record<PaneId, PaneState>
}

export type TransferResult =
  | { ok: true; state: SplitLayoutState }
  | { ok: false; reason: string; state: SplitLayoutState }

export function createSplitLayout(): SplitLayoutState {
  return {
    splitOpen: false,
    focusedPane: 'left',
    panes: {
      left: { tabKeys: [], activeKey: null },
      right: { tabKeys: [], activeKey: null },
    },
  }
}

export function findTabPane(state: SplitLayoutState, key: string): PaneId | null {
  if (state.panes.left.tabKeys.includes(key)) return 'left'
  if (state.panes.right.tabKeys.includes(key)) return 'right'
  return null
}

export function activeKeyOfFocusedPane(state: SplitLayoutState): string | null {
  const pane = state.splitOpen ? state.focusedPane : 'left'
  return state.panes[pane].activeKey
}

export function focusPane(state: SplitLayoutState, pane: PaneId): SplitLayoutState {
  const target: PaneId = state.splitOpen ? pane : 'left'
  if (state.focusedPane === target) return state
  return { ...state, focusedPane: target }
}

export function activateTab(state: SplitLayoutState, key: string): SplitLayoutState {
  const pane = findTabPane(state, key)
  if (!pane) return state
  const currentPane = state.panes[pane]
  if (currentPane.activeKey === key && state.focusedPane === pane) return state
  return {
    ...state,
    focusedPane: pane,
    panes: {
      ...state.panes,
      [pane]: { ...currentPane, activeKey: key },
    },
  }
}

export function openTabInFocusedPane(
  state: SplitLayoutState,
  key: string,
  replaceKey?: string | null,
): SplitLayoutState {
  const existingPane = findTabPane(state, key)
  if (existingPane) return activateTab(state, key)

  const targetPane: PaneId = state.splitOpen ? state.focusedPane : 'left'
  const current = state.panes[targetPane]
  const replaceIndex = replaceKey ? current.tabKeys.indexOf(replaceKey) : -1
  const nextKeys = replaceIndex >= 0
    ? current.tabKeys.map((item, index) => (index === replaceIndex ? key : item))
    : [...current.tabKeys, key]

  return {
    ...state,
    focusedPane: targetPane,
    panes: {
      ...state.panes,
      [targetPane]: { tabKeys: nextKeys, activeKey: key },
    },
  }
}

function pickNextActiveKey(
  remainingKeys: string[],
  previousKeys: string[],
  previousActive: string | null,
  preferred?: string | null,
): string | null {
  if (preferred && remainingKeys.includes(preferred)) return preferred
  if (previousActive && remainingKeys.includes(previousActive)) return previousActive
  if (remainingKeys.length === 0) return null
  if (previousActive) {
    const oldIndex = previousKeys.indexOf(previousActive)
    if (oldIndex >= 0) {
      return remainingKeys[Math.min(oldIndex, remainingKeys.length - 1)] ?? null
    }
  }
  return remainingKeys[remainingKeys.length - 1] ?? null
}

function normalizeSplitCollapse(state: SplitLayoutState): SplitLayoutState {
  if (!state.splitOpen) {
    return state.focusedPane === 'left' ? state : { ...state, focusedPane: 'left' }
  }
  const left = state.panes.left
  const right = state.panes.right
  if (right.tabKeys.length === 0) {
    return {
      splitOpen: false,
      focusedPane: 'left',
      panes: {
        left,
        right: { tabKeys: [], activeKey: null },
      },
    }
  }
  if (left.tabKeys.length === 0) {
    return {
      splitOpen: false,
      focusedPane: 'left',
      panes: {
        left: right,
        right: { tabKeys: [], activeKey: null },
      },
    }
  }
  return state
}

export function openTabInSplit(state: SplitLayoutState, key: string): TransferResult {
  const sourcePane = findTabPane(state, key)
  if (!sourcePane) {
    return { ok: false, reason: 'Tab is no longer open.', state }
  }
  if (state.splitOpen) {
    if (sourcePane === 'right') {
      return { ok: true, state: activateTab(state, key) }
    }
    return moveTabToPane(state, key, 'right')
  }
  if (state.panes.left.tabKeys.length <= 1) {
    return { ok: false, reason: 'Open another tab to use split view.', state }
  }

  const leftPrev = state.panes.left
  const nextLeftKeys = leftPrev.tabKeys.filter((item) => item !== key)
  const nextLeftActive = pickNextActiveKey(nextLeftKeys, leftPrev.tabKeys, leftPrev.activeKey)

  return {
    ok: true,
    state: {
      splitOpen: true,
      focusedPane: 'right',
      panes: {
        left: { tabKeys: nextLeftKeys, activeKey: nextLeftActive },
        right: { tabKeys: [key], activeKey: key },
      },
    },
  }
}

export function moveTabToPane(
  state: SplitLayoutState,
  key: string,
  targetPane: PaneId,
): TransferResult {
  if (!state.splitOpen) {
    if (targetPane === 'right') return openTabInSplit(state, key)
    return { ok: false, reason: 'Tab is already in the left pane.', state }
  }
  const sourcePane = findTabPane(state, key)
  if (!sourcePane) {
    return { ok: false, reason: 'Tab is no longer open.', state }
  }
  if (sourcePane === targetPane) {
    return { ok: false, reason: `Tab is already in the ${targetPane} pane.`, state }
  }

  const source = state.panes[sourcePane]
  const target = state.panes[targetPane]
  const nextSourceKeys = source.tabKeys.filter((item) => item !== key)
  const nextSourceActive = pickNextActiveKey(nextSourceKeys, source.tabKeys, source.activeKey)
  const nextTargetKeys = target.tabKeys.includes(key) ? target.tabKeys : [...target.tabKeys, key]

  const moved: SplitLayoutState = {
    splitOpen: true,
    focusedPane: targetPane,
    panes: {
      ...state.panes,
      [sourcePane]: { tabKeys: nextSourceKeys, activeKey: nextSourceActive },
      [targetPane]: { tabKeys: nextTargetKeys, activeKey: key },
    },
  }
  return { ok: true, state: normalizeSplitCollapse(moved) }
}

export function collapseSplit(state: SplitLayoutState): TransferResult {
  if (!state.splitOpen) {
    return { ok: false, reason: 'Split view is not open.', state }
  }
  const left = state.panes.left
  const right = state.panes.right
  const seen = new Set(left.tabKeys)
  const mergedKeys = [...left.tabKeys]
  for (const key of right.tabKeys) {
    if (!seen.has(key)) {
      seen.add(key)
      mergedKeys.push(key)
    }
  }
  const preferredActive = state.focusedPane === 'right'
    ? (right.activeKey ?? left.activeKey)
    : (left.activeKey ?? right.activeKey)
  const nextActive = preferredActive && mergedKeys.includes(preferredActive)
    ? preferredActive
    : (mergedKeys[mergedKeys.length - 1] ?? null)

  return {
    ok: true,
    state: {
      splitOpen: false,
      focusedPane: 'left',
      panes: {
        left: { tabKeys: mergedKeys, activeKey: nextActive },
        right: { tabKeys: [], activeKey: null },
      },
    },
  }
}

export function removeTabs(
  state: SplitLayoutState,
  keysToRemove: ReadonlySet<string>,
  preferredActiveKey?: string | null,
): SplitLayoutState {
  if (keysToRemove.size === 0) return state
  const updatePane = (pane: PaneState): PaneState => {
    const remaining = pane.tabKeys.filter((key) => !keysToRemove.has(key))
    const active = pickNextActiveKey(remaining, pane.tabKeys, pane.activeKey, preferredActiveKey)
    return { tabKeys: remaining, activeKey: active }
  }
  const next: SplitLayoutState = {
    ...state,
    panes: {
      left: updatePane(state.panes.left),
      right: updatePane(state.panes.right),
    },
  }
  return normalizeSplitCollapse(next)
}
