import { describe, expect, it } from 'vitest'
import { routes } from './index'

describe('workspace routes', () => {
  it('保留 hash 模式所需的 session/right-tab/path 路由形状', () => {
    const paths = JSON.stringify(routes)
    expect(paths).toContain('/s/:sessionId')
    expect(paths).toContain('context')
    expect(paths).toContain('files')
    expect(paths).toContain('diff')
  })
})
