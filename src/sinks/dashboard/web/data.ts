import type { DashboardData } from "../../../contract/dashboard.js";

export const DASHBOARD_SCHEMA = "corlecti-meter/dashboard@1";

/** Nothing read yet: no row in any slot and `asOf.at` null, so a page built from it shows every cost as n/a. */
export function emptyData(tz: string, today: string): DashboardData {
  return {
    schema: DASHBOARD_SCHEMA,
    tz,
    today,
    asOf: { source: "board", at: null },
    usage: [],
    skipped: {},
    refused: {},
  };
}
