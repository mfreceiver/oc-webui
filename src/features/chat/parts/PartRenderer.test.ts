import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-ignore - source-contract checks run in Vitest's Node environment.
import { readFileSync } from 'node:fs'
import type { StepUiPart, TextUiPart, UiPart } from '../../../state/blocks'
import PartRenderer from './PartRenderer.vue'

const partRendererSource = readFileSync('src/features/chat/parts/PartRenderer.vue', 'utf8')
const genericPartCardSource = readFileSync('src/features/chat/parts/GenericPartCard.vue', 'utf8')
const frameworkNoticeSource = readFileSync('src/features/chat/parts/FrameworkNoticeCard.vue', 'utf8')
const markdownCss = readFileSync('src/styles/markdown.css', 'utf8')

function part(phase: 'live' | 'settled', text: string, kind: 'text' | 'reasoning' = 'text'): TextUiPart {
  return { id: 'p1', messageID: 'm1', phase, kind, text }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PartRenderer markdown parity', () => {
  it('renders live text without markdown HTML', () => {
    const wrapper = mount(PartRenderer, { props: { part: part('live', '**streaming**') } })
    expect(wrapper.text()).toContain('**streaming**')
    expect(wrapper.find('strong').exists()).toBe(false)
  })

  it('renders settled text through the sanitized markdown facade', () => {
    const wrapper = mount(PartRenderer, {
      props: { part: part('settled', '**done**<script>alert(1)</script>') },
    })
    expect(wrapper.find('strong').text()).toBe('done')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.get('.part-markdown').classes()).toContain('markdown-content')
  })

  it('delegates fenced-code copy clicks from settled markdown', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const wrapper = mount(PartRenderer, { props: { part: part('settled', '```ts\nconst value = 1\n```') } })

    await wrapper.get('[data-code-copy]').trigger('click')
    await Promise.resolve()

    expect(writeText).toHaveBeenCalledWith('const value = 1\n')
  })

  it('constrains long URLs to the prose measure and allows them to wrap', () => {
    const url = `https://example.test/${'segment'.repeat(80)}`
    const wrapper = mount(PartRenderer, { props: { part: part('settled', url) } })

    expect(wrapper.get('.part-markdown').classes()).toContain('markdown-content')
    expect(wrapper.text()).toContain(url)
    expect(partRendererSource).toMatch(/\.part-markdown\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*var\(--chat-text-width,\s*880px\);[^}]*margin-inline:\s*auto;[^}]*overflow-wrap:\s*anywhere;/s)
  })

  it('wraps an unbroken live string inside the prose measure', () => {
    const wrapper = mount(PartRenderer, { props: { part: part('live', 'x'.repeat(500)) } })

    expect(wrapper.get('.part-text').text()).toHaveLength(500)
    expect(wrapper.get('.part-text-column').classes()).toContain('part-text-column')
    expect(partRendererSource).toMatch(/\.part-text-column\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*var\(--chat-text-width,\s*880px\);[^}]*margin-inline:\s*auto;/s)
    expect(partRendererSource).toMatch(/\.part-text\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*var\(--chat-text-width,\s*880px\);[^}]*margin-inline:\s*auto;[^}]*overflow-wrap:\s*anywhere;/s)
  })

  it('keeps wide markdown tables scrolling inside the prose container', () => {
    const wrapper = mount(PartRenderer, { props: { part: part('settled', '| A | B |\n| - | - |\n| one | two |') } })

    expect(wrapper.find('.markdown-content table').exists()).toBe(true)
    expect(markdownCss).toMatch(/\.markdown-content table\s*\{[^}]*display:\s*block;[^}]*max-width:\s*100%;[^}]*overflow-x:\s*auto;/s)
  })

  it('keeps wide fenced code scrolling inside its code block', () => {
    const wrapper = mount(PartRenderer, { props: { part: part('settled', `\`\`\`text\n${'x'.repeat(500)}\n\`\`\``) } })

    expect(wrapper.find('.markdown-content pre code').exists()).toBe(true)
    expect(markdownCss).toMatch(/\.markdown-content pre\s*\{[^}]*max-width:\s*100%;[^}]*overflow-x:\s*auto;/s)
  })

  it('renders settled reasoning markdown inside details', () => {
    const wrapper = mount(PartRenderer, { props: { part: part('settled', '`code`', 'reasoning') } })
    expect(wrapper.find('details code').text()).toBe('code')
  })

  it('hides semantic step boundaries instead of rendering unsupported cards', () => {
    const step: StepUiPart = {
      id: 'step-1',
      messageID: 'm1',
      phase: 'settled',
      kind: 'step',
      state: null,
    }

    const wrapper = mount(PartRenderer, { props: { part: step } })

    expect(wrapper.text()).toBe('')
    expect(wrapper.html()).not.toContain('Unsupported part')
  })

  it('uses semantic component icons for patch and question cards', () => {
    const patch = {
      id: 'patch-1', messageID: 'm1', phase: 'settled', kind: 'patch', files: [], filesTotal: 1, state: null,
    } as unknown as UiPart
    const question = {
      id: 'question-1', messageID: 'm1', phase: 'settled', kind: 'question', state: null,
    } as unknown as UiPart

    const patchWrapper = mount(PartRenderer, { props: { part: patch } })
    const questionWrapper = mount(PartRenderer, { props: { part: question } })

    expect(patchWrapper.get('.tool-card__icon svg').element.namespaceURI).toContain('svg')
    expect(questionWrapper.get('.tool-card__icon svg').element.namespaceURI).toContain('svg')
    expect(patchWrapper.text()).not.toContain('·')
    expect(questionWrapper.text()).not.toContain('·')
    expect(genericPartCardSource).toContain('IconEdit')
    expect(genericPartCardSource).toContain('IconHelpOutline')
    expect(genericPartCardSource).toContain('IconAccountTree')
    expect(genericPartCardSource).not.toContain('icon="·"')
  })

  it('constrains part cards to the same prose measure as text', () => {
    const patch = {
      id: 'patch-1', messageID: 'm1', phase: 'settled', kind: 'patch', files: [], filesTotal: 1, state: null,
    } as unknown as UiPart
    const wrapper = mount(PartRenderer, { props: { part: patch } })

    expect(wrapper.get('.tool-card').classes()).toContain('part-card-column')
    expect(partRendererSource).toMatch(/\.part-card-column\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*var\(--chat-text-width,\s*880px\);[^}]*margin-inline:\s*auto;/s)
  })

  it('renders subagent identity and completion summary and emits child-session navigation', async () => {
    const subagent = {
      id: 'task-1', messageID: 'm1', phase: 'settled', kind: 'subagent',
      agentName: 'reviewer', description: 'Review the timeline', sessionID: 'ses_child',
      status: 'success', summary: 'Review complete', result: 'All checks passed.', durationMs: 1250,
    } as unknown as UiPart
    const wrapper = mount(PartRenderer, { props: { part: subagent } })

    expect(wrapper.get('[data-testid="subagent-card"]').text()).toContain('reviewer')
    expect(wrapper.get('[data-testid="subagent-card"]').text()).toContain('Review complete')
    await wrapper.get('[data-testid="subagent-card"] button').trigger('click')

    expect(wrapper.emitted('navigateSubagent')).toEqual([['ses_child']])
  })

  it('renders framework notices with a one-line summary and expandable task result', async () => {
    const notice = {
      id: 'notice-1', messageID: 'm1', phase: 'settled', kind: 'frameworkNotice',
      noticeKind: 'task', refID: 'ses_child', status: 'success', title: 'task complete',
      subtitle: 'Review complete', body: '**Detailed** task result', timestamp: null,
    } as unknown as UiPart
    const wrapper = mount(PartRenderer, { props: { part: notice } })

    expect(wrapper.get('[data-testid="framework-notice-card"]').text()).toContain('Review complete')
    expect(wrapper.get('[data-testid="framework-notice-card"]').attributes('style')).toContain('--message-directory-color:')
    expect(frameworkNoticeSource).not.toContain('ToolCardShell')
    expect(frameworkNoticeSource).toMatch(/border-left:\s*3px solid var\(--message-directory-color\)/)
    expect(wrapper.text()).not.toContain('Detailed task result')
    await wrapper.get('[data-testid="framework-notice-card"] button').trigger('click')

    expect(wrapper.text()).toContain('Detailed task result')
    expect(wrapper.get('[data-testid="framework-notice-body"] strong').text()).toBe('Detailed')
  })
})
