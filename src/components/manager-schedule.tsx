"use client";

import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import type {UserContext} from "@/auth/user-context";
import {getSupabaseBrowserClient} from "@/auth/supabase";
import {hasAnyManagementPermission,type MobileRoleContext} from "@/authorization/mobile-context";
import {isAuthorizationChangedError,requireFreshManagementAuthorization} from "@/authorization/action-guard";
import {useUpdateSafetyBlocker} from "@/pwa/update-safety";
import {addDays,dateKeyInTimeZone,startOfWeek} from "@/schedule/mobile-schedule";
import {cancelManagerSchedule,loadManagerScheduleRange,managerScheduleCacheKey,notificationStatusLabel,saveManagerSchedule,validateManagerScheduleDraft,type ManagerScheduleDraft,type ManagerScheduleItem,type ManagerScheduleRange} from "@/schedule/manager-schedule";

const weekdays=["월","화","수","목","금","토","일"];
const blankDraft=(date:string,staffId=""):ManagerScheduleDraft=>({id:null,staffId,workDate:date,startsAt:"09:00",endsAt:"18:00",breakMinutes:60,shiftName:"일반 근무",isDayOff:false,managerNote:"",expectedRevision:null});
const shortTime=(value:string|null)=>value?.slice(0,5)??"—";
function errorMessage(error:unknown){const message=String((error as {message?:string})?.message??error);if(message.includes("schedule_time_conflict"))return "이미 등록된 일정과 시간이 겹쳐요.";if(message.includes("schedule_leave_conflict"))return "승인된 휴가와 시간이 겹쳐요.";if(message.includes("schedule_revision_changed"))return "다른 관리자가 먼저 수정했어요. 최신 일정을 다시 불러왔습니다.";if(message.includes("authorization_changed")||message.includes("schedule_manage_denied"))return "관리 권한이 변경되어 저장하지 않았어요.";return "일정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.";}

export function ManagerSchedule({context,userContext,onAuthorizationChanged}:{context:MobileRoleContext;userContext:UserContext;onAuthorizationChanged:()=>Promise<UserContext|null>}){
  const canEdit=hasAnyManagementPermission(context,["schedule.manage"]);
  const [selectedDate,setSelectedDate]=useState(()=>dateKeyInTimeZone(new Date(),"Asia/Seoul"));
  const from=startOfWeek(selectedDate),to=addDays(from,6),cacheKey=managerScheduleCacheKey(userContext.profile?.id??"manager",context.organizationId,from,to);
  const [range, setRange] = useState<{
    key: string;
    data: ManagerScheduleRange | null;
    loading: boolean;
    failed: boolean;
  } | null>(null);
  const request = useRef<symbol | null>(null);
  const visibleRange = range?.key === cacheKey ? range : null;
  const data = visibleRange?.data ?? null;
  const loading = visibleRange?.loading ?? true;
  const failed = visibleRange?.failed ?? false;
  const [saving, setSaving] = useState(false);
  const [draftError, setDraftError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [draft,setDraft]=useState<ManagerScheduleDraft|null>(null),[confirm,setConfirm]=useState<"save"|"cancel"|null>(null),[requestKey,setRequestKey]=useState(()=>crypto.randomUUID());
  useUpdateSafetyBlocker("manager-schedule-write","직원 일정을 저장 중이에요",saving);

  const refresh = useCallback(async (cached: ManagerScheduleRange | null = null) => {
    const token = Symbol();
    request.current = token;
    setRange((current) => ({
      key: cacheKey,
      data: cached ?? (current?.key === cacheKey ? current.data : null),
      loading: true,
      failed: false,
    }));
    try {
      const next = await loadManagerScheduleRange(getSupabaseBrowserClient(), context.organizationId, from, to);
      if (request.current !== token) return;
      setRange({ key: cacheKey, data: next, loading: false, failed: false });
      try {
        window.sessionStorage.setItem(cacheKey, JSON.stringify(next));
      } catch {
        // The freshly loaded week is already available in memory.
      }
    } catch {
      if (request.current !== token) return;
      setRange((current) => ({
        key: cacheKey,
        data: current?.key === cacheKey ? current.data : null,
        loading: false,
        failed: true,
      }));
    }
  }, [cacheKey, context.organizationId, from, to]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      let cached: ManagerScheduleRange | null = null;
      try {
        const value = window.sessionStorage.getItem(cacheKey);
        cached = value ? JSON.parse(value) as ManagerScheduleRange : null;
      } catch {
        // The request can load the week even when the cache is unavailable.
      }
      void refresh(cached);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      request.current = null;
    };
  }, [cacheKey, refresh]);

  const categories = useMemo(() =>
    [...new Set((data?.staff ?? []).map((staff) => staff.category_name?.trim() || "미분류"))]
      .sort((a, b) => Number(a === "미분류") - Number(b === "미분류") || a.localeCompare(b, "ko")),
  [data?.staff]);
  const selectedCategory = categories.includes(category) ? category : "";
  const visibleStaff = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase("ko");
    return (data?.staff ?? []).filter((staff) => {
      const department = staff.category_name?.trim() || "미분류";
      return (!selectedCategory || department === selectedCategory)
        && [staff.name, staff.job_title, department].join(" ").toLocaleLowerCase("ko").includes(keyword);
    });
  }, [selectedCategory, data?.staff, search]);
  const selectedItems=useMemo(()=>{const grouped=new Map<string,ManagerScheduleItem[]>();for(const item of (data?.items??[]).filter(row=>row.work_date===selectedDate))grouped.set(item.staff_id,[...(grouped.get(item.staff_id)??[]),item]);return grouped;},[data?.items,selectedDate]);
  const leaveByStaff=useMemo(()=>new Map((data?.leaves??[]).filter(leave=>leave.starts_on<=selectedDate&&selectedDate<=leave.ends_on).map(leave=>[leave.staff_id,leave])),[data?.leaves,selectedDate]);

  function openNew(staffId = visibleStaff[0]?.id ?? data?.staff[0]?.id ?? "") {
    setDraftError("");
    setConfirm(null);
    setRequestKey(crypto.randomUUID());
    setDraft(blankDraft(selectedDate, staffId));
  }
  function openEdit(item: ManagerScheduleItem) {
    setDraftError("");
    setConfirm(null);
    setRequestKey(crypto.randomUUID());
    setDraft({
      id: item.id, staffId: item.staff_id, workDate: item.work_date,
      startsAt: item.starts_at?.slice(0, 5) ?? "09:00",
      endsAt: item.ends_at?.slice(0, 5) ?? "18:00",
      breakMinutes: item.break_minutes, shiftName: item.shift_name,
      isDayOff: item.is_day_off, managerNote: item.manager_note ?? "", expectedRevision: item.schedule_revision,
    });
  }
  function beginSave() {
    if (!draft) return;
    const validation = validateManagerScheduleDraft(draft, data?.items ?? [], data?.leaves ?? []);
    setDraftError(validation ?? "");
    if (!validation) setConfirm("save");
  }
  async function submit(action: "save" | "cancel") {
    if (!draft || saving) return;
    setSaving(true);
    setDraftError("");
    try {
      const client = getSupabaseBrowserClient();
      await requireFreshManagementAuthorization(client, context.organizationId, ["schedule.manage"]);
      const item = action === "cancel" ? data?.items.find((row) => row.id === draft.id) : null;
      if (action === "cancel" && !item) throw new Error("schedule_revision_changed");
      const result = item
        ? await cancelManagerSchedule(client, context.organizationId, item, requestKey)
        : await saveManagerSchedule(client, context.organizationId, draft, requestKey);
      setNotice(`${action === "cancel" ? "일정을 취소했어요." : "일정을 저장했어요."} ${notificationStatusLabel(result.notification_status)}`);
      setDraft(null);
      setConfirm(null);
      setRequestKey(crypto.randomUUID());
      if (action === "save") setSelectedDate(draft.workDate);
      if (action === "save" && (draft.workDate < from || draft.workDate > to)) {
        return;
      }
      await refresh();
    } catch (nextError) {
      setDraftError(errorMessage(nextError));
      setConfirm(null);
      if (isAuthorizationChangedError(nextError)) await onAuthorizationChanged();
      if (String((nextError as {message?:string})?.message ?? "").includes("schedule_revision_changed")) await refresh();
    } finally {
      setSaving(false);
    }
  }

  const dayDescription = (date: string) => new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short",
  }).format(new Date(`${date}T00:00:00Z`));
  const statusLabel = (status: string) => status === "pending" ? "승인 대기" : status === "rejected" ? "반려" : "확정";
  return <section className="manager-schedule">
    {!canEdit&&<div className="manager-schedule-readonly">조회 권한으로 보고 있어요. 일정 추가·수정은 관리자에게 요청해 주세요.</div>}
    {notice && <div className="manager-schedule-notice" role="status">{notice}<button type="button" onClick={() => setNotice("")}>닫기</button></div>}
    <section className="manager-schedule-period" aria-label="주간 일정 선택">
      <div className="manager-schedule-toolbar">
        <button type="button" aria-label="이전 주" onClick={() => setSelectedDate((date) => addDays(date, -7))}>‹</button>
        <div><strong>주간 스케줄</strong><span aria-live="polite">{from} ~ {to}</span></div>
        <button type="button" aria-label="다음 주" onClick={() => setSelectedDate((date) => addDays(date, 7))}>›</button>
      </div>
      <div className="manager-schedule-period-actions">
        <button type="button" onClick={() => setSelectedDate(dateKeyInTimeZone(new Date(), "Asia/Seoul"))}>오늘</button>
        <button type="button" className="schedule-refresh" onClick={() => void refresh()} disabled={loading}>{data && loading ? "동기화 중…" : "새로고침"}</button>
      </div>
      <div className="manager-week" role="group" aria-label="근무일 선택">
        {weekdays.map((label, index) => {
          const date = addDays(from, index);
          const count = data?.items.filter((item) => item.work_date === date).length;
          return (
            <button type="button" key={date} aria-label={dayDescription(date)} aria-pressed={date === selectedDate}
              className={date === selectedDate ? "active" : ""} onClick={() => setSelectedDate(date)}>
              <span>{label}</span><strong>{Number(date.slice(8))}</strong>{count !== undefined && <small>{count}건</small>}
            </button>
          );
        })}
      </div>
    </section>
    {failed && (
      <div className="manager-schedule-error" role="alert">
        {data ? "최신 일정을 확인하지 못했어요." : "직원 일정을 불러오지 못했어요."}
        <button type="button" onClick={() => void refresh()}>다시 시도</button>
      </div>
    )}
    {!data && loading && <div className="manager-schedule-state" role="status" aria-busy="true">직원 일정을 불러오고 있어요.</div>}
    {data && <>
    <div className="manager-schedule-heading">
      <div><span>{dayDescription(selectedDate)} · {visibleStaff.length}명</span><h2>직원별 일정</h2></div>
      {canEdit && data.staff.length > 0 && <button type="button" className="primary-button" onClick={() => openNew()}>일정 추가</button>}
    </div>
    <div className="manager-schedule-filters">
      <label>직원 검색<input type="search" placeholder="이름, 부서, 직책" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      <label>부서<select aria-label="부서 필터" value={selectedCategory} onChange={(event) => setCategory(event.target.value)}>
        <option value="">전체 부서</option>{categories.map((name) => <option key={name} value={name}>{name}</option>)}
      </select></label>
    </div>
    <div className="manager-schedule-list">{visibleStaff.length?visibleStaff.map(staff=>{const staffItems=selectedItems.get(staff.id)??[],leave=leaveByStaff.get(staff.id);return <article key={staff.id}><div className="manager-schedule-person"><div><strong>{staff.name}</strong><small>{staff.category_name??"소속 미지정"} · {staff.job_title??"직원"}</small></div>{leave&&<span className="leave-chip">{leave.leave_type}</span>}</div>{staffItems.length?<div className="manager-shifts">{staffItems.map(item=><button key={item.id} className="manager-shift" onClick={()=>canEdit&&openEdit(item)} disabled={!canEdit}><span>{item.is_day_off?"휴무":`${shortTime(item.starts_at)} ~ ${shortTime(item.ends_at)}`}</span><strong>{item.shift_name}</strong><small>{statusLabel(item.approval_status)}{item.manager_note?` · ${item.manager_note}`:""}</small></button>)}</div>:<div className="manager-shift empty"><strong>등록된 일정 없음</strong>{canEdit&&<button type="button" onClick={()=>openNew(staff.id)}>추가</button>}</div>}</article>; }):<div className="manager-schedule-empty"><strong>조건에 맞는 직원이 없어요</strong><p>검색어 또는 부서 필터를 바꿔 주세요.</p></div>}</div>
    <p className="manager-schedule-sync">사업장 시간대 {data.timezone} · 마지막 동기화 {new Intl.DateTimeFormat("ko-KR",{hour:"2-digit",minute:"2-digit",timeZone:data.timezone}).format(new Date(data.serverTime))}</p>
    </>}
    {draft&&<div className="manager-schedule-modal" role="dialog" aria-modal="true" aria-label="직원 일정 편집"><div className="manager-schedule-sheet"><div className="manager-schedule-modal-heading"><div><span>{draft.id?"일정 수정":"새 일정"}</span><h2>{confirm?"최종 확인":"직원 근무 편성"}</h2></div><button aria-label="닫기" onClick={()=>{if(!saving){setDraft(null);setConfirm(null);}}}>×</button></div>{draftError && <div className="manager-schedule-error" role="alert">{draftError}</div>}{confirm?<div className="manager-schedule-confirm"><strong>{confirm==="cancel"?"이 일정을 취소할까요?":"이 일정으로 저장할까요?"}</strong><p>{data?.staff.find(staff=>staff.id===draft.staffId)?.name} · {draft.workDate}<br/>{draft.isDayOff?"휴무":`${draft.startsAt} ~ ${draft.endsAt} · 휴게 ${draft.breakMinutes}분`}</p><small>저장 직전에 최신 관리 권한과 일정 버전을 다시 확인합니다.</small><div><button className="secondary-button" onClick={()=>setConfirm(null)}>돌아가기</button><button className={confirm==="cancel"?"danger-button":"primary-button"} disabled={saving} onClick={()=>void submit(confirm)}>{saving?"처리 중…":confirm==="cancel"?"취소 확정":"저장 확정"}</button></div></div>:<div className="manager-schedule-form"><label>직원<select value={draft.staffId} disabled={Boolean(draft.id)} onChange={event=>setDraft({...draft,staffId:event.target.value})}>{data?.staff.map(staff=><option key={staff.id} value={staff.id}>{staff.name} · {staff.category_name??"미지정"}</option>)}</select></label><label>근무 날짜<input type="date" value={draft.workDate} onChange={event=>setDraft({...draft,workDate:event.target.value})}/></label><label className="dayoff-toggle"><input type="checkbox" checked={draft.isDayOff} onChange={event=>setDraft({...draft,isDayOff:event.target.checked})}/><span>휴무일로 등록</span></label>{!draft.isDayOff&&<div className="manager-schedule-times"><label>출근<input type="time" value={draft.startsAt} onChange={event=>setDraft({...draft,startsAt:event.target.value})}/></label><label>퇴근<input type="time" value={draft.endsAt} onChange={event=>setDraft({...draft,endsAt:event.target.value})}/></label><label>휴게(분)<input type="number" min="0" max="480" step="10" value={draft.breakMinutes} onChange={event=>setDraft({...draft,breakMinutes:Number(event.target.value)})}/></label></div>}<label>근무명<input maxLength={80} value={draft.shiftName} onChange={event=>setDraft({...draft,shiftName:event.target.value})}/></label><label>관리자 메모 <small>{draft.managerNote.length}/500</small><textarea maxLength={500} value={draft.managerNote} onChange={event=>setDraft({...draft,managerNote:event.target.value})} placeholder="인수인계 등 내부 메모"/></label><div className="manager-schedule-actions">{draft.id&&<button className="danger-outline-button" onClick={()=>setConfirm("cancel")}>일정 취소</button>}<button className="primary-button" onClick={beginSave}>저장 내용 확인</button></div></div>}</div></div>}
  </section>;
}
