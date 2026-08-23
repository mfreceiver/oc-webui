/** Keep the happy-dom + DOMPurify nodeName compatibility patch out of production code. */
function patchBrokenNodeNameGetterIfPresent(): void {
  if (typeof window === 'undefined' || !window.Node || !window.document) return
  const nodePrototype = window.Node.prototype
  const descriptor = Object.getOwnPropertyDescriptor(nodePrototype, 'nodeName')
  if (!descriptor?.get) return
  const probe = window.document.createElement('p')
  try {
    if (descriptor.get.call(probe) === 'P') return
  } catch {
    return
  }
  const baseGetter = descriptor.get
  Object.defineProperty(nodePrototype, 'nodeName', {
    configurable: true,
    enumerable: descriptor.enumerable ?? false,
    get(this: Node): string {
      switch (this.nodeType) {
        case 1: return (this as Element).tagName
        case 3: return '#text'
        case 8: return '#comment'
        case 9: return '#document'
        case 11: return '#document-fragment'
        default: return baseGetter.call(this)
      }
    },
  })
}

patchBrokenNodeNameGetterIfPresent()
