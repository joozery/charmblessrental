import { requireAdmin, sameOrigin } from "@/lib/admin-auth";
import { randomBytes } from "node:crypto";
import { database } from "@/lib/mongodb";
import { lineConfigured, pushLine } from "@/lib/line";
import { getQueue } from "@/lib/availability-store";
import { addDays, blockRange, returnDay, type ScheduleRecord } from "@/lib/schedule";
import type { BookingVerification } from "@/lib/identity";
import { audit, diff } from "@/lib/audit";
import { deposits, recordBookingPayment, thaiDay, validDay, voidBookingPayment } from "@/lib/finance";
import type { Permission } from "@/lib/permissions";
import { setUnitStatuses } from "@/lib/product-store";
import { type UnitStatus } from "@/lib/products";
import { assignUnits, unitAssignmentConflicts, validUnitPicks } from "@/lib/rental-units";
import { cleanCode, couponDiscountAmount, couponType, customerDiscount, discountCoupons, validCoupon } from "@/lib/discounts";
import { claimBill } from "@/lib/bill-owner";
import { requestOrigin } from "@/lib/request-origin";
import { legacyRentalCount } from "@/lib/legacy-rentals";
import { normalizePhone } from "@/lib/identity";
import type { Extension } from "@/lib/extension";
import { messengerCharge } from "@/lib/delivery";
import { getStoreSettings } from "@/lib/store-settings";
const statuses = ["new", "contacted", "confirmed", "cancelled"];
const conditions = ["good", "damaged", "missing"];
type Shipment = { carrier: string; trackingNumber: string; shippedAt: Date; by: string; byName: string };
type ReturnedItem = { unitSku: string; condition: string; note: string };
type Returned = { at: Date; condition: string; note: string; items?: ReturnedItem[]; by: string; byName: string };
type CustomerReturn = { carrier: string; trackingNumber: string; at: Date };
type BookingDoc = { _id: string; status: string; phone?: string; method?: string; billToken?: string; payment?: "unpaid" | "paid"; waitlist?: { since?: Date }; lineUserId?: string; lineOa?: string; lineName?: string; lineChatUrl?: string; lineSentAt?: Date; discountCode?: string; delivery?: { fullFee?: number; fee?: number; discount?: number; itemCount?: number; inBill?: boolean }; quote?: Record<string, unknown>; name?: string; paidAt?: Date | null; updatedAt?: Date; updatedBy?: string; start: string; end: string; days: number; items: { id: number; variantId?: string; name?: string; unitSku?: string; dailyRate?: number | null; rentalPrice?: number | null; quantity?: number }[]; extensions?: Extension[]; shipment?: Shipment; returned?: Returned; customerReturn?: CustomerReturn; schedule?: ScheduleRecord; verification?: BookingVerification };
// A normal returned piece is ready for the next rental; damaged and missing pieces still need follow-up.
const afterReturn: Record<string, UnitStatus> = { good: "available", damaged: "repair", missing: "unavailable" };
const withUnit = <T extends { unitSku?: string }>(item: T, sku: string) => { const rest = { ...item }; delete rest.unitSku; return sku ? { ...rest, unitSku: sku } : rest; };
const dayLabel = (value: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
type QuoteInput = { rental: number; deposit: number; shipping: number; bank: string; accountName: string; accountNumber: string; qrImage: string; returnAddress: string; returnPhone: string; returnMethod: string; rentalBeforeDiscount?: number; discountAmount?: number; discountPercent?: number; discountLabel?: string; discountCode?: string };
const validQuote = (quote: unknown): quote is QuoteInput => { if (!quote || typeof quote !== "object") return false; const value = quote as Record<string, unknown>; return ["rental", "deposit", "shipping"].every(key => typeof value[key] === "number" && Number.isFinite(value[key]) && (value[key] as number) >= 0) && ["bank", "accountName", "accountNumber", "returnAddress", "returnPhone", "returnMethod"].every(key => typeof value[key] === "string" && (value[key] as string).length <= 500) && typeof value.qrImage === "string" && value.qrImage.length <= 2000; };
const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length <= max;
const validHttpUrl = (value: string) => { try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:"; } catch { return false; } };
const validReturnItems = (value: unknown) => Array.isArray(value) && value.every((item: unknown) => !!item && typeof item === "object" && typeof (item as { unitSku?: unknown }).unitSku === "string" && conditions.includes((item as { condition?: string }).condition || "") && text((item as { note?: unknown }).note, 500));
const validReceive = (body: Record<string, unknown>) => body.itemConditions !== undefined ? validReturnItems(body.itemConditions) : conditions.includes(body.condition as string) && text(body.note, 500);
const actions: Record<string, Permission> = { saveQuote: "pricing", billLink: "bookings", sendLine: "bookings", saveLineChatUrl: "bookings", setPayment: "payments", assignUnits: "shipping", ship: "shipping", receiveReturn: "shipping", ackCondition: "shipping", setCondition: "shipping", delete: "bookings" };
const quoteFields = ["rental", "deposit", "shipping", "bank", "accountName", "accountNumber", "qrImage", "returnAddress", "returnPhone", "returnMethod", "rentalBeforeDiscount", "discountAmount", "discountPercent", "discountLabel", "discountCode"];
export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const body = await request.json().catch(() => null);
  // @ts-expect-error Request JSON arrays are narrowed by the validation condition below.
  if (!body || typeof body.id !== "string" || body.id.length > 100 || (!statuses.includes(body.status) && !Object.hasOwn(actions, body.action)) || (body.action === "saveQuote" && !validQuote(body.quote)) || (body.action === "saveLineChatUrl" && (typeof body.lineChatUrl !== "string" || (body.lineChatUrl !== "" && (!validHttpUrl(body.lineChatUrl) || !body.lineChatUrl.startsWith("https://chat.line.biz/"))))) || (body.action === "setPayment" && (typeof body.paid !== "boolean" || (body.paidOn !== undefined && !validDay(body.paidOn)))) || (body.action === "assignUnits" && (!Array.isArray(body.units) || body.units.some(unit => typeof unit !== "string" || unit.length > 100))) || (body.action === "ship" && (!text(body.carrier, 60) || !text(body.trackingNumber, 2000))) || (body.action === "receiveReturn" && !validReceive(body))) return Response.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const auth = await requireAdmin(body.action ? actions[body.action] : "bookings");
  if (auth.error) return auth.error;
  const admin = auth.admin, by = admin.email || admin.username;
  const db = await database();
  const bookings = db.collection<BookingDoc>("bookingRequests");
  const booking = await bookings.findOne({ _id: body.id });
  if (!booking) return Response.json({ error: "ไม่พบคำขอจองนี้" }, { status: 404 });
  const log = (action: string, summary: string, changes = [] as ReturnType<typeof diff>) => audit(request, admin, { action, targetType: "booking", targetId: booking._id, summary, changes });
  if (body.action === "delete") {
    if (booking.status !== "cancelled") return Response.json({ error: "ลบได้เฉพาะคำขอที่ยกเลิกแล้วเท่านั้น" }, { status: 409 });
    const deleted = await bookings.deleteOne({ _id: booking._id, status: "cancelled" });
    if (!deleted.deletedCount) return Response.json({ error: "รายการนี้ถูกลบไปแล้ว กรุณาโหลดหน้าใหม่" }, { status: 409 });
    await log("booking.deleted", "ลบคำขอที่ยกเลิกแล้วออกจากระบบ");
    return Response.json({ ok: true, id: booking._id });
  }
  if (body.action === "billLink") {
    if (booking.waitlist) return Response.json({ error: "คำขอนี้ยังอยู่ในคิวสำรอง ยังไม่มีลิงก์บิลจนกว่าจะถึงคิว" }, { status: 409 });
    const billToken = booking.billToken || randomBytes(18).toString("base64url");
    if (!booking.billToken) await bookings.updateOne({ _id: body.id }, { $set: { billToken, payment: booking.payment || "unpaid" } });
    return Response.json({ ok: true, billToken });
  }
  if (body.action === "sendLine") {
    if (!lineConfigured(booking.lineOa)) return Response.json({ error: "ยังไม่ได้ตั้งค่า LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN" }, { status: 503 });
    if (!booking.lineUserId) return Response.json({ error: "ลูกค้ายังไม่ได้ส่งเลขที่คำขอหรือเบอร์โทรใน LINE" }, { status: 409 });
    if (booking.waitlist) {
      const message = { type: "text" as const, text: `⏳ คำขอ ${booking._id} ของคุณอยู่ในคิวสำรองค่ะ\nขณะนี้มีลูกค้าก่อนหน้าใช้ชุดในช่วงเวลานี้อยู่ กรุณารอสักครู่ ระบบจะแจ้งเตือนอีกครั้งเมื่อคิวว่างค่ะ\nยังไม่ต้องชำระเงิน จนกว่าจะได้รับบิลยืนยันจากร้านนะคะ` };
      try { await pushLine(booking.lineUserId, [message], booking.lineOa); } catch (error) { console.error("LINE waitlist notice failed:", error); return Response.json({ error: "ส่งข้อความไม่สำเร็จ ลูกค้าอาจบล็อกบัญชีร้านหรือ token ไม่ถูกต้อง" }, { status: 502 }); }
      await bookings.updateOne({ _id: body.id }, { $set: { lineSentAt: new Date() } });
      await log("booking.bill_sent", "แจ้งสถานะคิวสำรองทาง LINE");
      return Response.json({ ok: true, waitlist: true });
    }
    if (!booking.quote) return Response.json({ error: "กรุณากดบันทึกราคาในใบสรุปก่อนส่งบิล" }, { status: 409 });
    const billToken = booking.billToken || randomBytes(18).toString("base64url");
    if (!booking.billToken) await bookings.updateOne({ _id: body.id }, { $set: { billToken, payment: booking.payment || "unpaid" } });
    const origin = requestOrigin(request), billUrl = `${origin}/bill/${billToken}`;
    const imageUrl = `${billUrl}/image?v=${Date.now()}`;
    const message = { type: "text" as const, text: `ใบรายละเอียดการเช่า (${booking._id}) ของคุณ${booking.name ? " " + booking.name : ""} พร้อมแล้วค่ะ\nดูบิลและบันทึกไฟล์: ${billUrl}\n\nกรุณาตรวจสอบยอด โอนเงินตามยอดสุทธิ และส่งสลิปในแชทนี้นะคะ 🙏${booking.verification?.mode === "identity" && booking.verification.status !== "approved" ? `\n\nคำขอนี้ไม่วางเงินมัดจำ รบกวนยืนยันตัวตน (บัตรประชาชน + แคปหน้า Instagram เต็มหน้าจอ + ที่อยู่) ได้ที่ลิงก์เดียวกันนี้ก่อนวันจัดส่งค่ะ` : ""}` };
    try { await pushLine(booking.lineUserId, origin.startsWith("https://") ? [{ type: "image", originalContentUrl: imageUrl, previewImageUrl: imageUrl }, message] : [message], booking.lineOa); } catch (error) { console.error("LINE push failed:", error); return Response.json({ error: "ส่งข้อความไม่สำเร็จ ลูกค้าอาจบล็อกบัญชีร้านหรือ token ไม่ถูกต้อง" }, { status: 502 }); }
    await bookings.updateOne({ _id: body.id }, { $set: { lineSentAt: new Date() } });
    await log("booking.bill_sent", "ส่งบิลทาง LINE");
    return Response.json({ ok: true, billToken });
  }
  if (body.action === "saveLineChatUrl") {
    const lineChatUrl = String(body.lineChatUrl || "").trim();
    await bookings.updateOne({ _id: body.id }, { ...(lineChatUrl ? { $set: { lineChatUrl, updatedAt: new Date(), updatedBy: by } } : { $unset: { lineChatUrl: "" }, $set: { updatedAt: new Date(), updatedBy: by } }) });
    if (booking.lineUserId) {
      const customers = db.collection<{ _id: string; lineChatUrl?: string }>("customers");
      await customers.updateOne({ _id: booking.lineUserId }, lineChatUrl ? { $set: { lineChatUrl, updatedAt: new Date() } } : { $unset: { lineChatUrl: "" }, $set: { updatedAt: new Date() } });
    }
    await log("booking.line_chat_url_saved", lineChatUrl ? "บันทึกลิงก์แชท LINE ของลูกค้า" : "ลบลิงก์แชท LINE ของลูกค้า", [{ field: "lineChatUrl", before: booking.lineChatUrl || null, after: lineChatUrl || null }]);
    return Response.json({ ok: true, lineChatUrl });
  }
  if (body.action === "setPayment") {
    if (body.paid === (booking.payment === "paid")) return Response.json({ error: body.paid ? "รายการนี้ยืนยันชำระแล้ว" : "รายการนี้ยังไม่ได้ชำระ" }, { status: 409 });
    if (body.paid) {
      if (!booking.quote) return Response.json({ error: "กรุณาบันทึกราคาในใบสรุปก่อนยืนยันชำระเงิน" }, { status: 409 });
      if (booking.status === "cancelled") return Response.json({ error: "คำขอนี้ถูกยกเลิกแล้ว" }, { status: 409 });
    } else {
      const deposit = await deposits(db).findOne({ _id: booking._id });
      if (deposit && deposit.status !== "held" && deposit.status !== "void") return Response.json({ error: "คืนเงินมัดจำของรายการนี้แล้ว จึงยกเลิกสถานะชำระไม่ได้" }, { status: 409 });
      if (!text(body.reason, 300) || !body.reason?.trim()) return Response.json({ error: "กรุณาระบุเหตุผลที่ยกเลิกสถานะชำระเงิน" }, { status: 400 });
    }
    const paidOn = body.paidOn || thaiDay();
    await bookings.updateOne({ _id: body.id }, { $set: { payment: body.paid ? "paid" : "unpaid", paidAt: body.paid ? new Date(`${paidOn}T12:00:00.000Z`) : null, updatedAt: new Date(), updatedBy: by }, ...(body.paid ? { $unset: { slipReview: "" } } : {}) });
    if (body.paid) {
      const amounts = await recordBookingPayment(db, booking, admin, paidOn);
      await log("booking.payment_confirmed", `ยืนยันชำระเงิน · ค่าเช่า ${amounts.rental} · ค่าส่ง ${amounts.shipping} · เงินมัดจำ ${amounts.deposit} บาท`, [{ field: "payment", before: "unpaid", after: "paid" }, { field: "paidOn", before: null, after: paidOn }]);
    } else {
      await voidBookingPayment(db, booking._id, admin, body.reason.trim());
      await log("booking.payment_reverted", `ยกเลิกสถานะชำระเงิน: ${body.reason.trim()}`, [{ field: "payment", before: "paid", after: "unpaid" }]);
    }
    return Response.json({ ok: true, paidAt: body.paid ? `${paidOn}T12:00:00.000Z` : "" });
  }
  if (body.action === "saveQuote") {
    const pendingExtension = booking.payment === "paid" ? booking.extensions?.find(item => item.status === "unpaid" && item.awaitingQuoteReview) : undefined;
    if (pendingExtension) {
      const currentQuote = booking.quote || {};
      const savedQuote = { ...currentQuote, ...Object.fromEntries(["bank", "accountName", "accountNumber", "qrImage", "returnAddress", "returnPhone", "returnMethod"].map(key => [key, body.quote[key]])), updatedAt: new Date(), updatedBy: by };
      await bookings.updateOne({ _id: body.id }, { $set: { quote: savedQuote, updatedAt: new Date(), updatedBy: by } });
      await claimBill(db, booking._id, admin);
      let lineNotified = false;
      if (booking.lineUserId && !booking.lineUserId.startsWith("pending:") && lineConfigured(booking.lineOa)) {
        const billUrl = `${requestOrigin(request)}/bill/${pendingExtension.billToken}`;
        const message = { type: "text" as const, text: `มีการแก้ไขรายการจอง ${booking._id} ค่ะ\nยอดส่วนต่าง ${pendingExtension.amount.toLocaleString("th-TH")} บาท\nกรุณาชำระผ่าน QR Code ในบิลนี้ภายใน 1 ชั่วโมงค่ะ\n${billUrl}` };
        try { await pushLine(booking.lineUserId, [message], booking.lineOa); lineNotified = true; } catch (error) { console.error("LINE booking difference notice failed:", error); }
      }
      if (lineNotified) await bookings.updateOne({ _id: booking._id, "extensions.id": pendingExtension.id }, { $set: { "extensions.$.awaitingQuoteReview": false, "extensions.$.lineSentAt": new Date() } });
      await log("booking.extension_quote_saved", lineNotified ? "ตรวจสอบใบสรุปส่วนต่างและส่งบิลทาง LINE" : "ตรวจสอบใบสรุปส่วนต่างแล้ว แต่ยังส่ง LINE ไม่สำเร็จ");
      return Response.json({ ok: true, quote: savedQuote, extension: { ...pendingExtension, ...(lineNotified ? { awaitingQuoteReview: false } : {}) }, lineNotified });
    }
    if (booking.payment === "paid" && ["rental", "deposit", "shipping"].some(key => booking.quote?.[key] !== body.quote[key])) return Response.json({ error: "รายการนี้ยืนยันชำระแล้ว หากต้องแก้ยอดเงิน กรุณายกเลิกสถานะชำระก่อน" }, { status: 409 });
    // Always derive the pre-discount rent from the current booking items. The client can
    // still have an old quote open when an item is added/removed, so accepting its cached
    // rentalBeforeDiscount can silently bill the previous item set.
    const before = Math.round(booking.items.reduce((sum, item) => {
      const price = item.rentalPrice ?? (item.dailyRate === null || item.dailyRate === undefined ? 0 : item.dailyRate * booking.days);
      return sum + price * (item.quantity ?? 1);
    }, 0) * 100) / 100;
    const code = cleanCode(body.quote.discountCode || booking.discountCode), coupon = code ? await discountCoupons(db).findOne({ code }) : null;
    if (code && !validCoupon(coupon)) return Response.json({ error: "โค้ดส่วนลดไม่ถูกต้อง หมดอายุ หรือใช้ครบแล้ว" }, { status: 400 });
    const customer = booking.lineUserId ? await db.collection<{ _id: string; reviewCount?: number }>("customers").findOne({ _id: booking.lineUserId }, { projection: { reviewCount: 1 } }) : null;
    // Count only completed rentals before this booking. The LINE link increments bookingCount
    // for the current request, so using that field here incorrectly grants the first booking 5% off.
    // Use the phone as a fallback when LINE linking finishes after the quote
    // is saved. This prevents a returning customer from losing the discount
    // because the two actions happened in a different order.
    const identityClauses: { phone?: string; lineUserId?: string }[] = [{ phone: booking.phone }];
    if (booking.lineUserId) identityClauses.push({ lineUserId: booking.lineUserId });
    const completedRows = await bookings.find({ status: { $ne: "cancelled" }, returned: { $exists: true }, _id: { $ne: booking._id }, $or: identityClauses }, { projection: { phone: 1, lineUserId: 1 } }).toArray();
    const phoneKey = normalizePhone(booking.phone || "");
    const completedBookings = completedRows.filter(row => !!(booking.lineUserId && row.lineUserId === booking.lineUserId) || !!(phoneKey && normalizePhone(row.phone || "") === phoneKey)).length;
    // Rentals through the old sheet count too, matched by the phone number on this booking.
    const loyalty = customerDiscount(completedBookings + await legacyRentalCount(db, booking.phone), customer?.reviewCount ?? 0);
    const percent = Math.min(100, (couponType(coupon) === "percent" ? (coupon?.value ?? coupon?.percent ?? 0) : 0) + loyalty.percent), discountAmount = Math.min(before, couponDiscountAmount(coupon, before) + Math.round(before * loyalty.percent / 100 * 100) / 100);
    const quote = Object.fromEntries(quoteFields.map(key => [key, body.quote[key]])) as QuoteInput;
    const messengerFee = booking.method === "messenger" ? booking.delivery?.fullFee ?? quote.shipping : undefined;
    const messengerSettings = (await getStoreSettings()).messenger;
    const normalizedMessenger = messengerFee === undefined ? undefined : messengerCharge(messengerFee, booking.items.reduce((sum, item) => sum + (item.quantity || 1), 0), messengerSettings.discountTiers, messengerSettings.discountEnabled, booking.delivery?.discount);
    if (normalizedMessenger) quote.shipping = normalizedMessenger.fee;
    quote.rentalBeforeDiscount = before; quote.discountPercent = percent; quote.discountAmount = discountAmount; quote.rental = Math.max(0, Math.round((before - discountAmount) * 100) / 100); quote.discountLabel = [loyalty.label, coupon?.label].filter(Boolean).join(" + "); quote.discountCode = coupon?.code || "";
    const savedQuote = { ...quote, updatedAt: new Date(), updatedBy: by };
    await bookings.updateOne({ _id: body.id }, { $set: { quote: savedQuote, deliveryFee: quote.shipping, estimatedTotal: quote.rental + quote.deposit + quote.shipping, ...(normalizedMessenger ? { delivery: { ...normalizedMessenger, inBill: booking.delivery?.inBill ?? true } } : {}), updatedAt: new Date(), updatedBy: by } });
    await claimBill(db, booking._id, admin);
    const changes = diff(booking.quote, quote, quoteFields);
    if (changes.length) await log("booking.quote", booking.quote ? "แก้ไขราคาในใบสรุป" : "บันทึกราคาในใบสรุป", changes);
    if (coupon && booking.quote?.discountCode !== coupon.code) await discountCoupons(db).updateOne({ _id: coupon._id }, { $inc: { usedCount: 1 }, $set: { updatedAt: new Date() } });
    return Response.json({ ok: true, quote: savedQuote, deliveryFee: quote.shipping, estimatedTotal: quote.rental + quote.deposit + quote.shipping });
  }
  if (body.action === "setCondition") {
    if (!["normal", "damaged"].includes(body.condition) || (body.note !== undefined && !text(body.note, 500))) return Response.json({ error: "ข้อมูลสภาพสินค้าไม่ถูกต้อง" }, { status: 400 });
    await bookings.updateOne({ _id: body.id }, { $set: { receivedCondition: { value: body.condition, at: new Date(), by: "admin", note: String(body.note || "").trim() }, updatedAt: new Date(), updatedBy: by } });
    await log("booking.condition_updated", `แอดมินบันทึกสภาพสินค้า: ${body.condition === "damaged" ? "ชำรุด" : "ปกติ"}`);
    return Response.json({ ok: true, receivedCondition: { value: body.condition, at: new Date().toISOString(), by: "admin", note: String(body.note || "").trim() } });
  }
  if (body.action === "ackCondition") {
    if ((booking as BookingDoc & { receivedCondition?: { value?: string } }).receivedCondition?.value !== "damaged") return Response.json({ error: "รายการนี้ไม่ได้แจ้งชำรุด" }, { status: 409 });
    await bookings.updateOne({ _id: body.id }, { $set: { "receivedCondition.acknowledgedAt": new Date(), "receivedCondition.acknowledgedBy": by, updatedAt: new Date(), updatedBy: by } });
    await log("booking.condition_acknowledged", "แอดมินรับทราบการแจ้งชำรุด");
    return Response.json({ ok: true, acknowledgedAt: new Date().toISOString(), acknowledgedBy: by });
  }
  if (body.action === "assignUnits") {
    if (booking.status === "cancelled" || booking.returned) return Response.json({ error: "ออเดอร์นี้ไม่สามารถระบุชิ้นสินค้าได้แล้ว" }, { status: 409 });
    const picks = await validUnitPicks(db, booking, body.units);
    if (!picks || picks.length !== booking.items.length || picks.some(sku => !sku)) return Response.json({ error: "กรุณาระบุชิ้นสินค้าให้ครบทุกรายการ" }, { status: 400 });
    const conflicts = await unitAssignmentConflicts(db, booking, picks);
    if (conflicts.length) return Response.json({ error: `ชิ้น ${[...new Set(conflicts)].join(", ")} มีออเดอร์อื่นใช้งานอยู่ในช่วงเดียวกัน` }, { status: 409 });
    const items = booking.items.map((item, index) => withUnit(item, picks[index]));
    await bookings.updateOne({ _id: body.id }, { $set: { items, updatedAt: new Date(), updatedBy: by } });
    await log("booking.units_assigned", `ระบุชิ้นสินค้า ${picks.join(", ")}`, diff({ units: booking.items.map(item => item.unitSku || "") }, { units: picks }));
    return Response.json({ ok: true, items });
  }
  if (body.action === "ship") {
    if (booking.status === "cancelled") return Response.json({ error: "คำขอนี้ถูกยกเลิกแล้ว" }, { status: 409 });
    if (booking.extensions?.some(item => item.status === "unpaid")) return Response.json({ error: "ยังมีส่วนต่างหรือค่าใช้จ่ายเพิ่มเติมที่รอชำระ กรุณายืนยันการชำระเงินก่อนจัดส่ง" }, { status: 409 });
    if (booking.method !== "pickup" && !body.trackingNumber.trim()) return Response.json({ error: "กรุณากรอกเลขพัสดุ" }, { status: 400 });
    if (body.carrier.trim() === "แมสเซนเจอร์" && !validHttpUrl(body.trackingNumber.trim())) return Response.json({ error: "กรุณากรอกลิงก์จัดส่งที่ถูกต้อง โดยต้องขึ้นต้นด้วย http:// หรือ https://" }, { status: 400 });
    if (body.carrier.trim() !== "แมสเซนเจอร์" && body.trackingNumber.trim().length > 60) return Response.json({ error: "เลขพัสดุต้องไม่เกิน 60 ตัวอักษร" }, { status: 400 });
    if (booking.returned) return Response.json({ error: "รับคืนสินค้ารายการนี้แล้ว" }, { status: 409 });
    if (!((booking as BookingDoc & { photos?: { beforeShipment?: unknown[] } }).photos?.beforeShipment?.length)) return Response.json({ error: "กรุณาอัปโหลดรูปก่อนจัดส่งก่อนบันทึกเลขพัสดุ" }, { status: 409 });
    // Older bookings can reach shipping without a physical unit assigned. Resolve those
    // pieces at the point they leave the shop so return/preparation can track them later.
    const assignedItems = body.units === undefined ? await assignUnits(db, booking) : booking.items;
    const picks = body.units === undefined ? assignedItems.map(item => item.unitSku || "") : await validUnitPicks(db, booking, body.units);
    if (!picks) return Response.json({ error: "ชิ้นสินค้าที่เลือกไม่ถูกต้อง กรุณาโหลดหน้าใหม่" }, { status: 400 });
    // No deposit was taken, so the piece only leaves once the customer's identity has been checked.
    if (!booking.shipment && booking.verification?.mode === "identity" && booking.verification.status !== "approved") return Response.json({ error: "ลูกค้าเลือกไม่วางเงินมัดจำ ต้องตรวจเอกสารยืนยันตัวตนให้ผ่านก่อนจัดส่ง" }, { status: 409 });
    const items = assignedItems.map((item, index) => withUnit(item, picks[index]));
    const released = booking.items.map(item => item.unitSku).filter((sku): sku is string => !!sku && !picks.includes(sku));
    const shipment: Shipment = { carrier: body.carrier.trim(), trackingNumber: body.trackingNumber.trim(), shippedAt: booking.shipment?.shippedAt || new Date(), by, byName: admin.name };
    await bookings.updateOne({ _id: body.id }, { $set: { shipment, items, updatedAt: new Date(), updatedBy: by } });
    const before = await setUnitStatuses(db, [...released.map(sku => ({ sku, status: "available" as const })), ...picks.filter(Boolean).map(sku => ({ sku, status: "rented" as const }))]);
    const changes = [...diff(booking.shipment, shipment, ["carrier", "trackingNumber"]), ...diff({ units: booking.items.map(item => item.unitSku || "") }, { units: picks })];
    await log("booking.shipped", `${booking.method === "pickup" ? "ส่งมอบสินค้าให้ลูกค้าที่ร้าน" : `บันทึกเลขพัสดุ ${shipment.carrier} ${shipment.trackingNumber}`.trim()}${picks.some(Boolean) ? ` · ชิ้น ${picks.filter(Boolean).join(", ")}` : ""}`, changes);
    for (const [sku, previous] of before) if (previous.status !== (released.includes(sku) ? "available" : "rented")) await audit(request, admin, { action: "product.unit", targetType: "product", targetId: String(previous.productId), summary: `${sku} ${released.includes(sku) ? "ถูกเปลี่ยนออกจาก" : "ส่งให้ลูกค้า"} คำขอ ${booking._id}`, changes: [{ field: "status", before: previous.status, after: released.includes(sku) ? "available" : "rented" }] });
    // Tell the customer on first dispatch, or when the tracking number changes.
    let lineNotified = false;
    if (booking.lineUserId && lineConfigured(booking.lineOa) && (!booking.shipment || booking.shipment.trackingNumber !== shipment.trackingNumber || booking.shipment.carrier !== shipment.carrier)) {
      const billToken = booking.billToken || randomBytes(18).toString("base64url");
      if (!booking.billToken) await bookings.updateOne({ _id: body.id }, { $set: { billToken } });
      const billUrl = `${requestOrigin(request)}/bill/${billToken}`;
      const shipmentLine = shipment.carrier === "แมสเซนเจอร์" ? `แมสเซนเจอร์\n${shipment.trackingNumber}` : `${shipment.carrier} ${shipment.trackingNumber}`;
      const text = booking.method === "pickup"
        ? `ส่งมอบสินค้าคำขอ ${booking._id} เรียบร้อยแล้วค่ะ\nกำหนดส่งคืน ${dayLabel(returnDay(booking))}\nเมื่อส่งคืนแล้ว แจ้งเลขพัสดุได้ที่ ${billUrl}`
        : `จัดส่งสินค้าคำขอ ${booking._id} แล้วค่ะ 📦\n${shipmentLine}\nกำหนดส่งคืน ${dayLabel(returnDay(booking))}\nติดตามสถานะและแจ้งเลขพัสดุตอนส่งคืนได้ที่ ${billUrl}`;
      try { await pushLine(booking.lineUserId, [{ type: "text", text }], booking.lineOa); lineNotified = true; } catch (error) { console.error("LINE shipping notice failed:", error); }
    }
    return Response.json({ ok: true, lineNotified, items, shipment: { ...shipment, shippedAt: shipment.shippedAt.toISOString() } });
  }
  if (body.action === "receiveReturn") {
    if (!booking.shipment) return Response.json({ error: "กรุณาบันทึกการจัดส่งก่อนรับคืนสินค้า" }, { status: 409 });
    if (booking.returned) return Response.json({ error: "รับคืนสินค้ารายการนี้แล้ว" }, { status: 409 });
    const picks = booking.items.map(item => item.unitSku || "");
    if (!picks || picks.some((sku, index) => booking.items[index].unitSku && sku !== booking.items[index].unitSku)) return Response.json({ error: "ชิ้นสินค้าที่เลือกไม่ถูกต้อง กรุณาโหลดหน้าใหม่" }, { status: 400 });
    if (Array.isArray(body.itemConditions) && (body.itemConditions.length !== booking.items.length || body.itemConditions.some((item: { unitSku: string }, index: number) => item.unitSku !== (booking.items[index].unitSku || "")))) return Response.json({ error: "ข้อมูลชิ้นสินค้าที่รับคืนไม่ตรงกับออเดอร์ กรุณาโหลดหน้าใหม่" }, { status: 400 });
    const items = booking.items.map((item, index) => withUnit(item, picks[index]));
    const returnedItems: ReturnedItem[] = booking.items.map((item, index) => {
      const selected = Array.isArray(body.itemConditions) ? body.itemConditions[index] : null;
      const selectedNote = typeof selected?.note === "string" ? selected.note.trim() : "";
      const generalNote = typeof body.note === "string" ? body.note.trim() : "";
      return { unitSku: item.unitSku || "", condition: selected?.condition || body.condition, note: selectedNote || generalNote };
    });
    const returned: Returned = { at: new Date(), condition: returnedItems.every(item => item.condition === returnedItems[0]?.condition) ? returnedItems[0]?.condition || "good" : "mixed", note: returnedItems.every(item => item.note === returnedItems[0]?.note) ? returnedItems[0]?.note || "" : "", items: returnedItems, by, byName: admin.name };
    await bookings.updateOne({ _id: body.id }, { $set: { returned, items, updatedAt: new Date(), updatedBy: by } });
    const changes = picks.flatMap((sku, index) => sku ? [{ sku, status: afterReturn[returnedItems[index].condition], ...(returnedItems[index].note ? { note: `คืนจาก ${booking._id}: ${returnedItems[index].note}`.slice(0, 500) } : {}) }] : []);
    const before = await setUnitStatuses(db, changes);
    await log("booking.returned", `รับคืนสินค้า · ${returned.condition === "good" ? "สภาพปกติ" : returned.condition === "damaged" ? "ชำรุด" : returned.condition === "missing" ? "สูญหาย/ไม่ครบ" : "ตรวจแยกตามชิ้น"}${before.size ? ` · ${[...before.keys()].join(", ")}` : ""}`, diff(booking.returned, returned, ["condition", "note", "items"]));
    for (const [sku, previous] of before) { const item = returnedItems.find(row => row.unitSku === sku); await audit(request, admin, { action: "product.unit", targetType: "product", targetId: String(previous.productId), summary: `${sku} รับคืนจากคำขอ ${booking._id}`, changes: [{ field: "status", before: previous.status, after: afterReturn[item?.condition || "good"] }] }); }
    return Response.json({ ok: true, items, returned: { ...returned, at: returned.at.toISOString() } });
  }
  if (body.status === "confirmed" && booking.status !== "confirmed") {
    // The piece is out from the shipping day to the end of the gap, not only on the days of use.
    const range = blockRange(booking);
    for (const item of booking.items) {
      const full = (await getQueue(db, item.id, range.from, range.to, booking._id, false, item.variantId)).find(day => day.remaining < 1);
      if (full) return Response.json({ error: `คิวของ ${item.name || "สินค้าบางรายการ"} เต็มวันที่ ${dayLabel(full.date)} (ช่วงที่ต้องใช้ชุด ${dayLabel(range.from)} – ${dayLabel(addDays(range.to, -1))} รวมวันจัดส่งและ Gap)` }, { status: 409 });
    }
  }
  // Confirming reserves a piece per item, so the customer can follow its preparation.
  const items = body.status === "confirmed" ? await assignUnits(db, booking) : booking.items;
  await bookings.updateOne({ _id: body.id }, { $set: { status: body.status, items, updatedAt: new Date(), updatedBy: by } });
  if (body.status !== booking.status) await log("booking.status", "เปลี่ยนสถานะคำขอ", [{ field: "status", before: booking.status, after: body.status }]);
  return Response.json({ ok: true, items });
}
