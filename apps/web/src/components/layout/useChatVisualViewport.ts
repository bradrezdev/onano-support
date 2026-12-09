import { useEffect, type RefObject } from 'react'

const KEYBOARD_MIN_HEIGHT = 100

/** On iOS the keyboard resizes the visible viewport, not the page layout. */
export function useChatVisualViewport(shellRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
  useEffect(() => {
    const shell = shellRef.current
    const viewport = window.visualViewport
    if (!enabled || !shell || !viewport) return

    const mobile = window.matchMedia('(max-width: 1023px)')
    let frame = 0
    let width = window.innerWidth
    let restingHeight = Math.max(viewport.height, window.innerHeight)
    let keyboardOpen = false
    const reset = () => {
      delete shell.dataset.chatKeyboard
      shell.style.removeProperty('--chat-visible-height')
      shell.style.removeProperty('--chat-visible-top')
    }

    const update = () => {
      frame = 0
      const editor = document.activeElement
      const editing = editor?.matches('[data-chat-composer], [data-chat-keyboard-field]') && shell.contains(editor)
      const layoutHeight = Math.max(window.innerHeight, viewport.height)
      if (width !== window.innerWidth) {
        width = window.innerWidth
        restingHeight = layoutHeight
        keyboardOpen = false
      }
      if (!editing && !keyboardOpen) restingHeight = layoutHeight

      keyboardOpen = mobile.matches && Math.abs(viewport.scale - 1) < 0.02 &&
        Boolean(editing || keyboardOpen) &&
        Math.max(restingHeight, layoutHeight) - viewport.height > KEYBOARD_MIN_HEIGHT
      if (!keyboardOpen) {
        reset()
        return
      }
      // Do not move the document or the composer independently: changing the
      // shell leaves its fixed-height controls intact and shrinks just the history.
      shell.dataset.chatKeyboard = ''
      shell.style.setProperty('--chat-visible-height', `${viewport.height}px`)
      shell.style.setProperty('--chat-visible-top', `${Math.max(0, viewport.offsetTop)}px`)
    }

    const queueUpdate = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }

    viewport.addEventListener('resize', queueUpdate)
    viewport.addEventListener('scroll', queueUpdate)
    window.addEventListener('resize', queueUpdate)
    shell.addEventListener('focusin', queueUpdate)
    shell.addEventListener('focusout', queueUpdate)
    queueUpdate()
    return () => {
      window.cancelAnimationFrame(frame)
      viewport.removeEventListener('resize', queueUpdate)
      viewport.removeEventListener('scroll', queueUpdate)
      window.removeEventListener('resize', queueUpdate)
      shell.removeEventListener('focusin', queueUpdate)
      shell.removeEventListener('focusout', queueUpdate)
      reset()
    }
  }, [enabled, shellRef])
}
