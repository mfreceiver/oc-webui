import type { DirectoriesResult, DirectoryEntry, FileDiff, FileEntry } from '../contracts'
import type { Decoder } from './core'
import { array, boolean, decodeFailure, finiteNumber, nonEmptyString, optionalString, record, string } from './core'

export const decodeFileEntries: Decoder<FileEntry[]> = (value, endpoint) =>
  array(value, endpoint, 'file 响应须为数组').map((raw) => {
    const item = record(raw, endpoint, 'file 条目须为对象')
    const type = item['type']
    if (type !== 'file' && type !== 'directory') throw decodeFailure(endpoint, 'file.type 须为 file|directory')
    return {
      name: nonEmptyString(item['name'], endpoint, 'file.name 须为非空字符串'),
      path: string(item['path'], endpoint, 'file.path 须为字符串'),
      absolute: string(item['absolute'], endpoint, 'file.absolute 须为字符串'),
      type,
      ignored: boolean(item['ignored'], endpoint, 'file.ignored 须为布尔'),
    }
  })

export const decodeFileDiffs: Decoder<FileDiff[]> = (value, endpoint) =>
  array(value, endpoint, 'diff 响应须为数组').map((raw) => {
    const item = record(raw, endpoint, 'diff 条目须为对象')
    const result: FileDiff = {
      additions: finiteNumber(item['additions'], endpoint, 'diff.additions 须为数值'),
      deletions: finiteNumber(item['deletions'], endpoint, 'diff.deletions 须为数值'),
    }
    const file = optionalString(item, 'file', endpoint, 'diff.file 须为字符串')
    const patch = optionalString(item, 'patch', endpoint, 'diff.patch 须为字符串')
    const status = optionalString(item, 'status', endpoint, 'diff.status 须为字符串')
    if (file !== undefined) result.file = file
    if (patch !== undefined) result.patch = patch
    if (status !== undefined) result.status = status
    return result
  })

export const decodeDirectories: Decoder<DirectoriesResult> = (value, endpoint) => {
  const root = record(value, endpoint, 'directories 响应须为对象')
  const items = array(root['items'], endpoint, 'directories.items 须为数组').map((raw) => {
    const item = record(raw, endpoint, 'directories 条目须为对象')
    const result: DirectoryEntry = {
      directory: nonEmptyString(item['directory'], endpoint, 'directory 须为非空字符串'),
    }
    const title = optionalString(item, 'title', endpoint, 'directory.title 须为字符串')
    if (title !== undefined) result.title = title
    for (const key of ['lastUpdated', 'rootSessionCount', 'activeRootSessionCount', 'archivedRootSessionCount'] as const) {
      if (key in item) result[key] = finiteNumber(item[key], endpoint, `directory.${key} 须为数值`)
    }
    if ('archivedOnly' in item) result.archivedOnly = boolean(item['archivedOnly'], endpoint, 'directory.archivedOnly 须为布尔')
    return result
  })
  return {
    items,
    discoveryComplete: boolean(root['discoveryComplete'], endpoint, 'directories.discoveryComplete 须为布尔'),
  }
}
