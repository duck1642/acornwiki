<script lang="ts">
  import Icon from './Icon.svelte'
  import type { FileIconId } from './fileIcons'
  import type { PaneId } from './splitLayout'
  import type { EditorStatus } from './sharedTypes'

  export type PaneTabEntry =
    | { kind: 'document'; key: string; path: string; title: string; icon: FileIconId; status?: EditorStatus }
    | { kind: 'settings'; key: string }

  let {
    pane,
    tabs,
    activeKey,
    focused,
    splitOpen,
    tabsLocked,
    onFocusPane,
    onActivateTab,
    onCloseTab,
    onTabContextMenu,
    onTabContextKeydown,
  }: {
    pane: PaneId
    tabs: PaneTabEntry[]
    activeKey: string | null
    focused: boolean
    splitOpen: boolean
    tabsLocked: boolean
    onFocusPane: (pane: PaneId) => void
    onActivateTab: (key: string) => void
    onCloseTab: (key: string) => void
    onTabContextMenu: (event: MouseEvent, key: string, filePath?: string) => void
    onTabContextKeydown: (event: KeyboardEvent, key: string, filePath?: string) => void
  } = $props()
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="document-tabs"
  class:pane-left={pane === 'left'}
  class:pane-right={pane === 'right'}
  class:pane-unfocused={splitOpen && !focused}
  data-pane={pane}
  onpointerdown={(event) => {
    if (!(event.target as Element | null)?.closest('.document-tab')) {
      onFocusPane(pane)
    }
  }}
>
  <div class="document-tabs-list" role="tablist" aria-label={splitOpen ? `Open tabs (${pane} pane)` : 'Open tabs'}>
    {#each tabs as tab (tab.key)}
      {#if tab.kind === 'document'}
        {@const dirty = Boolean(tab.status?.dirty || tab.status?.saving)}
        {@const conflict = Boolean(tab.status?.conflict)}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="document-tab"
          class:active={activeKey === tab.key}
          class:dirty={dirty || conflict}
          oncontextmenu={(event) => onTabContextMenu(event, tab.key, tab.path)}
        >
          <button
            class="document-tab-select"
            role="tab"
            aria-selected={activeKey === tab.key}
            title={tab.path}
            disabled={tabsLocked}
            onclick={() => onActivateTab(tab.key)}
            onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
            onauxclick={(event) => { if (event.button === 1 && !tabsLocked) { event.preventDefault(); onCloseTab(tab.key) } }}
            onkeydown={(event) => onTabContextKeydown(event, tab.key, tab.path)}
          >
            <span class="document-tab-title">{tab.title}</span>
            {#if conflict}
              <span class="tab-dirty-indicator conflict" title={dirty ? 'Unsaved changes and external conflict' : 'File changed externally'} aria-label={dirty ? 'Unsaved changes and external conflict' : 'External conflict'}>●</span>
            {:else if dirty}
              <span class="tab-dirty-indicator" title="Unsaved changes" aria-label="Unsaved changes">●</span>
            {/if}
          </button>
          <button
            class="document-tab-close"
            disabled={tabsLocked}
            aria-label={`Close ${tab.title}`}
            title={`Close ${tab.path}`}
            onclick={() => onCloseTab(tab.key)}
          ><Icon name="x" size={14} /></button>
        </div>
      {:else}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="document-tab settings-document-tab"
          class:active={activeKey === tab.key}
          oncontextmenu={(event) => onTabContextMenu(event, tab.key)}
        >
          <button
            class="document-tab-select"
            role="tab"
            aria-selected={activeKey === tab.key}
            disabled={tabsLocked}
            onclick={() => onActivateTab(tab.key)}
            onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
            onauxclick={(event) => { if (event.button === 1 && !tabsLocked) { event.preventDefault(); onCloseTab(tab.key) } }}
            onkeydown={(event) => onTabContextKeydown(event, tab.key)}
          >Settings</button>
          <button
            class="document-tab-close"
            disabled={tabsLocked}
            aria-label="Close Settings"
            title="Close Settings"
            onclick={() => onCloseTab(tab.key)}
          ><Icon name="x" size={14} /></button>
        </div>
      {/if}
    {/each}
  </div>
</div>
