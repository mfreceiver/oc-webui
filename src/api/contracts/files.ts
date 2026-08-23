/** Canonical `/slimapi/file` directory entry; replaces the old LegacyEntry name (§10.1). */
export interface FileEntry {
  name: string
  path: string
  absolute: string
  type: 'file' | 'directory'
  ignored: boolean
}

/** Current thin diff projection (§10.1 thin diff). */
export interface FileDiff {
  file?: string
  patch?: string
  additions: number
  deletions: number
  status?: string
}

/** Directory discovery item (§5.1/§10.1). */
export interface DirectoryEntry {
  directory: string
  title?: string
  lastUpdated?: number
  rootSessionCount?: number
  activeRootSessionCount?: number
  archivedRootSessionCount?: number
  archivedOnly?: boolean
}

/** Directory discovery envelope; completeness describes passive discovery (§5.1). */
export interface DirectoriesResult {
  items: DirectoryEntry[]
  discoveryComplete: boolean
}
