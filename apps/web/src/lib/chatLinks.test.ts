import { describe, expect, it } from 'vitest'
import { splitChatLinks } from './chatLinks'

describe('splitChatLinks', () => {
  it('keeps whitespace and surrounding punctuation while preserving query parameters', () => {
    const input = 'Hola:\n(https://ejemplo.com/ruta?q=1&n=2), prueba www.ejemplo.org. ¡Listo!'
    expect(splitChatLinks(input)).toEqual([
      { text: 'Hola:\n(' },
      { text: 'https://ejemplo.com/ruta?q=1&n=2', href: 'https://ejemplo.com/ruta?q=1&n=2' },
      { text: '), prueba ' },
      { text: 'www.ejemplo.org', href: 'https://www.ejemplo.org/' },
      { text: '. ¡Listo!' },
    ])
  })

  it('keeps balanced URL punctuation but excludes unmatched chat delimiters', () => {
    expect(splitChatLinks('[https://ejemplo.com/Página_(123)].')).toEqual([
      { text: '[' },
      { text: 'https://ejemplo.com/Página_(123)', href: 'https://ejemplo.com/P%C3%A1gina_(123)' },
      { text: '].' },
    ])
  })

  it('does not interpret HTML, protocols other than HTTP(S), or deceptive credentials', () => {
    const input = '<script>alert(1)</script> javascript:alert(1) data:text/html;base64,SGk= ftp://www.ejemplo.org a@www.ejemplo.org https://cliente@otro.test'
    expect(splitChatLinks(input)).toEqual([{ text: input }])
  })
})
