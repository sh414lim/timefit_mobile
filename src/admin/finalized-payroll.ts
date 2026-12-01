export type FinalizedMobilePayroll = {
  runId: string; revision: number;
  employees: {staffId: string; name: string; wageType: "HOURLY" | "MONTHLY"; gross: number; deduction: number; net: number; actualPayDate: string | null}[];
};
type SessionReader = {
  auth: { getSession(): Promise<{data?: {session?: {access_token: string} | null}; error?: unknown}> }
};
export async function readFinalizedMobilePayroll(client: SessionReader, organizationId: string, month: string, request: typeof fetch = fetch) {
  const {data,error}=await client.auth.getSession();
  const token=data?.session?.access_token;
  if(error||!token) throw Error("PAYROLL_SESSION_REQUIRED");
  const q=new URLSearchParams({organizationId,month});
  const response=await request("/api/payroll/finalized?"+q,{headers:{Authorization:"Bearer "+token},cache:"no-store"});
  const body=await response.json().catch(()=>null);
  if(response.status===404&&["NOT_FOUND","DOCUMENT_SOURCE_NOT_FOUND"].includes(body?.error))return null;
  const r=body?.data;
  if(!response.ok||!body?.ok||r?.schemaVersion!==1||r.state!=="FINALIZED"||
    r.organizationId!==organizationId||r.periodStart!==month+"-01"||!Array.isArray(r.employees))throw Error("PAYROLL_READ_FAILED");
  return r as FinalizedMobilePayroll;
}
