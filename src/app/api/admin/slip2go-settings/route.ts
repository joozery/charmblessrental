import { requireAdmin, sameOrigin } from "@/lib/admin-auth";
import { audit } from "@/lib/audit";
import { saveSlip2goConfig, slip2goAccount, slip2goStatus } from "@/lib/slip2go-settings";

const validUrl = (value: string) => { try { return new URL(value).protocol === "https:"; } catch { return false; } };

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const auth = await requireAdmin("settings");
  if (auth.error) return auth.error;
  const body = await request.json().catch(() => null) as { secretKey?: unknown; apiUrl?: unknown; clear?: unknown; action?: unknown } | null;
  if (!body) return Response.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  if (body.action === "account") return Response.json({ usage: await slip2goAccount() });
  const secretKey = typeof body.secretKey === "string" ? body.secretKey.trim() : "";
  const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl.trim() : undefined;
  if (secretKey && (secretKey.length < 16 || secretKey.length > 500 || /\s/.test(secretKey))) return Response.json({ error: "Secret key ไม่ถูกต้อง (คัดลอกจาก Slip2Go → API Connect → Authentication)" }, { status: 400 });
  if (apiUrl && (apiUrl.length > 300 || !validUrl(apiUrl))) return Response.json({ error: "API URL ต้องขึ้นต้นด้วย https://" }, { status: 400 });
  if (!secretKey && body.clear !== true && apiUrl === undefined) return Response.json({ error: "ไม่มีข้อมูลให้บันทึก" }, { status: 400 });
  await saveSlip2goConfig({ secretKey, apiUrl, clear: body.clear === true });
  // The key itself is never written to the activity log.
  await audit(request, auth.admin, { action: "settings.slip2go", targetType: "settings", targetId: "slip2go", summary: body.clear === true ? "ลบ Secret key ของ Slip2Go" : secretKey ? "ตั้งค่า Secret key ของ Slip2Go" : "แก้ไข API URL ของ Slip2Go" });
  return Response.json({ status: await slip2goStatus(), usage: body.clear === true ? null : await slip2goAccount() });
}
