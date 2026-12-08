import { DocWords } from '@shopos/core'

/**
 * The fixed words one block prints, each in a box the shop can retype.
 *
 * The box shows the standard words greyed until something is typed, and
 * emptying it goes back to them: a line the law asks for -- the title, the
 * Rule 49 sentence -- can be reworded here but not removed. Turning the block
 * off is how a line goes.
 */
export function BlockWords({ block, roll, words, onChange }: {
  block: string
  roll: boolean
  words: DocWords.Words
  onChange: (words: DocWords.Words) => void
}) {
  const paper: DocWords.Paper = roll ? 'roll' : 'sheet'
  const defs = DocWords.wordsOn(paper).filter((w) => w.block === block)
  if (defs.length === 0) return null

  function set(key: DocWords.WordKey, text: string) {
    const next = { ...words }
    if (text === '') delete next[key]
    else next[key] = text
    onChange(next)
  }

  return (
    <div className="block-words">
      <div className="block-words-head">Words on the paper</div>
      {defs.map((def) => {
        const standard = DocWords.standardWord(def.key, paper)
        const mine = words[def.key] ?? ''
        /* The till printer has no Tamil and no rupee sign: what it cannot draw
           comes out as "?". Said here, where the word is typed, not on paper. */
        const unprintable = roll && /[^\x20-\x7e]/.test(mine)
        return (
          <label key={def.key} className="word-row">
            <span className="word-standard">{standard}</span>
            <input
              className="input"
              value={mine}
              placeholder={standard}
              maxLength={DocWords.WORD_MAX}
              onChange={(e) => set(def.key, e.target.value)}
            />
            {def.note && <span className="block-note">{def.note}</span>}
            {unprintable && (
              <span className="block-note bad">
                The till printer cannot print some of these letters; they come out as “?”. Use English
                letters here, or print on A4.
              </span>
            )}
          </label>
        )
      })}
    </div>
  )
}
