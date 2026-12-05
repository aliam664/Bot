-- Follow-up to 20261205101400_uhm_quiz_topics_functions: recreating uhm_fun_start
-- picked up Supabase's default privileges (EXECUTE for anon and authenticated).
-- Restore the original access: owner + service_role only (the edge function and
-- pg_cron), exactly like the previous 4-argument version.
REVOKE ALL ON FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean, "p_category" "text", "p_level" "text") FROM PUBLIC, "anon", "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean, "p_category" "text", "p_level" "text") TO "service_role";
REVOKE ALL ON FUNCTION "public"."uhm_fun_view"("p_id" bigint) FROM PUBLIC, "anon", "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_fun_view"("p_id" bigint) TO "service_role";
