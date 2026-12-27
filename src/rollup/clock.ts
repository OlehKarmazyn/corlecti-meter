/**
 * The clock of every read command: the real time, or `METER_NOW` (any date string) when set, so tests and the gate
 * produce byte-stable output. An unreadable METER_NOW fails closed. Returns `YYYY-MM-DDTHH:mm:ss.sssZ`.
 */
export function nowIso(env: Record<string, string | undefined>): string {
  const override = env.METER_NOW;
  if (override === undefined || override === "") return new Date().toISOString();
  const parsed = new Date(override);
  if (Number.isNaN(parsed.getTime())) throw new Error(`METER_NOW: not a date: "${override}"`);
  return parsed.toISOString();
}
