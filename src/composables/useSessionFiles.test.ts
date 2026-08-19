// useSessionFiles.test.ts —— redesign §4.1 聚合逻辑（R3 畸形输入不崩溃）。
// 测试对象为纯函数 collectSessionFiles（无 Vue 依赖）；composable 包装层由
// FilesTab 组件行为覆盖。
import { describe, expect, it } from 'vitest'
import { collectSessionFiles } from './useSessionFiles'

function toolPart(input: Record<string, unknown>): unknown {
  return { type: 'tool', tool: 'Read', state: { input } }
}

function patchPart(paths: string[]): unknown {
  return { type: 'patch', files: paths.map((path) => ({ path })) }
}

function message(parts: unknown[], infoExpandRefs?: unknown): unknown {
  return {
    info: infoExpandRefs === undefined ? { id: 'm1', role: 'assistant' } : { id: 'm1', expandRefs: infoExpandRefs },
    parts,
  }
}

const FILE_HREF = '/slimapi/file/content?directory=%2Fwork&path=src%2Flinked.ts'

describe('collectSessionFiles：三来源聚合', () => {
  it('来源①：tool part state.input 白名单字段 path/filePath/file_path', () => {
    const files = collectSessionFiles([
      message([
        toolPart({ path: 'src/a.ts' }),
        toolPart({ filePath: 'src/b.ts' }),
        toolPart({ file_path: 'src/c.ts' }),
      ]),
    ])
    expect(files.map((f) => f.path).sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts'])
  })

  it('来源①：白名单外字段（command/description/url）不收集', () => {
    const files = collectSessionFiles([
      message([toolPart({ command: 'ls src/x.ts', description: 'opens y.ts', url: 'z.ts' })]),
    ])
    expect(files).toEqual([])
  })

  it('来源②：patch part files[].path', () => {
    const files = collectSessionFiles([message([patchPart(['src/p1.ts', 'src/p2.ts'])])])
    expect(files.map((f) => f.path).sort()).toEqual(['src/p1.ts', 'src/p2.ts'])
  })

  it('来源③：message 级 info.expandRefs 与 part 级 expandRefs 的 file/content href', () => {
    const files = collectSessionFiles([
      message(
        [{ expandRefs: [{ category: 'part_text', messageID: 'm1', partID: 'p1', href: FILE_HREF }] }],
        [{ category: 'info_summary_diffs', messageID: 'm1', href: FILE_HREF }],
      ),
    ])
    expect(files.map((f) => f.path)).toEqual(['src/linked.ts'])
  })

  it('来源③：非 file/content href 与其它 expandRef 不收集', () => {
    const files = collectSessionFiles([
      message(
        [{ expandRefs: [{ category: 'part_text', messageID: 'm1', partID: 'p1', href: '/slimapi/sessions' }] }],
        [{ category: 'info_summary_diffs', messageID: 'm1', href: '/slimapi/file/content?directory=a' }],
      ),
    ])
    expect(files).toEqual([])
  })

  it('来源④：diffPaths 并入且去重；仅 diff 出现的路径排最前（Infinity 最近引用）', () => {
    const files = collectSessionFiles(
      [message([toolPart({ path: 'src/a.ts' })])],
      ['src/a.ts', 'src/diff-only.ts'],
    )
    expect(files.map((f) => f.path)).toEqual(['src/diff-only.ts', 'src/a.ts'])
  })
})

describe('collectSessionFiles：去重与排序', () => {
  it('同路径去重，最近引用（消息下标更大者）排前', () => {
    const files = collectSessionFiles([
      message([toolPart({ path: 'src/old.ts' }), toolPart({ path: 'src/repeat.ts' })]),
      message([toolPart({ path: 'src/new.ts' })]),
      message([toolPart({ path: 'src/repeat.ts' })]),
    ])
    expect(files.map((f) => f.path)).toEqual(['src/repeat.ts', 'src/new.ts', 'src/old.ts'])
  })

  it('lastIndex 相同（同消息多来源）按路径字典序稳定输出', () => {
    const files = collectSessionFiles([
      message([toolPart({ path: 'src/b.ts' }), patchPart(['src/a.ts'])]),
    ])
    expect(files.map((f) => f.path)).toEqual(['src/a.ts', 'src/b.ts'])
  })
})

describe('collectSessionFiles：R3 畸形输入不崩溃', () => {
  it('messages 非数组 / 元素 null / parts 非数组 / part null → 空或部分收集，不抛错', () => {
    expect(collectSessionFiles(null)).toEqual([])
    expect(collectSessionFiles('garbage')).toEqual([])
    expect(collectSessionFiles([null, undefined, 42])).toEqual([])
    expect(
      collectSessionFiles([message(null as unknown as unknown[]), message([null, 'x', 7])]),
    ).toEqual([])
  })

  it('state 非对象 / input 非对象 / path 非字符串 / expandRefs 畸形 → 跳过该 part', () => {
    const files = collectSessionFiles([
      message([
        { type: 'tool', state: 'not-an-object' },
        { type: 'tool', state: { input: 42 } },
        toolPart({ path: 123, filePath: null, file_path: '' }),
        { expandRefs: 'nope' },
        { expandRefs: [null, { href: 42 }, { href: '' }] },
        { files: [null, { path: 99 }, 'x'] },
        toolPart({ path: 'src/ok.ts' }),
      ]),
    ])
    expect(files.map((f) => f.path)).toEqual(['src/ok.ts'])
  })

  it('hostile getter 抛错 → 静默跳过，不中断整体收集', () => {
    const hostile = {
      get state(): unknown {
        throw new Error('hostile')
      },
    }
    const files = collectSessionFiles([message([hostile, toolPart({ path: 'src/ok.ts' })])])
    expect(files.map((f) => f.path)).toEqual(['src/ok.ts'])
  })

  it('diffPaths 畸形（空串/重复）不影响输出', () => {
    const files = collectSessionFiles([], ['', 'src/d.ts', 'src/d.ts'])
    expect(files.map((f) => f.path)).toEqual(['src/d.ts'])
  })
})
