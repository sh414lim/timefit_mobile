"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {readFinalizedMobilePayroll,type FinalizedMobilePayroll} from "@/admin/finalized-payroll";
import type { UserContext } from "@/auth/user-context";
import { getSupabaseBrowserClient } from "@/auth/supabase";
import { hasAnyManagementPermission, type MobileRoleContext } from "@/authorization/mobile-context";
import { isAuthorizationChangedError, requireFreshManagementAuthorization } from "@/authorization/action-guard";
import {
  loadMobilePayrollRoster, loadSavedMobilePayroll, payrollRate, payTypeLabels, payrollViewKey,
  saveMobilePayrollContract, summarizeSavedPayroll, type PayType, type SavedPayroll,
} from "@/admin/mobile-payroll";

const monthKey = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit" }).format(new Date());
const won = (value: number) => `${Math.round(value).toLocaleString("ko-KR")}원`;
type PayrollRead = SavedPayroll & { finalized?: FinalizedMobilePayroll };
type Result<T> = { key: string; loading: boolean; error?: string; data?: T };
type Roster = Awaited<ReturnType<typeof loadMobilePayrollRoster>>;

export function ManagerPayroll({ context, onAuthorizationChanged }: {
  context: MobileRoleContext; userContext: UserContext; onAuthorizationChanged: () => Promise<UserContext | null>;
}) {
  const canManage = hasAnyManagementPermission(context, ["payroll.manage"]);
  const [month, setMonth] = useState(monthKey());
  const [savedResult, setSavedResult] = useState<Result<PayrollRead> | null>(null);
  const [rosterResult, setRosterResult] = useState<Result<Roster> | null>(null);
  const [message, setMessage] = useState<{ key: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);
  const key = payrollViewKey(context.id, context.organizationId, month);
  const saved = savedResult?.key === key ? savedResult : null;
  const roster = rosterResult?.key === key ? rosterResult : null;
  const loading = !saved || saved.loading || !roster || roster.loading;
  const refresh = useCallback(() => {
    const request = ++seq.current;
    setSavedResult({ key, loading: true });
    setRosterResult({ key, loading: true });
    const client = getSupabaseBrowserClient();
    const legacy = () => loadSavedMobilePayroll(client, context.organizationId, month);
    const read = async (): Promise<PayrollRead> => {
      const checked = context.role === "owner" && process.env.NEXT_PUBLIC_TIMEFIT_PAYROLL_V1_READ_ENABLED === "1";
      if (!checked) return legacy();
      const finalized = await readFinalizedMobilePayroll(client, context.organizationId, month);
      if (!finalized) return legacy();
      return {draft:null,lines:[],staffNames:{},finalized};
    };
    void read().then(data => {
      if (request === seq.current) setSavedResult({ key, loading: false, data });
    }, () => {
      if (request === seq.current) setSavedResult({ key, loading: false, error: "선택한 월의 급여 데이터를 불러오지 못했어요." });
    });
    void loadMobilePayrollRoster(client, context.organizationId).then(data => {
      if (request === seq.current) setRosterResult({ key, loading: false, data });
    }, () => {
      if (request === seq.current) setRosterResult({ key, loading: false, error: "계약에 사용할 직원 목록을 확인하지 못했어요." });
    });
  }, [context.organizationId, context.role, key, month]);
  useEffect(() => {
    const timer = window.setTimeout(refresh, 0);
    return () => { window.clearTimeout(timer); seq.current += 1; };
  }, [refresh]);

  const finalized = saved?.data?.finalized;
  const savedAmount = saved?.data && summarizeSavedPayroll(saved.data);
  const rosterData = roster?.data;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const staffId = String(form.get("staffId"));
    if (!canManage || !rosterData?.staff.some(staff => staff.id === staffId)) return;
    const rate = Number(form.get("rate"));
    if (!rate || rate < 1) { setMessage({ key, text: "적용 단가를 확인해 주세요." }); return; }
    const submitScope = seq.current;
    setSaving(true);
    setMessage(null);
    try {
      const client = getSupabaseBrowserClient();
      await requireFreshManagementAuthorization(client, context.organizationId, ["payroll.manage"]);
      await saveMobilePayrollContract(client, context.organizationId, {
        staffId, payType: String(form.get("payType")) as PayType, rate,
        effectiveFrom: String(form.get("effectiveFrom")), memo: String(form.get("memo") || ""),
      });
      formElement.reset();
      setMessage({ key, text: "급여 계약 이력을 저장했어요." });
      if (submitScope === seq.current) refresh();
    } catch (error) {
      const lostAuthorization = isAuthorizationChangedError(error);
      setMessage({ key, text: lostAuthorization ? "급여 관리 권한이 변경되어 저장하지 않았어요." : "급여 계약을 저장하지 못했어요." });
      if (lostAuthorization) await onAuthorizationChanged();
    } finally { setSaving(false); }
  }

  return <section className="mobile-admin-page">
    {message?.key === key && <p className="admin-message" role="status">{message.text}</p>}
    <div className="admin-toolbar"><label>정산 월<input type="month" value={month} disabled={saving}
      onChange={event => { if (event.target.value) setMonth(event.target.value); }}/></label>
      <button onClick={refresh} disabled={loading}>{loading ? "동기화 중…" : "새로고침"}</button></div>
    <article className="admin-summary-card"><span>{month} {finalized ? "확정 급여" : "저장된 급여 초안"}</span>
      <strong>{!saved || saved.loading ? "조회 중…" : saved.error ? "조회할 수 없음" :
        finalized ? `${finalized.employees.length}명 · ${won(finalized.employees.reduce((a,row)=>a+row.net,0))}` : saved.data?.draft && savedAmount ? `${savedAmount.rows.length}명 · ${won(savedAmount.total)}` : "아직 없음"}</strong>
      <small>{saved?.error || (finalized ? `정산 확정 · v${finalized.revision} · 실지급액 합계` : saved?.data?.draft ?
        `상태 ${saved.data.draft.status} · ${new Date(saved.data.draft.updated_at).toLocaleString("ko-KR")}` :
        saved?.data ? "웹에서 급여 초안을 저장하면 여기에서 확인할 수 있어요." : "")}</small>
    </article>
    {finalized && <section className="admin-card"><header><div><span>확정된 금액</span><h2>직원별 확정 급여</h2></div></header>
      <div className="admin-list">{finalized.employees.map(row => <article key={row.staffId}><div><strong>{row.name}</strong>
        <small>지급 {won(row.gross)} · 공제 {won(row.deduction)} · 지급일 {row.actualPayDate || "미확인"}</small></div><span>{won(row.net)}</span></article>)}</div></section>}
    {!finalized && !!savedAmount?.rows.length && <section className="admin-card"><header><div><span>저장 당시 금액</span><h2>직원별 급여 초안</h2></div></header>
      <div className="admin-list">{savedAmount.rows.map(line => <article key={line.id}><div><strong>{line.label}</strong>
        <small>{payTypeLabels[line.pay_type]} · 기록 {line.staff_id.slice(-6)}</small></div><span>{won(Number(line.estimated_total))}</span></article>)}</div></section>}
    {!!rosterData?.staff.length && <section className="admin-card"><header><div><span>급여 초안과 별도</span><h2>현재 조회 가능한 직원 계약</h2></div></header>
      <div className="admin-list">{rosterData.staff.map(staff => {
        const contract = rosterData.contracts.find(item => item.staff_id === staff.id && item.effective_from <= `${month}-31`);
        return <article key={staff.id}><div><strong>{staff.name}</strong><small>{staff.categoryName ?? "소속 미지정"}</small></div>
          <span>{contract ? won(payrollRate(contract)) : "계약 없음"}</span></article>;
      })}</div></section>}
    {canManage && <section className="admin-card"><header><div><span>권한 확인 후 저장</span><h2>급여 계약 이력 추가</h2></div></header>
      {!rosterData?.staff.length ? <p className="admin-message" role="status">{roster?.error || (roster?.data ? "계약을 등록할 직원이 없어요." : "직원 목록을 확인하고 있어요.")}</p> :
        <form className="admin-form" key={key} onSubmit={submit}>
          <label>직원<select name="staffId" required defaultValue=""><option value="">선택</option>
            {rosterData.staff.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
          <label>급여 형태<select name="payType" required defaultValue="hourly">
            {Object.entries(payTypeLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          <label>적용 단가<input name="rate" type="number" min="1" inputMode="numeric" required/></label>
          <label>적용 시작일<input name="effectiveFrom" type="date" required defaultValue={`${month}-01`}/></label>
          <label>메모<input name="memo" maxLength={200} placeholder="선택"/></label>
          <button className="primary-button" disabled={saving}>{saving ? "저장 중…" : "계약 저장"}</button></form>}
    </section>}
  </section>;
}
