/** Edge 151 baseline: copy through the async Clipboard API and surface failures. */
export async function copyText(text: string): Promise<boolean> {
  await navigator.clipboard.writeText(text)
  return true
}
