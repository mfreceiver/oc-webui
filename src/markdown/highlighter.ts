import { createHighlighterCore } from 'shiki/core'
import type { LanguageInput } from 'shiki'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

export type FenceLanguage = 'bash' | 'javascript' | 'json' | 'markdown' | 'python' | 'typescript'

type MarkdownHighlighter = Awaited<ReturnType<typeof createHighlighterCore>>
type LanguageLoader = () => Promise<LanguageInput>

const defaultLanguageLoaders: Record<FenceLanguage, LanguageLoader> = {
  bash: () => import('shiki/dist/langs/bash.mjs').then((module) => module.default),
  javascript: () => import('shiki/dist/langs/javascript.mjs').then((module) => module.default),
  json: () => import('shiki/dist/langs/json.mjs').then((module) => module.default),
  markdown: () => import('shiki/dist/langs/markdown.mjs').then((module) => module.default),
  python: () => import('shiki/dist/langs/python.mjs').then((module) => module.default),
  typescript: () => import('shiki/dist/langs/typescript.mjs').then((module) => module.default),
}

const languageLoaders: Record<FenceLanguage, LanguageLoader> = { ...defaultLanguageLoaders }
const languagePromises = new Map<FenceLanguage, Promise<boolean>>()
const loadedLanguages = new Set<FenceLanguage>()
const readyCallbacks = new Set<(ready: boolean) => void>()

let highlighter: MarkdownHighlighter | null = null
let highlighterPromise: Promise<MarkdownHighlighter | null> | null = null
let languageLoadAttempts = 0
let readySignal = false

async function createCore(): Promise<MarkdownHighlighter | null> {
  try {
    const instance = await createHighlighterCore({
      themes: [import('shiki/dist/themes/github-light.mjs'), import('shiki/dist/themes/github-dark.mjs')],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    })
    highlighter = instance
    return instance
  } catch {
    return null
  } finally {
    if (highlighter === null) highlighterPromise = null
  }
}

function ensureCore(): Promise<MarkdownHighlighter | null> {
  if (highlighter !== null) return Promise.resolve(highlighter)
  highlighterPromise ??= createCore()
  return highlighterPromise
}

function notifyLanguageReady(): void {
  // Consumers use this boolean as a reactive invalidation token. Toggling makes every newly
  // loaded grammar observable while retaining the facade's historical callback signature.
  readySignal = !readySignal
  for (const callback of readyCallbacks) callback(readySignal)
}

async function loadLanguage(
  language: FenceLanguage,
  instancePromise: Promise<MarkdownHighlighter | null>,
  registrationPromise: Promise<LanguageInput>,
): Promise<boolean> {
  try {
    const [instance, registration] = await Promise.all([instancePromise, registrationPromise])
    if (instance === null) return false
    if (loadedLanguages.has(language)) return true
    await instance.loadLanguage(registration)
    loadedLanguages.add(language)
    notifyLanguageReady()
    return true
  } catch {
    return false
  } finally {
    // Both success and failure leave no settled promise behind. In particular, a rejected
    // grammar import is never permanently memoized: a later render starts a fresh attempt.
    languagePromises.delete(language)
  }
}

export function requestLanguage(language: FenceLanguage): Promise<boolean> {
  if (loadedLanguages.has(language)) return Promise.resolve(true)
  const pending = languagePromises.get(language)
  if (pending !== undefined) return pending
  languageLoadAttempts += 1
  // Core/theme initialization and the requested grammar are independent I/O.
  // Start both now so a settled message needs only one async loading round.
  const registrationPromise = Promise.resolve().then(() => languageLoaders[language]())
  const next = loadLanguage(language, ensureCore(), registrationPromise)
  languagePromises.set(language, next)
  return next
}

export function highlightFence(code: string, language: FenceLanguage): string | null {
  if (highlighter === null || !loadedLanguages.has(language)) return null

  try {
    return highlighter.codeToHtml(code, {
      lang: language,
      themes: { light: 'github-light', dark: 'github-dark' },
      defaultColor: false,
    })
  } catch {
    return null
  }
}

export function isHighlighterReady(): boolean {
  return highlighter !== null
}

export function shikiLoadCalls(): number {
  return languageLoadAttempts
}

export function onHighlighterReady(callback: (ready: boolean) => void): void {
  readyCallbacks.add(callback)
  if (loadedLanguages.size > 0) callback(readySignal)
}

export function offHighlighterReady(callback: (ready: boolean) => void): void {
  readyCallbacks.delete(callback)
}

export async function ensureHighlighter(): Promise<boolean> {
  // Snapshot first: a fast failed grammar import may otherwise remove itself while core/theme
  // initialization is still pending, making this settlement barrier incorrectly report success.
  const pendingLanguages = [...languagePromises.values()]
  const [instance, results] = await Promise.all([
    ensureCore(),
    Promise.all(pendingLanguages),
  ])
  if (instance === null) return false
  return results.every(Boolean)
}

/** Test-only loader substitution for deterministic import-failure retry coverage. */
export function setLanguageLoaderForTests(language: FenceLanguage, loader: LanguageLoader): () => void {
  const previous = languageLoaders[language]
  languageLoaders[language] = loader
  return () => {
    languageLoaders[language] = previous
  }
}
