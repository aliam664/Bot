-- uhm-ai-assistant: three more free providers (xKiro, OrcaRouter, LLM7) and photo questions.
--
-- 1. uhm_ai_keys.provider / uhm_ai_sessions.provider accept 'xkiro', 'orcarouter', 'llm7'.
-- 2. uhm_ai_candidates(p_limit, p_models): optional regex on the model id, so a photo question
--    only gets vision-capable slots (the regex comes from providers.ts → VISION_MODELS).
--    Without p_models it behaves exactly as before.

alter table public.uhm_ai_keys drop constraint if exists uhm_ai_keys_provider_check;
alter table public.uhm_ai_keys add constraint uhm_ai_keys_provider_check
  check (provider in ('gemini', 'groq', 'openrouter', 'cloudflare', 'xkiro', 'orcarouter', 'llm7'));

alter table public.uhm_ai_sessions drop constraint if exists uhm_ai_sessions_provider_check;
alter table public.uhm_ai_sessions add constraint uhm_ai_sessions_provider_check
  check (provider in ('gemini', 'groq', 'openrouter', 'cloudflare', 'xkiro', 'orcarouter', 'llm7'));

-- Same function with one more optional argument (the old one-argument version is dropped so a
-- call with only p_limit stays unambiguous).
drop function if exists public.uhm_ai_candidates(integer);
create function public.uhm_ai_candidates(p_limit integer default 6, p_models text default null) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  with c as (
    select k.id as key_id, k.provider, m.model, m.rank, m.last_used_at, s.decrypted_secret as secret,
           row_number() over (partition by k.provider, m.model
                              order by m.last_used_at nulls first, k.id) as nth
    from uhm_ai_keys k
    join uhm_ai_models m on m.key_id = k.id
    join vault.decrypted_secrets s on s.id = k.secret_id
    where k.status = 'active' and m.enabled
      and (k.cooldown_until is null or k.cooldown_until <= now())
      and (m.cooldown_until is null or m.cooldown_until <= now())
      and (p_models is null or m.model ~ p_models)
  )
  select coalesce(jsonb_agg(jsonb_build_object('key_id', key_id, 'provider', provider, 'model', model,
                                               'secret', secret)
                            order by rank, last_used_at nulls first, key_id), '[]'::jsonb)
  from (select * from c where nth <= 2 order by rank, last_used_at nulls first, key_id
        limit least(greatest(coalesce(p_limit, 6), 1), 12)) x $$;

revoke all on function public.uhm_ai_candidates(integer, text) from public, anon, authenticated;
grant execute on function public.uhm_ai_candidates(integer, text) to service_role;
