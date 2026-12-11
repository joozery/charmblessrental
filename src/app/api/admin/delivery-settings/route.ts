import { revalidateTag } from "next/cache";
import { requireAdmin, sameOrigin } from "@/lib/admin-auth";
import { audit, diff } from "@/lib/audit";
import { messengerFee, parseLatLng, validLatLng, type MessengerDiscountTier, type MessengerSettings } from "@/lib/delivery";
import { mapsConfigured, quoteDelivery, resolvePin } from "@/lib/delivery-quote";
import { database } from "@/lib/mongodb";
import { getStoreSettings } from "@/lib/store-settings";
import { validCategoryShippingRules, validShipping, type CategoryShippingRule, type FreeShipping, type ShippingOption } from "@/lib/shipping";
import { validSchedule, type ScheduleSettings } from "@/lib/schedule";

const amount = (value: unknown, max: number) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
const validDiscountTiers = (value: unknown): value is MessengerDiscountTier[] => Array.isArray(value) && value.length >= 1 && value.length <= 20 && value.every(tier => tier && typeof tier === "object" && Number.isSafeInteger((tier as MessengerDiscountTier).minItems) && (tier as MessengerDiscountTier).minItems >= 1 && (tier as MessengerDiscountTier).minItems <= 1000 && amount((tier as MessengerDiscountTier).discount, 100000)) && new Set(value.map(tier => (tier as MessengerDiscountTier).minItems)).size === value.length && (value as MessengerDiscountTier[]).some(tier => tier.minItems === 1);
export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const auth = await requireAdmin("settings");
  if (auth.error) return auth.error;
  const body = await request.json().catch(() => null);
  const db = await database();
  // "test" prices a sample address with the saved settings, so the shop can check before customers see it.
  if (body?.action === "test") {
    if (typeof body.address !== "string" || !body.address.trim() || body.address.length > 1000) return Response.json({ error: "กรอกที่อยู่หรือลิงก์หมุดที่ต้องการทดสอบ" }, { status: 400 });
    const text = body.address.trim(), pin = /^https?:\/\//.test(text) || parseLatLng(text) ? text : "";
    const quote = await quoteDelivery(db, (await getStoreSettings()).messenger, pin ? { pin } : { address: text });
    return "error" in quote ? Response.json(quote, { status: 422 }) : Response.json(quote);
  }
  if (body?.action === "resolve") {
    if (typeof body.link !== "string" || body.link.length > 1000) return Response.json({ error: "ลิงก์ไม่ถูกต้อง" }, { status: 400 });
    const point = await resolvePin(body.link);
    return point ? Response.json({ point }) : Response.json({ error: "อ่านพิกัดจากลิงก์นี้ไม่ได้ ลองเปิดหมุดใน Google Maps แล้วคัดลอกลิงก์ใหม่ หรือพิมพ์พิกัด เช่น 13.7563, 100.5018" }, { status: 422 });
  }
  if (body?.action === "shipping") {
    if (!validShipping(body.options, body.free) || !validSchedule(body.schedule) || (body.categoryRules !== undefined && !validCategoryShippingRules(body.categoryRules))) return Response.json({ error: "ตรวจสอบชื่อขนส่ง ราคา และเงื่อนไขส่งฟรีอีกครั้ง" }, { status: 400 });
    const shippingOptions: ShippingOption[] = (body.options as ShippingOption[]).map(option => ({ id: option.id, label: option.label.trim(), fee: Math.round(option.fee), description: option.description.trim(), enabled: option.enabled, standard: option.standard, leadDays: option.leadDays }));
    const closedDates = [...new Set(body.schedule.closedDates as string[])].sort();
    const schedule: ScheduleSettings = { pickupLead: body.schedule.pickupLead, messengerLead: body.schedule.messengerLead, gap: { parcel: body.schedule.gap.parcel, messenger: body.schedule.gap.messenger, shop: body.schedule.gap.shop }, closedDates };
    const freeShipping: FreeShipping = { enabled: body.free.enabled, minItems: body.free.minItems, discountAmount: Math.round(body.free.discountAmount) };
    const before = await getStoreSettings();
    const categoryShippingRules: CategoryShippingRule[] = body.categoryRules === undefined ? before.categoryShippingRules : (body.categoryRules as CategoryShippingRule[]).map(rule => ({ category: rule.category.trim(), method: rule.method, fee: Math.round(rule.fee), enabled: rule.enabled }));
    // {{emsFee}} in the storefront shipping text keeps showing the EMS price set here.
    const ems = shippingOptions.find(option => option.id === "ems");
    await db.collection<{ _id: string }>("storeSettings").updateOne({ _id: "main" }, { $set: { shippingOptions, freeShipping, schedule, categoryShippingRules, ...(ems ? { emsFee: ems.fee } : {}) } }, { upsert: true });
    revalidateTag("catalog", { expire: 0 });
    const show = (options: ShippingOption[], free: FreeShipping, plan: ScheduleSettings) => `${options.filter(option => option.enabled).map(option => `${option.label} ${option.fee} (ส่งล่วงหน้า ${option.leadDays} วัน)`).join(" · ")}${free.enabled ? ` · เช่าครบ ${free.minItems} ตัวส่งฟรี` : ""} · Gap พัสดุ ${plan.gap.parcel} / แมส ${plan.gap.messenger} / ร้าน ${plan.gap.shop} วัน`;
    const rulesText = (rules: CategoryShippingRule[]) => rules.filter(rule => rule.enabled).map(rule => `${rule.category} ${rule.method} ${rule.fee}`).join(" · ") || "ไม่ได้ตั้ง";
    if (show(before.shippingOptions, before.freeShipping, before.schedule) !== show(shippingOptions, freeShipping, schedule) || rulesText(before.categoryShippingRules) !== rulesText(categoryShippingRules)) await audit(request, auth.admin, { action: "settings.delivery", targetType: "settings", targetId: "shipping", summary: `ตั้งค่าขนส่ง · ${show(shippingOptions, freeShipping, schedule)} · กฎหมวด ${rulesText(categoryShippingRules)}`, changes: [{ field: "shippingOptions", before: `${show(before.shippingOptions, before.freeShipping, before.schedule)} · กฎหมวด ${rulesText(before.categoryShippingRules)}`, after: `${show(shippingOptions, freeShipping, schedule)} · กฎหมวด ${rulesText(categoryShippingRules)}` }] });
    return Response.json({ ok: true, shippingOptions, freeShipping, categoryShippingRules });
  }
  const value = body?.settings as MessengerSettings | undefined;
  if (!value || typeof value.enabled !== "boolean" || typeof value.inBill !== "boolean" || typeof value.discountEnabled !== "boolean" || !validDiscountTiers(value.discountTiers) || !(value.origin === null || validLatLng(value.origin)) || typeof value.originLabel !== "string" || value.originLabel.length > 300 || !amount(value.baseFee, 100000) || !amount(value.includedKm, 500) || !amount(value.perKm, 10000) || !(value.maxKm === null || (amount(value.maxKm, 1000) && value.maxKm > 0)) || typeof value.description !== "string" || value.description.length > 500) return Response.json({ error: "ตรวจสอบตัวเลขและข้อความอีกครั้ง" }, { status: 400 });
  if (value.enabled && !value.origin) return Response.json({ error: "กรุณาระบุตำแหน่งร้านก่อนเปิดคำนวณค่าส่งอัตโนมัติ" }, { status: 400 });
  const messenger: MessengerSettings = { enabled: value.enabled, inBill: value.inBill, discountEnabled: value.discountEnabled, discountTiers: [...value.discountTiers].sort((a, b) => a.minItems - b.minItems).map(tier => ({ minItems: tier.minItems, discount: Math.round(tier.discount * 100) / 100 })), origin: value.origin && { lat: Number(value.origin.lat.toFixed(6)), lng: Number(value.origin.lng.toFixed(6)) }, originLabel: value.originLabel.trim(), baseFee: Math.round(value.baseFee), includedKm: value.includedKm, perKm: Math.round(value.perKm), maxKm: value.maxKm, description: value.description.trim() };
  const before = (await getStoreSettings()).messenger;
  await db.collection<{ _id: string; messenger: MessengerSettings }>("storeSettings").updateOne({ _id: "main" }, { $set: { messenger } }, { upsert: true });
  revalidateTag("catalog", { expire: 0 });
  const changes = diff(before, messenger);
  if (changes.length) await audit(request, auth.admin, { action: "settings.delivery", targetType: "settings", targetId: "delivery", summary: `ตั้งค่าส่งแมส · เริ่มต้น ${messenger.baseFee} บาท (${messenger.includedKm} กม.แรก) · กม.ละ ${messenger.perKm} บาท · ตัวอย่าง 10 กม. = ${messengerFee(messenger, 10)} บาท`, changes });
  return Response.json({ ok: true, messenger, mapsReady: mapsConfigured() });
}
