"use client";

import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import type {UserContext} from "@/auth/user-context";
import {getSupabaseBrowserClient} from "@/auth/supabase";
import type {MobileRoleContext} from "@/authorization/mobile-context";
import {isAuthorizationChangedError,requireFreshManagementAuthorization} from "@/authorization/action-guard";
import {useUpdateSafetyBlocker} from "@/pwa/update-safety";
import {
  correctStaffAttendance,
  groupStaffDirectory,
  loadStaffDetail,
  loadStaffDirectory,
  localClock,
  staffDetailCacheKey,
  staffDirectoryCacheKey,
  validateAttendanceCorrection,
  type AttendanceCorrectionDraft,
  type StaffDetail,
  type StaffDirectory,
} from "@/employees/manager-staff";
import {hasAnyManagementPermission} from "@/authorization/mobile-context";
import {StaffCreateSheet} from "@/components/staff-create-sheet";

const statusLabel={working:"근무 중",completed:"퇴근 완료",scheduled:"출근 예정",none:"오늘 일정 없음"} as const;
const money=(value:number|null|undefined)=>value==null?"—":`${new Intl.NumberFormat("ko-KR").format(value)}원`;
const shortDate=(value:string)=>value.slice(5).replace("-",".");
function correctionError(error:unknown){const message=String((error as {message?:string})?.message??error);if(message.includes("attendance_record_changed"))return "다른 기록이 먼저 반영됐어요. 최신 정보를 다시 불러왔습니다.";if(message.includes("attendance_correction_forbidden")||message.includes("authorization_changed"))return "근태 보정 권한이 변경되어 저장하지 않았어요.";if(message.includes("invalid_attendance_correction"))return "근무일, 출퇴근 시각과 정정 사유를 확인해 주세요.";return "근태 보정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.";}

export function ManagerEmployees({context,userContext,onAuthorizationChanged}:{context:MobileRoleContext;userContext:UserContext;onAuthorizationChanged:()=>Promise<UserContext|null>}){
  const userId=userContext.profile?.id??"manager",directoryKey=staffDirectoryCacheKey(userId,context.organizationId);
  const [directory,setDirectory]=useState<StaffDirectory|null>(null);const directoryRef=useRef<StaffDirectory|null>(null);
  const [loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [selectedId,setSelectedId]=useState<string|null>(null),[detailDate,setDetailDate]=useState("");
  const [detail,setDetail]=useState<StaffDetail|null>(null),[detailLoading,setDetailLoading]=useState(false);
  const [correction,setCorrection]=useState<AttendanceCorrectionDraft|null>(null),[confirming,setConfirming]=useState(false),[saving,setSaving]=useState(false),[requestKey,setRequestKey]=useState(()=>crypto.randomUUID());
  const [creating,setCreating]=useState(false);const canCreate=hasAnyManagementPermission(context,["employee.manage"]);
  useUpdateSafetyBlocker("manager-attendance-correction","근태 보정을 저장 중이에요",saving);

  const refreshDirectory=useCallback(async(background=false)=>{if(background)setRefreshing(true);else setLoading(true);setError("");try{const next=await loadStaffDirectory(getSupabaseBrowserClient(),context.organizationId);directoryRef.current=next;setDirectory(next);window.sessionStorage.setItem(directoryKey,JSON.stringify(next));setDetailDate(current=>current||next.referenceDate);}catch{setError(directoryRef.current?"최신 직원 목록을 확인하지 못했어요.":"직원 목록을 불러오지 못했어요.");}finally{setLoading(false);setRefreshing(false);}},[context.organizationId,directoryKey]);
  useEffect(()=>{const timer=window.setTimeout(()=>{const cached=window.sessionStorage.getItem(directoryKey);if(cached)try{const restored=JSON.parse(cached) as StaffDirectory;directoryRef.current=restored;setDirectory(restored);setDetailDate(current=>current||restored.referenceDate);setLoading(false);}catch{window.sessionStorage.removeItem(directoryKey);}const params=new URLSearchParams(window.location.hash.split("?")[1]??"");const target=params.get("staff");const date=params.get("date");if(target)setSelectedId(target);if(date&&/^\d{4}-\d{2}-\d{2}$/.test(date))setDetailDate(date);void refreshDirectory(Boolean(cached));},0);return()=>window.clearTimeout(timer);},[directoryKey,refreshDirectory]);

  const loadDetail=useCallback(async(staffId:string,date:string,background=false)=>{if(!background)setDetailLoading(true);setError("");const cacheKey=staffDetailCacheKey(userId,context.organizationId,staffId,date);try{const next=await loadStaffDetail(getSupabaseBrowserClient(),context.organizationId,staffId,date);setDetail(next);window.sessionStorage.setItem(cacheKey,JSON.stringify(next));}catch{setError("직원 상세 정보를 불러오지 못했어요.");}finally{setDetailLoading(false);}},[context.organizationId,userId]);
  useEffect(()=>{if(!selectedId||!detailDate)return;const cacheKey=staffDetailCacheKey(userId,context.organizationId,selectedId,detailDate);const timer=window.setTimeout(()=>{setDetail(null);const cached=window.sessionStorage.getItem(cacheKey);if(cached)try{setDetail(JSON.parse(cached) as StaffDetail);setDetailLoading(false);}catch{window.sessionStorage.removeItem(cacheKey);}void loadDetail(selectedId,detailDate,Boolean(cached));},0);return()=>window.clearTimeout(timer);},[context.organizationId,detailDate,loadDetail,selectedId,userId]);

  const departments = useMemo(
    () => groupStaffDirectory(directory?.staff ?? [], directory?.categories ?? []),
    [directory],
  );
  const selectedDepartment = departments.some(({ name }) => name === department)
    ? department
    : "";
  const keyword = search.trim().toLocaleLowerCase("ko");
  const visibleDepartments = departments
    .filter(({ name }) => !selectedDepartment || name === selectedDepartment)
    .map((group) => ({
      ...group,
      staff: group.staff.filter((staff) =>
        [staff.name, group.name, staff.job_title].join(" ").toLocaleLowerCase("ko").includes(keyword),
      ),
    }))
    .filter(({ staff }) => staff.length > 0);
  const visibleCount = visibleDepartments.reduce((total, { staff }) => total + staff.length, 0);
  const filtered = Boolean(keyword || selectedDepartment);
  const totalStaff = directory?.staff.length ?? 0;

  function openStaff(staffId: string) {
    setSelectedId(staffId);
    setDetailDate(directory?.referenceDate ?? "");
    window.history.replaceState(null, "", `#employees?staff=${encodeURIComponent(staffId)}`);
  }

  function openCorrection(){if(!detail?.attendance)return;setError("");setConfirming(false);setRequestKey(crypto.randomUUID());setCorrection({staffId:detail.basic.id,workDate:detail.reference_date,checkedIn:localClock(detail.attendance.checked_in_at,detail.timezone)||detail.attendance.scheduled_start?.slice(0,5)||"09:00",checkedOut:localClock(detail.attendance.checked_out_at,detail.timezone),reason:"",expectedUpdatedAt:detail.attendance.updated_at});}
  function beginCorrection(){if(!correction)return;const validation=validateAttendanceCorrection(correction);if(validation){setError(validation);return;}setError("");setConfirming(true);}
  async function submitCorrection(){if(!correction||!detail)return;setSaving(true);setError("");try{const client=getSupabaseBrowserClient();await requireFreshManagementAuthorization(client,context.organizationId,["attendance.manage"]);await correctStaffAttendance(client,context.organizationId,detail.timezone,correction,requestKey);setNotice("근태 보정을 저장하고 변경 전후 기록을 남겼어요.");setCorrection(null);setConfirming(false);setRequestKey(crypto.randomUUID());await loadDetail(detail.basic.id,detail.reference_date,true);}catch(nextError){setError(correctionError(nextError));setConfirming(false);if(isAuthorizationChangedError(nextError))await onAuthorizationChanged();if(String((nextError as {message?:string})?.message??"").includes("attendance_record_changed"))await loadDetail(detail.basic.id,detail.reference_date,true);}finally{setSaving(false);}}
  function closeDetail(){setSelectedId(null);setDetail(null);setCorrection(null);setConfirming(false);window.history.replaceState(null,"","#employees");}

  if(loading&&!directory)return <section className="staff-state" aria-busy="true"><div className="spinner"/><h2>직원 목록을 불러오고 있어요</h2></section>;
  if(error&&!directory)return <section className="staff-state error"><span>연결 오류</span><h2>{error}</h2><button className="primary-button" onClick={()=>void refreshDirectory()}>다시 시도</button></section>;
  return <section className="manager-staff">
    {notice&&<div className="staff-notice" role="status">{notice}<button onClick={()=>setNotice("")}>닫기</button></div>}{error&&<div className="staff-error" role="alert">{error}<button onClick={()=>setError("")}>닫기</button></div>}
    <div className="staff-list-heading">
      <div>
        <h2>직원 목록</h2>
        <p className="staff-list-count" role="status">
          {filtered ? `검색 결과 ${visibleCount}명 / 전체 ${totalStaff}명` : `전체 ${totalStaff}명`}
        </p>
      </div>
      <div className="staff-list-actions">
        <button type="button" onClick={() => void refreshDirectory(true)} disabled={refreshing}>
          {refreshing ? "동기화 중…" : "새로고침"}
        </button>
        {canCreate && <button type="button" className="staff-create-button" onClick={() => setCreating(true)}>직원 추가</button>}
      </div>
    </div>
    <div className="staff-tools">
      <label>
        직원 검색
        <input type="search" placeholder="이름, 부서, 직책" value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      <label>
        부서
        <select value={selectedDepartment} onChange={(event) => setDepartment(event.target.value)}>
          <option value="">전체 부서</option>
          {departments.map(({ name }) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
    </div>
    <div className="staff-departments">
      {visibleCount > 0 ? visibleDepartments.map(({ name, color, staff }) => {
        const accent = color && /^#[0-9a-f]{6}$/i.test(color) ? color : null;
        return (
          <section className="staff-department" key={name}>
            <div className="staff-department-heading">
              <h3>{accent && <span style={{ backgroundColor: accent }} aria-hidden="true" />}{name}</h3>
              <span>{staff.length}명</span>
            </div>
            <div className="staff-list">
              {staff.map((person) => (
                <button type="button" key={person.id} onClick={() => openStaff(person.id)}>
                  <span className="staff-avatar" aria-hidden="true" style={accent ? { backgroundColor: `${accent}18` } : undefined}>
                    {person.name.slice(0, 1)}
                  </span>
                  <span><strong>{person.name}</strong><small>{person.job_title ?? "직원"}</small></span>
                  <em className={person.today_status}>{statusLabel[person.today_status]}</em>
                  <i aria-hidden="true">›</i>
                </button>
              ))}
            </div>
          </section>
        );
      }) : (
        <div className="staff-empty">
          <strong>{filtered ? "조건에 맞는 직원이 없어요." : "조회할 수 있는 직원이 없어요."}</strong>
          {filtered && <p>검색어나 선택한 부서를 바꿔 주세요.</p>}
        </div>
      )}
    </div>
    {directory&&<p className="staff-sync">사업장 시간대 {directory.timezone} · 마지막 동기화 {new Intl.DateTimeFormat("ko-KR",{hour:"2-digit",minute:"2-digit",timeZone:directory.timezone}).format(new Date(directory.serverTime))}</p>}
    {selectedId&&<div className="staff-detail-modal" role="dialog" aria-modal="true" aria-label="직원 통합 상세"><div className="staff-detail-sheet"><header><div><span>직원 통합 상세</span><h2>{detail?.basic.name??"직원 정보"}</h2></div><button aria-label="닫기" onClick={closeDetail}>×</button></header>{detailLoading&&!detail?<div className="staff-detail-loading"><div className="spinner"/>상세 정보를 불러오고 있어요</div>:detail&&<div className="staff-detail-content">
      <section className="staff-profile-card"><span className="staff-avatar large">{detail.basic.name.slice(0,1)}</span><div><strong>{detail.basic.name}</strong><p>{detail.basic.category_name??"소속 미지정"} · {detail.basic.job_title??"직원"}</p><small>{detail.basic.has_app_account?"앱 계정 연결됨":"앱 계정 미연결"} · 입사 {detail.basic.joined_on}</small></div><label>기준일<input type="date" value={detailDate} onChange={event=>setDetailDate(event.target.value)}/></label></section>
      {detail.attendance&&<section className="staff-detail-card"><div className="staff-detail-card-heading"><div><span>근태</span><h3>{detail.reference_date} 기록</h3></div>{detail.capabilities.attendance_manage&&<button onClick={openCorrection}>근태 보정</button>}</div><div className="staff-attendance-grid"><span>예정<strong>{detail.attendance.scheduled_start?.slice(0,5)??"—"} ~ {detail.attendance.scheduled_end?.slice(0,5)??"—"}</strong></span><span>출근<strong>{localClock(detail.attendance.checked_in_at,detail.timezone)||"—"}</strong></span><span>퇴근<strong>{localClock(detail.attendance.checked_out_at,detail.timezone)||"—"}</strong></span></div>{detail.attendance.needs_review&&<p className="staff-detail-warning">확인이 필요한 QR 출퇴근 기록이에요.</p>}</section>}
      {detail.schedule&&<section className="staff-detail-card"><div className="staff-detail-card-heading"><div><span>스케줄</span><h3>{shortDate(detail.week_from)} ~ {shortDate(detail.week_to)}</h3></div></div><div className="staff-week-schedule">{detail.schedule.length?detail.schedule.map(item=><div key={item.id}><time>{shortDate(item.work_date)}</time><strong>{item.is_day_off?"휴무":`${item.starts_at?.slice(0,5)} ~ ${item.ends_at?.slice(0,5)}`}</strong><small>{item.shift_name??"일반 근무"}</small></div>):<p>이번 주 등록된 일정이 없어요.</p>}</div></section>}
      {detail.leave&&<section className="staff-detail-card"><div className="staff-detail-card-heading"><div><span>휴가</span><h3>잔여와 최근 요청</h3></div></div><div className="staff-leave-summary"><span>잔여<strong>{Math.max(0,detail.leave.granted-detail.leave.used)}일</strong></span><span>사용<strong>{detail.leave.used}일</strong></span><span>대기<strong>{detail.leave.pending}일</strong></span></div><div className="staff-recent-leave">{detail.leave.recent.length?detail.leave.recent.map(item=><div key={item.id}><span>{item.leave_type}</span><strong>{item.starts_on===item.ends_on?item.starts_on:`${item.starts_on} ~ ${item.ends_on}`}</strong><small>{item.status}</small></div>):<p>최근 휴가 요청이 없어요.</p>}</div></section>}
      {detail.compensation&&<section className="staff-detail-card compensation"><div className="staff-detail-card-heading"><div><span>보상정보</span><h3>권한이 있는 관리자에게만 표시</h3></div></div><dl><div><dt>급여 형태</dt><dd>{detail.compensation.pay_type}</dd></div><div><dt>적용 금액</dt><dd>{money(detail.compensation.hourly_wage??detail.compensation.daily_wage??detail.compensation.monthly_salary??detail.compensation.annual_salary)}</dd></div></dl></section>}
      {detail.history&&<section className="staff-detail-card"><div className="staff-detail-card-heading"><div><span>변경 이력</span><h3>최근 보정·스케줄 변경</h3></div></div><div className="staff-history">{detail.history.length?detail.history.map((item,index)=><div key={`${item.kind}:${item.changed_at}:${index}`}><span>{item.kind==="attendance"?"근태 보정":"스케줄 변경"}</span><strong>{item.work_date} · {item.reason}</strong><small>{new Intl.DateTimeFormat("ko-KR",{dateStyle:"medium",timeStyle:"short",timeZone:detail.timezone}).format(new Date(item.changed_at))}</small></div>):<p>최근 변경 이력이 없어요.</p>}</div></section>}
    </div>}</div></div>}
    {correction&&detail&&<div className="correction-modal" role="dialog" aria-modal="true" aria-label="근태 보정"><div className="correction-sheet"><header><div><span>감사 기록이 남는 작업</span><h2>{confirming?"최종 확인":"근태 보정"}</h2></div><button aria-label="닫기" onClick={()=>{if(!saving){setCorrection(null);setConfirming(false);}}}>×</button></header>{confirming?<div className="correction-confirm"><strong>이 출퇴근 시각으로 보정할까요?</strong><p>{detail.basic.name} · {correction.workDate}<br/>{correction.checkedIn} ~ {correction.checkedOut||"퇴근 미기록"}</p><small>변경 전후 값과 사유가 감사 이력에 저장됩니다.</small><div><button className="secondary-button" onClick={()=>setConfirming(false)}>돌아가기</button><button className="primary-button" disabled={saving} onClick={()=>void submitCorrection()}>{saving?"저장 중…":"보정 확정"}</button></div></div>:<div className="correction-form"><label>근무일<input type="date" value={correction.workDate} onChange={event=>setCorrection({...correction,workDate:event.target.value})}/></label><div><label>출근<input type="time" value={correction.checkedIn} onChange={event=>setCorrection({...correction,checkedIn:event.target.value})}/></label><label>퇴근 <small>미퇴근이면 비워두기</small><input type="time" value={correction.checkedOut} onChange={event=>setCorrection({...correction,checkedOut:event.target.value})}/></label></div><label>정정 사유 <small>{correction.reason.length}/500</small><textarea maxLength={500} value={correction.reason} onChange={event=>setCorrection({...correction,reason:event.target.value})} placeholder="예: QR 퇴근 누락 확인"/></label><button className="primary-button" onClick={beginCorrection}>보정 내용 확인</button></div>}</div></div>}
    {creating&&directory&&<StaffCreateSheet context={context} userContext={userContext} categories={directory.categories} onClose={()=>setCreating(false)} onCreated={()=>refreshDirectory(true)} onAuthorizationChanged={onAuthorizationChanged}/>}
  </section>;
}
