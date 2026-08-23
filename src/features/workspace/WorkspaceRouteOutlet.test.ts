import { defineComponent, nextTick, onMounted, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it } from 'vitest'
import WorkspaceRouteOutlet from './WorkspaceRouteOutlet.vue'

describe('WorkspaceRouteOutlet', () => {
  it('会话复合键变化时重建聊天子树，同一会话切右栏路由时保持子树', async () => {
    let mounts = 0
    const Child = defineComponent({
      setup() {
        const instance = ref(0)
        onMounted(() => { instance.value = ++mounts })
        return { instance }
      },
      template: '<p data-testid="instance">{{ instance }}</p>',
    })
    const Root = defineComponent({ components: { WorkspaceRouteOutlet }, template: '<WorkspaceRouteOutlet />' })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{
        path: '/',
        component: Root,
        children: [
          { path: 's/:sessionId', name: 'chat', component: Child },
          { path: 's/:sessionId/files', name: 'files', component: Child },
        ],
      }],
    })

    await router.push('/s/one?directory=/repo-a')
    await router.isReady()
    const wrapper = mount(defineComponent({ template: '<RouterView />' }), { global: { plugins: [router] } })
    await nextTick()
    expect(wrapper.get('[data-testid="instance"]').text()).toBe('1')

    await router.push('/s/one/files?directory=/repo-a')
    await nextTick()
    expect(wrapper.get('[data-testid="instance"]').text()).toBe('1')

    await router.push('/s/two?directory=/repo-a')
    await nextTick()
    expect(wrapper.get('[data-testid="instance"]').text()).toBe('2')

    await router.push('/s/two?directory=/repo-b')
    await nextTick()
    expect(wrapper.get('[data-testid="instance"]').text()).toBe('3')
  })
})
