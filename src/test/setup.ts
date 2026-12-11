import '@testing-library/jest-dom/vitest'
import { afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
})

// jsdom does not implement these browser APIs
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

if (!('ResizeObserver' in window)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(window, 'ResizeObserver', {
    writable: true,
    value: ResizeObserverStub,
  })
}

// ProseMirror / TipTap call layout APIs missing in jsdom when scrolling selection into view
const emptyRect = () => ({
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  toJSON: () => ({}),
})
const emptyRectList = () => Object.assign([], { item: () => null }) as unknown as DOMRectList

if (typeof Range !== 'undefined') {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = emptyRectList
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = emptyRect
  }
}
if (!Element.prototype.getClientRects) {
  Element.prototype.getClientRects = emptyRectList
}
const textProto = Text.prototype as unknown as { getClientRects?: () => DOMRectList }
if (!textProto.getClientRects) {
  textProto.getClientRects = emptyRectList
}
if (!document.elementFromPoint) {
  document.elementFromPoint = () => null
}

