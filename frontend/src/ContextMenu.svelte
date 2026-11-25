<script lang="ts" module>
  export type ContextMenuItem =
    | { kind: 'divider' }
    | {
        kind: 'action'
        id: string
        label: string
        disabled?: boolean
        title?: string
        onSelect: () => void
      }
</script>

<script lang="ts">
  import { tick } from 'svelte'

  let {
    open,
    x,
    y,
    label,
    items,
    onClose,
  }: {
    open: boolean
    x: number
    y: number
    label: string
    items: ContextMenuItem[]
    onClose: (restoreFocus?: boolean) => void
  } = $props()

  let menuEl: HTMLDivElement | undefined = $state()
  let left = $state(0)
  let top = $state(0)

  function enabledButtons(): HTMLButtonElement[] {
    if (!menuEl) return []
    return Array.from(menuEl.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'))
  }

  function clampPosition() {
    const margin = 8
    const width = menuEl?.offsetWidth ?? 190
    const height = menuEl?.offsetHeight ?? 160
    const maxLeft = Math.max(margin, window.innerWidth - width - margin)
    const maxTop = Math.max(margin, window.innerHeight - height - margin)
    left = Math.max(margin, Math.min(x, maxLeft))
    top = Math.max(margin, Math.min(y, maxTop))
  }

  $effect(() => {
    if (!open) return
    // Track x, y, and items so reopening at a new position re-clamps and focuses cleanly.
    void x
    void y
    void items
    let cancelled = false
    void tick().then(() => {
      if (cancelled || !menuEl) return
      clampPosition()
      enabledButtons()[0]?.focus()
    })

    function handlePointerDown(event: PointerEvent) {
      if (menuEl && !menuEl.contains(event.target as Node)) onClose(false)
    }
    function handleContextMenu(event: MouseEvent) {
      if (menuEl && !menuEl.contains(event.target as Node)) onClose(false)
    }
    function handleScroll() {
      onClose(false)
    }
    function handleResize() {
      onClose(false)
    }
    function handleBlur() {
      onClose(false)
    }
    function handleKeydown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose(true)
        return
      }
      if (event.key === 'Tab') {
        onClose(false)
        return
      }
      const buttons = enabledButtons()
      if (!buttons.length) return
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        buttons[(current + 1 + buttons.length) % buttons.length]?.focus()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        buttons[(current <= 0 ? buttons.length - 1 : current - 1)]?.focus()
      } else if (event.key === 'Home') {
        event.preventDefault()
        buttons[0]?.focus()
      } else if (event.key === 'End') {
        event.preventDefault()
        buttons[buttons.length - 1]?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('contextmenu', handleContextMenu, true)
    window.addEventListener('scroll', handleScroll, true)
    window.addEventListener('resize', handleResize)
    window.addEventListener('blur', handleBlur)
    document.addEventListener('keydown', handleKeydown, true)

    return () => {
      cancelled = true
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('contextmenu', handleContextMenu, true)
      window.removeEventListener('scroll', handleScroll, true)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('blur', handleBlur)
      document.removeEventListener('keydown', handleKeydown, true)
    }
  })

  function activate(item: Extract<ContextMenuItem, { kind: 'action' }>) {
    if (item.disabled) return
    onClose(false)
    item.onSelect()
  }
</script>

{#if open}
  <div
    bind:this={menuEl}
    class="popup-menu context-menu"
    role="menu"
    aria-label={label}
    style={`left: ${left}px; top: ${top}px;`}
  >
    {#each items as item, index (item.kind === 'divider' ? `div-${index}` : item.id)}
      {#if item.kind === 'divider'}
        <div class="popup-menu-divider" role="separator"></div>
      {:else}
        <button
          type="button"
          class="popup-menu-item"
          role="menuitem"
          disabled={item.disabled}
          title={item.title}
          onclick={() => activate(item)}
        >{item.label}</button>
      {/if}
    {/each}
  </div>
{/if}
