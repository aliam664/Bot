// uhm-rank-tags — cron worker (x-uhm-job-secret).
// Gives the top 3 players of each group a 𝟏ˢᵗ/𝟐ⁿᵈ/𝟑ʳᵈ member tag (or admin title).
// Never overwrites an externally changed tag or title.
import { reportError } from "../_shared/alert.ts";
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { guard, JOB_HEADER, jobError } from "../_shared/http.ts";
import { runRankTags } from "./worker.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, JOB_SECRET],
    header: JOB_HEADER,
    secret: JOB_SECRET,
  });
  if (denied) return denied;
  try {
    return Response.json(await runRankTags());
  } catch (e) {
    console.error("rank worker failed", String(e));
    await reportError("uhm-rank-tags", "job", e, { impact: "تگ رتبه‌ها به‌روز نشدن." });
    return jobError();
  }
});
