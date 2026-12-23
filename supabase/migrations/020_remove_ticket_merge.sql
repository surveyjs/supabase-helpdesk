-- Retire the merge operation while keeping previously merged ticket links and history.
DROP FUNCTION IF EXISTS public.merge_ticket_group(bigint, bigint[], uuid, text, boolean, boolean);
NOTIFY pgrst, 'reload schema';
