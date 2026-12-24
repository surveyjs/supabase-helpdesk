-- 021 revoked the mailbox lease functions only FROM PUBLIC. Databases created
-- under Supabase's old default privileges grant every new function to anon and
-- authenticated explicitly (see 002), so on those anyone with the anon key could
-- take or release the lease and block incoming mail. Only the service role
-- may call them. Re-runnable.
REVOKE EXECUTE ON FUNCTION public.inbound_mailbox_try_lease(TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.inbound_mailbox_release_lease(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbound_mailbox_try_lease(TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.inbound_mailbox_release_lease(TEXT) TO service_role;
