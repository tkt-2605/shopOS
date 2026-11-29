-- Editing an issued bill is the administrator's alone.
--
-- `bill: amend` is now read: it is what lets a person edit a bill that has
-- been issued -- any line, the customer, how it was paid and the date it is
-- filed under (`services/billing/correct.ts`). Until now nothing read it, and
-- every seeded role but the cashier's was given every tick, so the Manager
-- role holds it without anyone having chosen that. It is taken off every
-- role but the seeded Admin; an owner who wants a manager to edit bills ticks
-- it again on the Roles screen.
--
-- No column and no table: a tick changed on each till by the same rule, so
-- every till ends with the same answer.

UPDATE role_permissions
   SET can_amend = 0
 WHERE resource = 'bill'
   AND role_id NOT IN (SELECT id FROM roles WHERE is_system = 1 AND name = 'Admin');
