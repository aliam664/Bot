-- Only service_role may refresh validated rounds; no answer is exposed while a round is open.
grant execute on function public.uhm_fun_view(bigint) to service_role;
