import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { QuestionEntry } from '../../../api/contracts'
import { WorkflowStore } from '../../../state/WorkflowStore'
import { workflowKey } from '../../../state/domain'
import { WORKSPACE_CONTROLLERS } from '../../workspace/useWorkspaceControllers'
import QuestionCardView from './QuestionCardView.vue'

const question: QuestionEntry = {
  id: 'q1',
  sessionID: 's1',
  directory: '/repo',
  questions: [{
    question: 'Choose targets',
    header: 'Deploy',
    multiple: true,
    custom: true,
    options: [
      { label: 'Web', description: 'Frontend' },
      { label: 'API', description: 'Backend' },
    ],
  }],
}

describe('QuestionCardView', () => {
  it('submits selected and custom answers, disables while resolving, then disappears', async () => {
    let resolve!: () => void
    const replyQuestion = vi.fn(() => new Promise<void>((done) => { resolve = done }))
    const workflow = new WorkflowStore({ replyQuestion })
    workflow.adoptQuestions({
      items: [question],
      errors: [],
      authoritativeDirectories: ['/repo'],
      discoveryComplete: true,
    })
    const wrapper = mount(QuestionCardView, {
      props: { requestKey: workflowKey('question', '/repo', 'q1') },
      global: { provide: { [WORKSPACE_CONTROLLERS as symbol]: { workflow } } },
    })

    await wrapper.get('[data-testid="question-option-0-0"]').setValue(true)
    await wrapper.get('[data-testid="question-custom-0"]').setValue(' Worker ')
    await wrapper.get('[data-testid="question-reply"]').trigger('click')

    expect(replyQuestion).toHaveBeenCalledWith('q1', [['Web', 'Worker']], expect.objectContaining({ directory: '/repo' }))
    expect(wrapper.get('[data-testid="question-reply"]').attributes('disabled')).toBeDefined()
    resolve()
    await flushPromises()
    expect(wrapper.find('[data-testid="question-card"]').exists()).toBe(false)
    workflow.dispose()
  })

  it('rejects the question through WorkflowStore', async () => {
    const rejectQuestion = vi.fn().mockResolvedValue(undefined)
    const workflow = new WorkflowStore({ rejectQuestion })
    workflow.adoptQuestions({
      items: [question], errors: [], authoritativeDirectories: ['/repo'], discoveryComplete: true,
    })
    const wrapper = mount(QuestionCardView, {
      props: { requestKey: workflowKey('question', '/repo', 'q1') },
      global: { provide: { [WORKSPACE_CONTROLLERS as symbol]: { workflow } } },
    })

    await wrapper.get('[data-testid="question-reject"]').trigger('click')
    await flushPromises()
    expect(rejectQuestion).toHaveBeenCalledWith('q1', expect.objectContaining({ directory: '/repo' }))
    workflow.dispose()
  })
})
