import { describe, expect, it } from 'vitest'

import { LIVE_CLOSURE_ESCAPE_MS, isLiveHandoverSettled } from './handover'

const settled = {
  liveMessageID: 'msg_live',
  liveInList: true,
  liveDone: true,
  idleNeedsFreshRead: false,
  evidence: { messageID: 'msg_live', freshIds: new Set(['msg_live', 'msg_other']) },
  unfinishedStreamParts: false,
  closureEscaped: false,
}

describe('isLiveHandoverSettled（F-025 session_idle 交接门谓词）', () => {
  it('全条件满足 → 交接成立', () => {
    expect(isLiveHandoverSettled(settled)).toBe(true)
  })

  it('无 live 追踪（liveMessageID=null）→ 不成立', () => {
    expect(isLiveHandoverSettled({ ...settled, liveMessageID: null })).toBe(false)
  })

  it('列表不可见（liveInList=false）→ 不成立（呈现条件参与门）', () => {
    expect(isLiveHandoverSettled({ ...settled, liveInList: false })).toBe(false)
  })

  it('generation 未终态（liveDone=false）→ 不成立', () => {
    expect(isLiveHandoverSettled({ ...settled, liveDone: false })).toBe(false)
  })

  it('idle 读待服务（idleNeedsFreshRead=true）→ 不成立', () => {
    expect(isLiveHandoverSettled({ ...settled, idleNeedsFreshRead: true })).toBe(false)
  })

  it('证据缺席（evidence=null）→ 不成立', () => {
    expect(isLiveHandoverSettled({ ...settled, evidence: null })).toBe(false)
  })

  it('证据指向旧消息（messageID 不匹配）→ 不成立', () => {
    expect(isLiveHandoverSettled({ ...settled, evidence: { messageID: 'msg_stale', freshIds: new Set(['msg_live']) } })).toBe(false)
  })

  it('原始 freshIds 不含 live ID（merge 后在场不算证据）→ 不成立', () => {
    expect(isLiveHandoverSettled({ ...settled, evidence: { messageID: 'msg_live', freshIds: new Set(['msg_other']) } })).toBe(false)
  })
})

describe('CQ-003：未收口 streamOwned part 阻塞与 closure 逃逸放行', () => {
  const unfinishedSettled = { ...settled, unfinishedStreamParts: true }

  it('有未收口 streamOwned part → 不成立（终稿未定，禁止交接）', () => {
    expect(isLiveHandoverSettled(unfinishedSettled)).toBe(false)
  })

  it('未收口 + 逃逸已触发（closureEscaped=true）→ 放行（超时兜底，防挂死）', () => {
    expect(isLiveHandoverSettled({ ...unfinishedSettled, closureEscaped: true })).toBe(true)
  })

  it('逃逸标记不影响已全收口路径（false/true 均成立）', () => {
    expect(isLiveHandoverSettled({ ...settled, closureEscaped: true })).toBe(true)
  })

  it('未收口时其余条件缺失仍不成立（逃逸不越过其他门条件）', () => {
    expect(isLiveHandoverSettled({ ...unfinishedSettled, closureEscaped: true, idleNeedsFreshRead: true })).toBe(false)
    expect(isLiveHandoverSettled({ ...unfinishedSettled, closureEscaped: true, liveDone: false })).toBe(false)
    expect(isLiveHandoverSettled({ ...unfinishedSettled, closureEscaped: true, evidence: null })).toBe(false)
  })

  it('逃逸阈值为 5s（常量导出，ChatView 侧 timer 消费）', () => {
    expect(LIVE_CLOSURE_ESCAPE_MS).toBe(5_000)
  })
})
