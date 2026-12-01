import {afterEach, expect, it, vi} from "vitest";
import {GET} from "../app/api/payroll/finalized/route";
import {readFinalizedMobilePayroll} from "../src/admin/finalized-payroll";
const org="20000000-0000-0000-0000-000000000001";
const q=`organizationId=${org}&month=2026-11`;
const call=()=>GET(new Request(`https://pwa.example/api/payroll/finalized?${q}`,{headers:{authorization:"Bearer fixture"}}));
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it("PWA proxy is off by default, confines the bearer to the trusted web host, and disables redirect and cache",async()=>{
 expect((await call()).status).toBe(404);
 vi.stubEnv("NEXT_PUBLIC_TIMEFIT_PAYROLL_V1_READ_ENABLED","1");
 vi.stubEnv("TIMEFIT_PAYROLL_WEB_ORIGIN","https://not-timefit.example");
 const fetcher=vi.fn().mockResolvedValue(Response.json({ok:true,data:{}}));
 vi.stubGlobal("fetch",fetcher);
 expect((await call()).status).toBe(503);
 expect(fetcher).not.toHaveBeenCalled();
 vi.stubEnv("TIMEFIT_PAYROLL_WEB_ORIGIN","https://timefit-omega.vercel.app");
 const result=await call();
 expect(result.status).toBe(200);
 expect(result.headers.get("cache-control")).toBe("private, no-store");
 expect(fetcher.mock.calls[0][0].href).toBe(`https://timefit-omega.vercel.app/api/payroll/finalized?${q}`);
 expect(fetcher.mock.calls[0][1]).toMatchObject({redirect:"error",cache:"no-store",headers:{Authorization:"Bearer fixture"}});
});
it("PWA does not treat unauthorized or failed requests as an empty result",async()=>{
 const session={auth:{getSession:async()=>({data:{session:{access_token:"test"}}})}};
 await expect(readFinalizedMobilePayroll(session,org,"2026-11",async()=>Response.json({error:"NOT_FOUND"},{status:404}))).resolves.toBeNull();
 await expect(readFinalizedMobilePayroll(session,org,"2026-11",async()=>Response.json({error:"FORBIDDEN"},{status:403}))).rejects.toThrow("PAYROLL_READ_FAILED");
});
