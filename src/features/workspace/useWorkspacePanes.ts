import { computed, ref, watch } from 'vue'
import { useBreakpoint } from '../../composables/useBreakpoint'
import { loadPaneWant, savePaneWant, usePaneSpace } from '../../composables/usePaneState'
import { L_DRAG_MAX, L_MIN, R_DRAG_MAX, R_MIN } from '../../composables/shellConstants'

export function useWorkspacePanes() {
  const tier = useBreakpoint()
  const initial = loadPaneWant()
  const wantLeft = ref(initial.left)
  const wantRight = ref(initial.right)
  const leftOpen = ref(false)
  const rightOpen = ref(false)
  const panes = usePaneSpace(tier, wantLeft, wantRight)

  watch([wantLeft, wantRight], ([left, right]) => savePaneWant({ left, right }), { flush: 'sync' })
  watch(tier, () => { leftOpen.value = false; rightOpen.value = false })

  function toggleLeft(): void {
    if (tier.value === 'one') {
      const opening = !leftOpen.value
      leftOpen.value = opening
      if (opening) rightOpen.value = false
    }
    else panes.toggleLeft()
  }
  function toggleRight(): void {
    if (tier.value === 'one') {
      const opening = !rightOpen.value
      rightOpen.value = opening
      if (opening) leftOpen.value = false
    }
    else panes.toggleRight()
  }

  return {
    compact: computed(() => tier.value === 'one'),
    leftOpen,
    rightOpen,
    panes,
    leftVisible: computed(() => panes.space.value.left.occupiesRail),
    rightVisible: computed(() => panes.space.value.right.occupiesRail),
    leftFloating: computed(() => panes.space.value.left.state === 'FLOATING'),
    rightFloating: computed(() => panes.space.value.right.state === 'FLOATING'),
    leftWidth: computed(() => panes.userWidths.left.value ?? (panes.space.value.left.width || L_MIN)),
    rightWidth: computed(() => panes.userWidths.right.value ?? (panes.space.value.right.width || R_MIN)),
    leftMin: L_MIN,
    leftMax: L_DRAG_MAX,
    rightMin: R_MIN,
    rightMax: R_DRAG_MAX,
    toggleLeft,
    toggleRight,
    togglePin: panes.togglePin,
    pinnedRight: panes.pinnedRight,
    closeFloats: panes.closeFloats,
    closeLeft: () => { leftOpen.value = false; panes.closeFloats() },
    closeRight: () => { rightOpen.value = false; panes.closeFloats() },
    resizeLeft: (width: number) => { panes.userWidths.left.value = width },
    resizeRight: (width: number) => { panes.userWidths.right.value = width },
    commitLeft: (width: number) => panes.setPaneWidth('left', width),
    commitRight: (width: number) => panes.setPaneWidth('right', width),
    resetLeft: () => panes.setPaneWidth('left', null),
    resetRight: () => panes.setPaneWidth('right', null),
  }
}
