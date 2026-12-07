-- An item's official unit code (foundation release, schema review f13).
--
-- The HSN summary in GSTR-1 counts goods in GSTN's Unit Quantity Codes: PCS,
-- KGS, BOX, DOZ and forty-odd more. Units here are what the shop calls them
-- -- piece, ream, packet -- and `uqcFor` (`domain/gstr1.ts`) guesses the code
-- from the name, with OTH for anything it does not know. OTH is accepted, but
-- a ream of paper or a strip of tablets has a code of its own, and the shop
-- had nowhere to say so.
--
-- `uqc` is that place: empty means "the guess from the base unit", which is
-- what every item has had until now, so nothing on any return changes until a
-- shop sets one. The codes allowed are held by the service (`UQC_CODES`).
--
-- Additive. A till below 092 has no `uqc`; an item it edits and sends back
-- leaves the code a newer till holds as it was (`sync/record.ts`, upsert).

ALTER TABLE products ADD COLUMN uqc TEXT;
