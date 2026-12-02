import { useEffect, useRef, useState } from 'react'

/**
 * The search box on Items, holding its own text.
 *
 * It used to be the page's state, so every keystroke re-drew the whole item
 * list: a barcode scanner's thirteen digits came up one at a time and then sat
 * there, because Enter did nothing. Now typing re-draws only this box. The page
 * hears the term once typing pauses, and at once on Enter -- which is also how
 * a scanner ends -- so a scanned code opens its item straight away, as it goes
 * onto the bill at the counter.
 */
export function ItemSearch({ onSearch, onEnter }: {
  /** The term to list items for, after a pause in typing. */
  onSearch: (term: string) => void
  /** Enter: the term as typed, searched now rather than after the pause. */
  onEnter: (term: string) => void
}) {
  const [text, setText] = useState('')
  const search = useRef(onSearch)
  search.current = onSearch
  const entered = useRef<string | null>(null)

  useEffect(() => {
    // Enter has already searched for this exact text; the pause need not again.
    if (entered.current === text) return
    const id = setTimeout(() => search.current(text), text === '' ? 0 : 140)
    return () => clearTimeout(id)
  }, [text])

  return (
    <input
      className="input search" placeholder="Search or scan items" id="product-search"
      value={text}
      onChange={(e) => { entered.current = null; setText(e.target.value) }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && text !== '') { e.preventDefault(); entered.current = null; setText(''); return }
        if (e.key !== 'Enter') return
        e.preventDefault()
        entered.current = text
        search.current(text)
        onEnter(text.trim())
      }}
    />
  )
}
