import { defineComponent, nextTick, onMounted, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it } from 'vitest'
import { ErrorStore } from '../../state'
import { WORKSPACE_CONTROLLERS, type WorkspaceControllers } from './useWorkspaceControllers'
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
    const errors = new ErrorStore()
    const wrapper = mount(defineComponent({ template: '<RouterView />' }), {
      global: {
        plugins: [router],
        provide: { [WORKSPACE_CONTROLLERS as symbol]: { errors } as WorkspaceControllers },
      },
    })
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
    errors.dispose()
  })

  it('keeps directory and application errors visible across session route changes', async () => {
    const errors = new ErrorStore()
    errors.applyEvent({
      type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:1', directory: '/repo-a',
      name: 'SkillError', message: 'Workspace skill failed', at: 1, code: 'skill_error',
    })
    errors.applyEvent({
      type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:2',
      name: 'PluginError', message: 'Application plugin failed', at: 2, code: 'plugin_error',
    })
    const Child = defineComponent({ template: '<p>chat</p>' })
    const Root = defineComponent({ components: { WorkspaceRouteOutlet }, template: '<WorkspaceRouteOutlet />' })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: Root, children: [{ path: 's/:sessionId', component: Child }] }],
    })
    await router.push('/s/one?directory=/repo-a')
    await router.isReady()
    const wrapper = mount(defineComponent({ template: '<RouterView />' }), {
      global: {
        plugins: [router],
        provide: { [WORKSPACE_CONTROLLERS as symbol]: { errors } as WorkspaceControllers },
      },
    })
    await nextTick()
    expect(wrapper.text()).toContain('Workspace skill failed')
    expect(wrapper.text()).toContain('Application plugin failed')

    await router.push('/s/two?directory=/repo-a')
    await nextTick()
    expect(wrapper.text()).toContain('Workspace skill failed')
    expect(wrapper.text()).toContain('Application plugin failed')

    await wrapper.get('[aria-label="关闭应用错误"]').trigger('click')
    expect(wrapper.text()).toContain('Workspace skill failed')
    expect(wrapper.text()).not.toContain('Application plugin failed')
    errors.dispose()
  })
})
