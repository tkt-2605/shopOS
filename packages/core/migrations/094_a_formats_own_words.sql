-- The words a printed bill uses, in the shop's own phrasing.
--
-- "Subtotal", "TOTAL", "Ph:", the title and the Rule 49 sentence under it were
-- typed into the renderers, so a shop that wanted "Grand total", a Tamil
-- heading, or the composition statement in its own words could not have them.
-- `words` is a JSON object, key to text, over the keys `domain/docWords.ts`
-- lists. Null, or a key left out, prints the standard words, which is what
-- every format printed until now -- so nothing on any bill changes until a
-- shop types something.
--
-- Additive. A till below 094 has no `words`; a format it edits and sends back
-- leaves the words a newer till holds as they were (`sync/record.ts`, upsert).

ALTER TABLE doc_formats ADD COLUMN words TEXT;
