// One run: sync members' rank tags (member tag or admin custom title) per group via uhm_rank_*
// (take → snapshot → plan/commit per member → finish), never overwriting tags set by hand.
import { createRpc } from "../_shared/supabase.ts";
import { createTelegram } from "../_shared/telegram.ts";

/** uhm_rank_* SQL functions. */
const rpc = createRpc("uhm_rank_", (res) => Error("database " + res.status));
const telegram = createTelegram({
  fail: (_method, res, data) => Error(`telegram ${res.status}: ${String(data.description || "").slice(0, 120)}`),
});

/** Marks appended to the tag of places 1, 2 and 3. */
const RANK_MARKS = ["𝟏ˢᵗ", "𝟐ⁿᵈ", "𝟑ʳᵈ"];
/** Telegram's limit for member tags / admin titles. */
const MAX_TAG_LENGTH = 16;

interface RankJob {
  chat_id: number;
  lease_id: string;
  revision: number;
}

/** Bring one group's tags in line with its leaderboard. Returns the number of failed members. */
async function reconcile(job: RankJob) {
  const lease = job.lease_id, chat = job.chat_id;
  const note = (user: number, error: string) =>
    rpc("note", { p_chat: chat, p_lease: lease, p_user: user, p_error: error });
  const snap = await rpc("snapshot", { p_chat: chat, p_lease: lease });
  if (!snap) throw Error("lease expired");
  const leaders: any[] = snap.leaders || [], states: any[] = snap.managed || [];
  const stateMap = new Map(states.map((s) => [String(s.user_id), s]));
  // Top 3 get a mark; everybody we manage but who dropped out gets it removed (mark null).
  const targets = new Map<string, { id: number; mark: string | null }>(
    leaders.slice(0, 3).map((x, i) => [String(x.user_id), { id: x.user_id, mark: RANK_MARKS[i] }]),
  );
  for (const state of states) {
    if (!targets.has(String(state.user_id))) targets.set(String(state.user_id), { id: state.user_id, mark: null });
  }
  let failed = 0;
  for (const { id, mark } of targets.values()) {
    const state = stateMap.get(String(id));
    if (state?.blocked) continue;
    try {
      const m = await telegram("getChatMember", { chat_id: chat, user_id: id }), admin = m.status === "administrator";
      if (!["member", "restricted"].includes(m.status) && !admin) {
        await note(id, "unsupported_" + String(m.status || "unknown").slice(0, 30));
        continue;
      }
      if (admin && !m.can_be_edited) {
        await note(id, "admin_not_editable");
        continue;
      }
      const current = String((admin ? m.custom_title : m.tag) || "");
      if (
        state && ![state.base_tag, state.applied_tag, state.planned_tag].filter((x) => x !== null).includes(current)
      ) {
        await rpc("block", { p_chat: chat, p_lease: lease, p_user: id, p_error: "tag_modified_externally" });
        continue;
      }
      const base = state ? state.base_tag : current;
      if (mark === null && !state) continue;
      const desired = mark === null ? base : base ? `${base} ${mark}` : mark;
      if ([...desired].length > MAX_TAG_LENGTH) {
        await note(id, "tag_too_long");
        continue;
      }
      const planned = await rpc("plan", { p_chat: chat, p_lease: lease, p_user: id, p_base: base, p_target: desired });
      if (!planned) throw Error("lease expired");
      if (
        current !== desired && await telegram(
            admin ? "setChatAdministratorCustomTitle" : "setChatMemberTag",
            admin
              ? { chat_id: chat, user_id: id, custom_title: desired }
              : { chat_id: chat, user_id: id, tag: desired },
          ) !== true
      ) throw Error("telegram tag update rejected");
      if (
        !await rpc("commit", { p_chat: chat, p_lease: lease, p_user: id, p_target: desired, p_remove: mark === null })
      ) {
        throw Error("lease expired");
      }
    } catch (e) {
      console.error("rank member failed", String(e));
      try {
        await note(id, String(e).slice(0, 80));
      } catch (_) { /* best effort */ }
      failed++;
    }
  }
  return failed;
}

export async function runRankTags() {
  const jobs: RankJob[] = await rpc("take", { p_limit: 3 });
  let completed = 0, failed = 0;
  for (const job of jobs) {
    let error: string | null = null;
    try {
      if (await reconcile(job)) error = "member_sync_failed";
    } catch (e) {
      console.error("rank job failed", String(e));
      error = "sync_failed";
    }
    await rpc("finish", { p_chat: job.chat_id, p_lease: job.lease_id, p_revision: job.revision, p_error: error });
    if (error) failed++;
    else completed++;
  }
  return { leased: jobs.length, completed, failed };
}
