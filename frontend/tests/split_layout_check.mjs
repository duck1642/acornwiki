import assert from 'node:assert/strict'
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
} from '../src/splitLayout.ts'

// 1. Single-tab split request fails cleanly without mutating state.
let layout = createSplitLayout()
layout = openTabInFocusedPane(layout, 'tab-1')
const singleFail = openTabInSplit(layout, 'tab-1')
assert.equal(singleFail.ok, false)
assert.equal(singleFail.state, layout)
assert.equal(layout.splitOpen, false)
assert.deepEqual(layout.panes.left.tabKeys, ['tab-1'])

// 2. Unknown tab transfer fails cleanly without mutating state.
const missingFail = openTabInSplit(layout, 'tab-missing')
assert.equal(missingFail.ok, false)
assert.equal(missingFail.state, layout)

// 3. Opening a second tab and splitting moves it to right pane and focuses right pane.
layout = openTabInFocusedPane(layout, 'tab-2')
const splitRes = openTabInSplit(layout, 'tab-2')
assert.equal(splitRes.ok, true)
layout = splitRes.state
assert.equal(layout.splitOpen, true)
assert.equal(layout.focusedPane, 'right')
assert.deepEqual(layout.panes.left, { tabKeys: ['tab-1'], activeKey: 'tab-1' })
assert.deepEqual(layout.panes.right, { tabKeys: ['tab-2'], activeKey: 'tab-2' })
assert.equal(activeKeyOfFocusedPane(layout), 'tab-2')

// 4. Focusing left pane changes activeKeyOfFocusedPane; opening existing right tab focuses right pane without duplicating.
layout = focusPane(layout, 'left')
assert.equal(activeKeyOfFocusedPane(layout), 'tab-1')
layout = openTabInFocusedPane(layout, 'tab-2')
assert.equal(layout.focusedPane, 'right')
assert.deepEqual(layout.panes.left.tabKeys, ['tab-1'])
assert.deepEqual(layout.panes.right.tabKeys, ['tab-2'])

// 5. Same-pane move fails cleanly without mutating state.
const samePaneFail = moveTabToPane(layout, 'tab-2', 'right')
assert.equal(samePaneFail.ok, false)
assert.equal(samePaneFail.state, layout)

// 6. Opening a third tab while right pane is focused opens in right pane.
layout = openTabInFocusedPane(layout, 'tab-3')
assert.deepEqual(layout.panes.right.tabKeys, ['tab-2', 'tab-3'])
assert.equal(layout.panes.right.activeKey, 'tab-3')

// 7. Moving the last tab out of left pane promotes right pane to single pane.
const moveLeftOut = moveTabToPane(layout, 'tab-1', 'right')
assert.equal(moveLeftOut.ok, true)
assert.equal(moveLeftOut.state.splitOpen, false)
assert.equal(moveLeftOut.state.focusedPane, 'left')
assert.deepEqual(moveLeftOut.state.panes.left.tabKeys, ['tab-2', 'tab-3', 'tab-1'])
assert.equal(moveLeftOut.state.panes.left.activeKey, 'tab-1')

// 8. Collapsing split merges tabs in order and preserves focused pane's active tab.
const collapsed = collapseSplit(layout)
assert.equal(collapsed.ok, true)
assert.equal(collapsed.state.splitOpen, false)
assert.deepEqual(collapsed.state.panes.left.tabKeys, ['tab-1', 'tab-2', 'tab-3'])
assert.equal(collapsed.state.panes.left.activeKey, 'tab-3')

// 9. Closing last tab in left pane auto-collapses and promotes surviving right pane.
const afterLeftClose = removeTabs(layout, new Set(['tab-1']))
assert.equal(afterLeftClose.splitOpen, false)
assert.equal(afterLeftClose.focusedPane, 'left')
assert.deepEqual(afterLeftClose.panes.left.tabKeys, ['tab-2', 'tab-3'])
assert.equal(afterLeftClose.panes.left.activeKey, 'tab-3')
assert.equal(findTabPane(afterLeftClose, 'tab-2'), 'left')

// 10. Activate tab switches focused pane automatically.
const switched = activateTab(layout, 'tab-1')
assert.equal(switched.focusedPane, 'left')
assert.equal(activeKeyOfFocusedPane(switched), 'tab-1')

console.log('split layout unit checks passed')
