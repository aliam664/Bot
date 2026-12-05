// Registry of scenario suites, one per Edge Function.
import type { Scenario } from "./world.ts";
import { scenarios as wordle } from "../scenarios/uhm-wordle.ts";
import { scenarios as groupFun } from "../scenarios/uhm-group-fun.ts";
import { scenarios as adminDashboard } from "../scenarios/uhm-admin-dashboard.ts";
import { scenarios as wordchain } from "../scenarios/uhm-wordchain-service.ts";
import { scenarios as dooz } from "../scenarios/uhm-dooz-gateway.ts";
import { scenarios as analytics } from "../scenarios/uhm-analytics-gateway.ts";
import { scenarios as booking } from "../scenarios/uhm-telegram-booking.ts";
import { scenarios as workers } from "../scenarios/workers.ts";

export const SUITES: Record<string, Scenario[]> = {
  "uhm-wordle": wordle,
  "uhm-group-fun": groupFun,
  "uhm-admin-dashboard": adminDashboard,
  "uhm-wordchain-service": wordchain,
  "uhm-dooz-gateway": dooz,
  "uhm-analytics-gateway": analytics,
  "uhm-telegram-booking": booking,
  "uhm-group-cleanup": workers["uhm-group-cleanup"],
  "uhm-idle-cleanup": workers["uhm-idle-cleanup"],
  "uhm-notification-worker": workers["uhm-notification-worker"],
  "uhm-rank-tags": workers["uhm-rank-tags"],
};

const root = new URL("../../", import.meta.url);
export const sourceEntry = (slug: string) => new URL(`supabase/functions/${slug}/index.ts`, root).href;
export const liveEntry = (slug: string) => new URL(`supabase/live/functions/${slug}/index.ts`, root).href;
