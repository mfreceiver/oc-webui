import { describe, expect, it } from 'vitest'

import { isLiveHandoverSettled } from './handover'

const settled = {
  liveMessageID: 'msg_live',
  liveInList: true,
  liveDone: true,
  idleNeedsFreshRead: false,
  evidence: { messageID: 'msg_live', freshIds: new Set(['msg_live', 'msg_other']) },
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
