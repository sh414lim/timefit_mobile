import { expect, test } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadMobilePayroll, loadSavedMobilePayroll, payrollViewKey, summarizeSavedPayroll, type PayrollLine } from "../src/admin/mobile-payroll";

const line = (id: string, staff_id: string, estimated_total: number): PayrollLine => ({
  id, staff_id, estimated_total, pay_type: "hourly", worked_minutes: 480, completed_work_days: 1, approved_leave_days: 0,
});

function fakeClient({ rosterError = false, labelsDenied = false, lines = [line("1", "current", 96000), line("2", "historical", 42000)] } = {}) {
  const details: Array<{ table: string; op: string; args: unknown[] }> = [];
  const client = {
    from(table: string) {
      const calls: Array<{ op: string; args: unknown[] }> = [];
      const invoked = (key: string) => calls.find(call => call.op === key);
      const resolve = () => {
        if (table === "timefit_user_payroll_drafts") {
          const month = calls.find(call => call.op === "eq" && call.args[0] === "settlement_month")?.args[1];
          return month === "2026-12-01" ? { error: new Error("draft unavailable") } : { data: { id: "month-one", status: "draft", updated_at: "2026-11-30" } };
        }
        if (table === "timefit_user_payroll_draft_lines") {
          const [first, last] = (invoked("range")?.args || []) as number[];
          return { data: lines.slice(first, last + 1) };
        }
        if (table === "timefit_user_staff" && invoked("is")) {
          return rosterError ? { error: new Error("archived_at missing") } :
            { data: [{ id: "current", display_name: "현재 직원", pay_type: "hourly", department: "홀" }] };
        }
        if (table === "timefit_user_staff") {
          return labelsDenied ? { error: new Error("not allowed") } : { data: [{ id: "current", display_name: "현재 직원" }, { id: "historical", display_name: "이전 직원" }] };
        }
        return { data: [] };
      };
      const chain = new Proxy({}, { get: (_, op: string) => {
        if (op === "then") return (done: (value: unknown) => void) => Promise.resolve(resolve()).then(done);
        return (...args: unknown[]) => {
          details.push({ table, op, args });
          calls.push({ op, args });
          return chain;
        };
      } });
      return chain;
    },
  };
  return { client: client as unknown as SupabaseClient, details };
}

test("every saved line is visible even if not in today's contract roster", async () => {
  const { client, details } = fakeClient();
  const workspace = await loadMobilePayroll(client, "o", "2026-11");
  expect(workspace.staff.map(x => x.id)).toEqual(["current"]);
  const projected = summarizeSavedPayroll(workspace);
  expect(projected.rows.map(x => x.label)).toEqual(["현재 직원", "이전 직원"]);
  expect(projected.total).toBe(138000);
  expect(details).toContainEqual({ table: "timefit_user_staff", op: "eq", args: ["organization_id", "o"] });
});
test("roster or name errors do not suppress the stored amounts and no roster is fabricated", async () => {
  const { client } = fakeClient({ rosterError: true, labelsDenied: true });
  const workspace = await loadMobilePayroll(client, "o", "2026-11");
  expect(workspace.rosterAvailable).toBe(false);
  expect(workspace.staff).toEqual([]);
  expect(summarizeSavedPayroll(workspace).total).toBe(138000);
  expect(summarizeSavedPayroll(workspace).rows[1].label).toBe("직원 · orical");
});
test("a failing month does not resolve to the previous month or same identity key", async () => {
  const { client } = fakeClient();
  await expect(loadSavedMobilePayroll(client, "o", "2026-12")).rejects.toThrow("draft unavailable");
  expect(payrollViewKey("u", "o", "2026-11")).not.toBe(payrollViewKey("u", "o", "2026-12"));
  expect(payrollViewKey("u", "o", "2026-11")).not.toBe(payrollViewKey("u", "other", "2026-11"));
});
test("a full 500-row page cannot masquerade as the whole payroll", async () => {
  const lines = Array.from({ length: 501 }, (_, n) => line(String(n), "staff" + n, 100));
  const { client } = fakeClient({ lines });
  const saved = await loadSavedMobilePayroll(client, "o", "2026-11");
  expect(saved.lines).toHaveLength(501);
  expect(summarizeSavedPayroll(saved).total).toBe(50100);
});
