import type {SupabaseClient} from "@supabase/supabase-js";

export type StaffDirectoryItem={id:string;name:string;category_id:string|null;category_name:string|null;category_color:string|null;job_title:string|null;joined_on:string;employment_status:string;has_app_account:boolean;today_status:"working"|"completed"|"scheduled"|"none"};
export type StaffDirectory={timezone:string;referenceDate:string;staff:StaffDirectoryItem[];categories:{id:string;name:string;color:string}[];serverTime:string};
type StaffDepartment = { name: string; color: string | null; staff: StaffDirectoryItem[] };

export function groupStaffDirectory(
  staff: StaffDirectoryItem[],
  categories: StaffDirectory["categories"],
): StaffDepartment[] {
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const departments = new Map<string, StaffDepartment>();

  for (const person of staff) {
    const category = person.category_id ? categoryById.get(person.category_id) : undefined;
    const name = category?.name.trim() || person.category_name?.trim() || "미분류";
    const color = category?.color || person.category_color;
    const department = departments.get(name);
    if (department) {
      department.staff.push(person);
      department.color ||= color;
    } else {
      departments.set(name, { name, color, staff: [person] });
    }
  }

  return [...departments.values()].sort((a, b) =>
    Number(a.name === "미분류") - Number(b.name === "미분류")
    || a.name.localeCompare(b.name, "ko"),
  );
}

export type StaffAttendance={work_date:string;record_id:string|null;checked_in_at:string|null;checked_out_at:string|null;source:string|null;status:string|null;needs_review:boolean|null;updated_at:string|null;scheduled_start:string|null;scheduled_end:string|null;shift_name:string|null};
export type StaffScheduleItem={id:string;work_date:string;starts_at:string|null;ends_at:string|null;break_minutes:number;shift_name:string|null;is_day_off:boolean;approval_status:string};
export type StaffLeave={granted:number;used:number;pending:number;recent:{id:string;starts_on:string;ends_on:string;leave_type:string;day_part:string;amount:number;status:string;created_at:string}[]};
export type StaffHistory={kind:"attendance"|"schedule";changed_at:string;work_date:string;reason:string;before:Record<string,unknown>|null;after:Record<string,unknown>};
export type StaffDetail={timezone:string;reference_date:string;week_from:string;week_to:string;basic:StaffDirectoryItem;capabilities:{attendance:boolean;attendance_manage:boolean;schedule:boolean;leave:boolean;compensation:boolean};attendance?:StaffAttendance;schedule?:StaffScheduleItem[];leave?:StaffLeave;history?:StaffHistory[];compensation?:{pay_type:string;hourly_wage:number|null;daily_wage:number|null;monthly_salary:number|null;annual_salary:number|null};serverTime:string};
export type AttendanceCorrectionDraft={staffId:string;workDate:string;checkedIn:string;checkedOut:string;reason:string;expectedUpdatedAt:string|null};

type Envelope<T>={data?:T;meta?:{server_time?:string}};
export async function loadStaffDirectory(client:SupabaseClient,organizationId:string):Promise<StaffDirectory>{const {data,error}=await client.rpc("timefit_user_mobile_manager_staff_directory",{p_organization_id:organizationId,p_search:null,p_category_id:null});if(error)throw error;const envelope=(data??{}) as Envelope<{timezone?:string;reference_date?:string;staff?:StaffDirectoryItem[];categories?:StaffDirectory["categories"]}>;if(!envelope.data)throw new Error("INVALID_STAFF_DIRECTORY_RESPONSE");return {timezone:envelope.data.timezone??"Asia/Seoul",referenceDate:envelope.data.reference_date??"",staff:envelope.data.staff??[],categories:envelope.data.categories??[],serverTime:envelope.meta?.server_time??new Date().toISOString()};}
export async function loadStaffDetail(client:SupabaseClient,organizationId:string,staffId:string,referenceDate:string):Promise<StaffDetail>{const {data,error}=await client.rpc("timefit_user_mobile_manager_staff_detail",{p_organization_id:organizationId,p_staff_id:staffId,p_reference_date:referenceDate});if(error)throw error;const envelope=(data??{}) as Envelope<Omit<StaffDetail,"serverTime">>;if(!envelope.data)throw new Error("INVALID_STAFF_DETAIL_RESPONSE");return {...envelope.data,serverTime:envelope.meta?.server_time??new Date().toISOString()};}

export function zonedDateTimeToIso(date:string,time:string,timeZone:string):string{const desired=Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7))-1,Number(date.slice(8,10)),Number(time.slice(0,2)),Number(time.slice(3,5)));let guess=desired;for(let index=0;index<2;index+=1){const parts=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(guess));const value=(type:Intl.DateTimeFormatPartTypes)=>Number(parts.find(part=>part.type===type)?.value??0);const represented=Date.UTC(value("year"),value("month")-1,value("day"),value("hour"),value("minute"));guess-=represented-desired;}return new Date(guess).toISOString();}
export function localClock(iso:string|null,timeZone:string):string{if(!iso)return "";return new Intl.DateTimeFormat("en-GB",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(iso));}
export function validateAttendanceCorrection(draft:AttendanceCorrectionDraft):string|null{if(!draft.staffId||!/^\d{4}-\d{2}-\d{2}$/.test(draft.workDate))return "직원과 근무일을 확인해 주세요.";if(!/^\d{2}:\d{2}$/.test(draft.checkedIn))return "출근 시각을 입력해 주세요.";if(draft.checkedOut&&!/^\d{2}:\d{2}$/.test(draft.checkedOut))return "퇴근 시각을 확인해 주세요.";if(draft.reason.trim().length<2||draft.reason.length>500)return "정정 사유를 2자 이상 입력해 주세요.";return null;}
export async function correctStaffAttendance(client:SupabaseClient,organizationId:string,timeZone:string,draft:AttendanceCorrectionDraft,requestKey:string){let checkoutDate=draft.workDate;if(draft.checkedOut&&draft.checkedOut<=draft.checkedIn){const next=new Date(`${draft.workDate}T12:00:00Z`);next.setUTCDate(next.getUTCDate()+1);checkoutDate=next.toISOString().slice(0,10);}const {data,error}=await client.rpc("timefit_user_mobile_manager_correct_attendance",{p_organization_id:organizationId,p_staff_id:draft.staffId,p_work_date:draft.workDate,p_checked_in_at:zonedDateTimeToIso(draft.workDate,draft.checkedIn,timeZone),p_checked_out_at:draft.checkedOut?zonedDateTimeToIso(checkoutDate,draft.checkedOut,timeZone):null,p_reason:draft.reason.trim(),p_expected_updated_at:draft.expectedUpdatedAt,p_request_key:requestKey});if(error)throw error;return data as {record:StaffAttendance;duplicate:boolean};}
export function staffDirectoryCacheKey(userId:string,organizationId:string){return `timefit:staff-directory:v1:${userId}:${organizationId}`;}
export function staffDetailCacheKey(userId:string,organizationId:string,staffId:string,date:string){return `timefit:staff-detail:v1:${userId}:${organizationId}:${staffId}:${date}`;}
