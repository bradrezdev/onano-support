export interface ChatTextPart {
  text: string
  href?: string
}

const linkPattern = /(?<![\p{L}\p{N}_@/.])(?:https?:\/\/|www\.)[^\s<>"'“”‘’«»]+/giu
const trailingPunctuation = /[.,!?;:…。，！？；：]$/u
const pairedPunctuation: Record<string, string | undefined> = { ')': '(', ']': '[', '}': '{' }

function trimLinkEnd(text: string) {
  const balance = new Map<string, number>()
  for (const char of text) balance.set(char, (balance.get(char) ?? 0) + 1)
  let end = text.length
  while (end > 0) {
    const last = text[end - 1]!
    const opening = pairedPunctuation[last]
    if (!trailingPunctuation.test(last) && (!opening || (balance.get(last) ?? 0) <= (balance.get(opening) ?? 0))) break
    balance.set(last, (balance.get(last) ?? 0) - 1)
    end--
  }
  return text.slice(0, end)
}

/** Split plain chat text without interpreting HTML or unsafe URL schemes. */
export function splitChatLinks(body: string): ChatTextPart[] {
  const parts: ChatTextPart[] = []
  let cursor = 0
  for (const match of body.matchAll(linkPattern)) {
    const text = trimLinkEnd(match[0])
    try {
      const url = new URL(/^www\./i.test(text) ? `https://${text}` : text)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue
      if (match.index > cursor) parts.push({ text: body.slice(cursor, match.index) })
      parts.push({ text, href: url.href })
      cursor = match.index + text.length
    } catch {
      // Invalid addresses remain plain text.
    }
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor) })
  return parts
}
