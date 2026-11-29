// Server-only: the Slip2Go secret key the shop sets in the admin. Kept in its own collection (never in
// storeSettings, which the storefront reads) and never sent back to the browser in full.
// The SLIP2GO_SECRET_KEY / SLIP2GO_API_URL environment variables still work as a fallback until a key is saved here.
import { database } from "@/lib/mongodb";

type Stored = { _id: string; secretKey?: string; apiUrl?: string; updatedAt?: Date };
const collection = async () => (await database()).collection<Stored>("integrationSettings");

export async function getSlip2goConfig(): Promise<{ key: string; url: string; source: "admin" | "env" | "none" }> {
  const stored = await (await collection()).findOne({ _id: "slip2go" });
  const key = stored?.secretKey?.trim() || "";
  const url = stored?.apiUrl?.trim() || process.env.SLIP2GO_API_URL || "https://connect.slip2go.com";
  if (key) return { key, url, source: "admin" };
  const envKey = process.env.SLIP2GO_SECRET_KEY?.trim() || "";
  return { key: envKey, url, source: envKey ? "env" : "none" };
}
export async function slip2goConfigured() { return !!(await getSlip2goConfig()).key; }

export const maskKey = (key: string) => key ? `${key.slice(0, 4)}${"•".repeat(8)}${key.slice(-4)}` : "";
// What the admin page may show: whether a key exists, where it comes from, and a masked preview.
export async function slip2goStatus() {
  const { key, url, source } = await getSlip2goConfig();
  return { configured: !!key, source, masked: key.length >= 12 ? maskKey(key) : key ? "••••••••" : "", apiUrl: url };
}
export async function saveSlip2goConfig(input: { secretKey?: string; apiUrl?: string; clear?: boolean }) {
  const set: Partial<Stored> = { updatedAt: new Date() }, unset: Record<string, ""> = {};
  if (input.clear) unset.secretKey = ""; else if (input.secretKey) set.secretKey = input.secretKey;
  if (input.apiUrl !== undefined) { if (input.apiUrl) set.apiUrl = input.apiUrl; else unset.apiUrl = ""; }
  await (await collection()).updateOne({ _id: "slip2go" }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { upsert: true });
}

export type Slip2goAccount = { shopName: string; package: string; expiresAt: string; tokenLimit: number; tokenRemaining: number; creditRemaining: number; tokenPerSlip: number; estimatedSlips: number; autoRenewal: boolean };
// GET /api/account/info: package, tokens left and expiry. Reading it does not spend a token.
export async function slip2goAccount(): Promise<{ ok: true; account: Slip2goAccount } | { ok: false; error: string }> {
  const { key, url } = await getSlip2goConfig();
  if (!key) return { ok: false, error: "ยังไม่ได้ตั้งค่า Secret key" };
  try {
    const response = await fetch(`${url.replace(/\/+$/, "")}/api/account/info`, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, signal: AbortSignal.timeout(10000), cache: "no-store" });
    const body = await response.json().catch(() => null) as { message?: unknown; data?: Record<string, unknown> } | null;
    if (response.status === 401 || response.status === 403) return { ok: false, error: "Secret key ไม่ถูกต้อง หรือ IP ของเซิร์ฟเวอร์ไม่อยู่ใน whitelist ของ Slip2Go" };
    const data = body?.data;
    if (!response.ok || !data) return { ok: false, error: `อ่านข้อมูลบัญชีไม่สำเร็จ${typeof body?.message === "string" ? `: ${body.message}` : ` (HTTP ${response.status})`}` };
    const num = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
    return { ok: true, account: { shopName: String(data.shopName ?? ""), package: String(data.package ?? ""), expiresAt: String(data.packageExpiredDate ?? ""), tokenLimit: num(data.tokenLimit), tokenRemaining: num(data.tokenRemaining), creditRemaining: num(data.creditRemaining), tokenPerSlip: num(data.tokenPerSlip), estimatedSlips: num(data.estimatedQuotaSlip), autoRenewal: data.autoRenewalPackage === true } };
  } catch { return { ok: false, error: "เชื่อมต่อ Slip2Go ไม่ได้ ลองใหม่อีกครั้ง" }; }
}
