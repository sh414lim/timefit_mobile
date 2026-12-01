const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: noStore });
const orgId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const monthKey = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;

export async function GET(request: Request) {
  const env = process.env.TIMEFIT_PAYROLL_WEB_ORIGIN;
  if (!env || process.env.NEXT_PUBLIC_TIMEFIT_PAYROLL_V1_READ_ENABLED !== "1") return fail(404, "NOT_FOUND");
  let upstream: URL;
  try { upstream = new URL(env); } catch { return fail(503, "NOT_CONFIGURED"); }
  const allowed = upstream.origin === "https://timefit-omega.vercel.app" ||
    (process.env.NODE_ENV !== "production" && upstream.protocol === "http:" && upstream.hostname === "127.0.0.1");
  if (!allowed || upstream.pathname !== "/" || upstream.search || upstream.hash || upstream.username || upstream.password) return fail(503, "NOT_CONFIGURED");
  const authorization = request.headers.get("authorization");
  if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) return fail(401, "UNAUTHENTICATED");
  const q = new URL(request.url).searchParams;
  const org = q.getAll("organizationId"), month = q.getAll("month");
  if (org.length !== 1 || month.length !== 1 || !orgId.test(org[0]) || !monthKey.test(month[0])) return fail(400, "INVALID_SCOPE");
  try {
    const url = new URL("/api/payroll/finalized", upstream);
    url.search = new URLSearchParams({ organizationId: org[0], month: month[0] }).toString();
    const response = await fetch(url, { headers: { Authorization: authorization }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!response.headers.get("content-type")?.includes("application/json")) return fail(502, "PAYROLL_READ_FAILED");
    const body = await response.json();
    if (response.ok && body.ok === true) return Response.json(body, { headers: noStore });
    if (response.status === 404 && ["NOT_FOUND", "DOCUMENT_SOURCE_NOT_FOUND"].includes(body.error)) return fail(404, body.error);
    if ([401,403].includes(response.status)) return fail(response.status, "PAYROLL_ACCESS_REQUIRED");
    return fail(502, "PAYROLL_READ_FAILED");
  } catch { return fail(502, "PAYROLL_READ_FAILED"); }
}
