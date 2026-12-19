import { randomBytes, randomUUID } from "node:crypto";
import { requireAdmin, sameOrigin } from "@/lib/admin-auth";
import { audit, diff } from "@/lib/audit";
import { grantCredit } from "@/lib/customer-credits";
import { commissionChangeBreakdown } from "@/lib/adjustment";
import { effectiveVariantPricing, priceFor } from "@/lib/pricing";
import { database } from "@/lib/mongodb";
import { addDays, planFor, scheduleRecord, type ReturnMethod } from "@/lib/schedule";
import { getStoreSettings } from "@/lib/store-settings";
import { adminUseQueue } from "@/lib/admin-availability";
import type { Product } from "@/lib/products";
import { setUnitStatuses } from "@/lib/product-store";
import { assignUnits } from "@/lib/rental-units";
import type { Extension } from "@/lib/extension";
import { messengerCharge } from "@/lib/delivery";
import { shippingFor } from "@/lib/shipping";

type InputItem = { id: number; variantId?: string; quantity: number; rental?: number; deposit?: number; note?: string };
type BookingItem = { id: number; variantId?: string; color?: string; size?: string; name: string; sku: string; image: string; dailyRate: number | null; unitSku?: string; quantity?: number; stock?: number; depositPrice?: number; rentalPrice?: number | null };
type Booking = { _id: string; status: string; name?: string; phone?: string; address?: string; pin?: string; note?: string; payment?: "unpaid" | "paid"; lineUserId?: string; lineOa?: string; billToken?: string; start: string; end: string; days: number; method: string; deliveryFee?: number; delivery?: { fullFee?: number; fee?: number; discount?: number; itemCount?: number; inBill?: boolean }; estimatedTotal?: number | null; returned?: object; shipment?: object; schedule?: ReturnType<typeof scheduleRecord>; items: BookingItem[]; quote?: { rental?: number; deposit?: number; shipping?: number; rentalBeforeDiscount?: number; discountAmount?: number; discountPercent?: number; discountLabel?: string; discountCode?: string; adjustmentsApplied?: boolean }; extensions?: Extension[] };
const validDate = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const body = await request.json().catch(() => null) as { id?: unknown; name?: unknown; phone?: unknown; address?: unknown; pin?: unknown; note?: unknown; method?: unknown; returnMethod?: unknown; rental?: unknown; deposit?: unknown; shipping?: unknown; shippingMode?: unknown; messengerFee?: unknown; messengerDiscountMode?: unknown; start?: unknown; end?: unknown; items?: unknown; penalty?: { amount?: unknown; reason?: unknown }; penalties?: { amount?: unknown; reason?: unknown }[] } | null;
  if (!body || typeof body.id !== "string" || !validDate(body.start) || !validDate(body.end) || (body.end as string) < (body.start as string) || !Array.isArray(body.items) || !body.items.length) return Response.json({ error: "กรุณาระบุวันและสินค้าให้ครบ" }, { status: 400 });
  const rawItems = body.items as Array<Record<string, unknown>>;
  const inputs = rawItems.map(item => ({ id: Number(item?.id), variantId: typeof item?.variantId === "string" ? item.variantId : undefined, quantity: Number(item?.quantity), rental: Number(item?.rental), deposit: Number(item?.deposit) || 0, note: typeof item?.note === "string" ? item.note : "" })).filter(item => Number.isSafeInteger(item.id) && item.id > 0 && Number.isSafeInteger(item.quantity) && item.quantity > 0 && item.quantity <= 50 && Number.isFinite(item.rental) && item.rental >= 0 && Number.isFinite(item.deposit) && item.deposit >= 0) as InputItem[];
  if (inputs.length !== body.items.length || new Set(inputs.map(item => `${item.id}:${item.variantId || "legacy"}`)).size !== inputs.length) return Response.json({ error: "รายการสินค้าไม่ถูกต้องหรือมีสินค้าซ้ำ" }, { status: 400 });
  const auth = await requireAdmin("bookings"); if (auth.error) return auth.error;
  const db = await database(), bookings = db.collection<Booking>("bookingRequests"), booking = await bookings.findOne({ _id: body.id });
  if (!booking) return Response.json({ error: "ไม่พบคำขอจองนี้" }, { status: 404 });
  const pendingAdjustments = booking.extensions?.filter(item => item.status === "unpaid" && item.chargeType === "adjustment") || [];
  const pendingPenalties = booking.extensions?.filter(item => item.status === "unpaid" && item.chargeType === "penalty") || [];
  const blockingUnpaidExtension = booking.extensions?.some(item => item.status === "unpaid" && !(booking.payment === "paid" && (item.chargeType === "adjustment" || item.chargeType === "penalty")));
  if (booking.status === "cancelled" || blockingUnpaidExtension) return Response.json({ error: "รายการนี้ยังแก้ไขไม่ได้ กรุณาจัดการบิลค้างก่อน" }, { status: 409 });
  const penaltyItems = (Array.isArray(body.penalties) ? body.penalties : body.penalty ? [body.penalty] : []).map(item => ({ amount: Number(item?.amount), reason: typeof item?.reason === "string" ? item.reason.trim().slice(0, 500) : "" })).filter(item => item.amount > 0 || item.reason);
  if (penaltyItems.some(item => !Number.isFinite(item.amount) || item.amount <= 0 || item.amount > 1000000 || !item.reason) || penaltyItems.length > 30) return Response.json({ error: "กรุณาระบุค่าปรับแต่ละรายการและเหตุผลให้ถูกต้อง" }, { status: 400 });
  const penaltyAmount = Math.round(penaltyItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  const penaltyReason = penaltyItems.map(item => item.reason).join(" · ");
  const settings = await getStoreSettings(), requestedProductIds = new Set(inputs.map(item => item.id)), foundProducts = await db.collection<Product>("products").find({ id: { $in: [...requestedProductIds] }, active: { $ne: false } }).toArray();
  // Older admin bookings can outlive a product catalog cleanup. Keep editing them
  // possible by rebuilding the minimum product shape from the booking snapshot;
  // availability still checks other bookings and excludes this booking below.
  const products = [...foundProducts, ...[...requestedProductIds].filter(id => !foundProducts.some(product => product.id === id)).map(id => {
    const source = booking.items.find(item => item.id === id);
    const variantId = inputs.find(item => item.id === id && item.variantId)?.variantId;
    return { id, name: source?.name || source?.sku || `สินค้า ${id}`, thai: source?.name || source?.sku || `สินค้า ${id}`, category: "", color: "", dailyRate: source?.dailyRate ?? null, image: source?.image || "", images: source?.image ? [source.image] : [], tag: "", description: "", active: true, stock: 1, deposit: source?.depositPrice ?? 0, variants: variantId ? [{ id: variantId, color: source?.color || "", size: source?.size || "", images: source?.image ? [source.image] : [], stock: 1 }] : undefined } as Product;
  })];
  if (products.length !== requestedProductIds.size) return Response.json({ error: "มีสินค้าที่ไม่พร้อมให้เช่า" }, { status: 409 });
  for (const product of products) { for (const input of inputs.filter(item => item.id === product.id)) { const variant = product.variants?.find(item => item.id === input.variantId); if (product.variants?.length && (!input.variantId || !variant)) return Response.json({ error: `${product.thai || product.name} กรุณาเลือกสีหรือไซซ์` }, { status: 400 }); if (!booking.returned) { const snapshotStock = booking.items.find(item => item.id === input.id && item.variantId === input.variantId)?.stock ?? 1; const full = (await adminUseQueue(db, product.id, body.start as string, addDays(body.end as string, 1), booking._id, input.variantId, snapshotStock)).find(item => item.remaining < input.quantity); if (full) return Response.json({ error: `${product.thai || product.name} มีสินค้าไม่พอในวันที่ ${full.date}` }, { status: 409 }); } } }
  const returnMethod: ReturnMethod = body.returnMethod === "parcel" || body.returnMethod === "messenger" || body.returnMethod === "shop" ? body.returnMethod : booking.schedule?.returnMethod || "parcel";
  const start = body.start as string, end = body.end as string;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
  const method = typeof body.method === "string" && (body.method === "pickup" || body.method === "messenger" || settings.shippingOptions.some(option => option.id === body.method)) ? body.method : booking.method;
  const enteredMessengerFee = method === "messenger" && body.messengerFee !== undefined && body.messengerFee !== "" ? Number(body.messengerFee) : NaN;
  if (method === "messenger" && !Number.isFinite(enteredMessengerFee) && !Number.isFinite(booking.delivery?.fullFee)) return Response.json({ error: "กรุณาระบุค่าส่งแมสเซนเจอร์" }, { status: 400 });
  const plans = products.map(product => planFor(settings, start, end, method, returnMethod, product.gapDays ?? settings.schedule.gap[returnMethod]));
  const plan = plans.reduce((longest, current) => current.ready > longest.ready ? current : longest, plans[0]);
  const items = inputs.map(input => { const product = products.find(item => item.id === input.id)!; const variant = product.variants?.find(item => item.id === input.variantId); const previous = booking.items.find(item => item.id === product.id && item.variantId === input.variantId); const images = variant?.images?.length ? variant.images : product.images; return { id: product.id, ...(variant ? { variantId: variant.id, color: variant.color, size: variant.size } : {}), name: product.thai || product.name, sku: product.sku || "", image: images?.[0] || product.image || "", dailyRate: product.dailyRate, ...(previous?.unitSku ? { unitSku: previous.unitSku } : {}), rentalPrice: input.rental ?? priceFor(effectiveVariantPricing(product, variant, settings.rentalPricing, settings.extraDayRates), days), depositPrice: input.deposit ?? product.deposit ?? 0, quantity: input.quantity, note: input.note || "", stock: variant ? (product.units || []).filter(unit => unit.variantId === variant.id && unit.status !== "unavailable" && unit.status !== "retired").length : product.stock ?? 1 }; });
  const calculatedRental = items.reduce((sum, item) => sum + (item.rentalPrice || 0) * item.quantity, 0), calculatedDeposit = items.reduce((sum, item) => sum + (item.depositPrice || 0) * item.quantity, 0);
  const schedule = scheduleRecord(plan, returnMethod), now = new Date();
  // Keep the audit value human-readable. Storing item objects here makes a
  // shallow array renderer fall back to "[object Object]" in old clients.
  const auditItem = (item: { sku?: string; unitSku?: string; quantity?: number }) => {
    const code = item.unitSku || item.sku || "ไม่ระบุรหัส";
    const quantity = item.quantity || 1;
    return quantity > 1 ? `${code} × ${quantity}` : code;
  };
  const beforeItems = booking.items.map(auditItem);
  const afterItems = items.map(auditItem);
  const changes = diff(
    { items: beforeItems, start: booking.start, end: booking.end, days: booking.days, returnDate: booking.schedule?.returnDate || booking.end },
    { items: afterItems, start, end, days, returnDate: schedule.returnDate },
    ["items", "start", "end", "days", "returnDate"],
  );
  const itemChanged = JSON.stringify(beforeItems) !== JSON.stringify(afterItems), dateChanged = booking.start !== start || booking.end !== end || booking.days !== days;
  const changeSummary = [itemChanged ? "เปลี่ยนรหัสชุด" : "", dateChanged ? "เปลี่ยนวันเช่า" : ""].filter(Boolean).join(" และ ") || "แก้ไขรายละเอียดคำขอ";
  const standalonePenalty: Extension | undefined = penaltyAmount > 0 ? { id: randomUUID(), fromEnd: booking.end, toEnd: booking.end, addedDays: 0, amount: penaltyAmount, penaltyAmount, penaltyReason, penaltyItems, status: "unpaid", createdAt: now, createdByName: auth.admin.name, billToken: randomBytes(18).toString("base64url"), dueAt: new Date(now.getTime() + 3600000), chargeType: "penalty", note: penaltyReason } : undefined;
  // A shipped booking can be swapped by an admin. The old physical piece is
  // released immediately in the catalog; the shop handles its return outside
  // this flow. If the booking is still open, reserve a replacement piece and
  // mark it rented. A completed booking remains historical, so its replacement
  // is not marked as currently rented.
  const originalSkus = new Set(booking.items.map(item => item.unitSku).filter((sku): sku is string => !!sku));
  const assignedItems: BookingItem[] = booking.shipment && !booking.returned && booking.status === "confirmed"
    ? await assignUnits(db, { _id: booking._id, start, end, items, schedule }) as BookingItem[]
    : items;
  const nextSkus = new Set(assignedItems.map(item => item.unitSku).filter((sku): sku is string => !!sku));
  // Once a booking is already returned, receiveReturn has already decided
  // whether the physical piece is available, damaged, or missing. Do not
  // overwrite that real condition just because the historical bill changes.
  const releasedSkus = booking.returned ? [] : [...originalSkus].filter(sku => !nextSkus.has(sku));
  const replacementSkus = booking.shipment && !booking.returned ? [...nextSkus].filter(sku => !originalSkus.has(sku)) : [];
  if (releasedSkus.length || replacementSkus.length) await setUnitStatuses(db, [
    ...releasedSkus.map(sku => ({ sku, status: "available" as const })),
    ...replacementSkus.map(sku => ({ sku, status: "rented" as const })),
  ]);
  const discountPercent = booking.quote?.discountPercent || 0, discountAmount = Math.round(calculatedRental * discountPercent / 100 * 100) / 100, discountedRental = Math.max(0, Math.round((calculatedRental - discountAmount) * 100) / 100);
  const rental = typeof body.rental === "number" && Number.isFinite(body.rental) && body.rental >= 0 ? Math.round(body.rental * 100) / 100 : discountedRental;
  const deposit = typeof body.deposit === "number" && Number.isFinite(body.deposit) && body.deposit >= 0 ? Math.round(body.deposit * 100) / 100 : calculatedDeposit;
  const fullMessengerFee = method === "messenger" ? (Number.isFinite(enteredMessengerFee) && enteredMessengerFee >= 0 ? enteredMessengerFee : booking.delivery?.fullFee) : undefined;
  const messengerItemCount = items.reduce((sum, item) => sum + (item.quantity || 1), 0);
  const preserveMessengerDiscount = method === "messenger" && body.messengerDiscountMode !== "current" && Number.isFinite(booking.delivery?.discount);
  const messengerDelivery = fullMessengerFee === undefined ? undefined : { ...messengerCharge(fullMessengerFee, messengerItemCount, settings.messenger.discountTiers, settings.messenger.discountEnabled, preserveMessengerDiscount ? booking.delivery?.discount : undefined), inBill: booking.delivery?.inBill ?? true };
  const calculatedShipping = shippingFor(settings, method, inputs.map(input => ({ ...products.find(product => product.id === input.id)!, quantity: input.quantity })), null);
  const shipping = booking.payment === "paid"
    ? (booking.quote?.shipping ?? booking.deliveryFee ?? 0)
    : method === "messenger"
    ? messengerDelivery?.fee ?? 0
    : body.shippingMode === "manual" && typeof body.shipping === "number" && Number.isFinite(body.shipping) && body.shipping >= 0
      ? Math.round(body.shipping * 100) / 100
      : calculatedShipping?.fee ?? (booking.quote?.shipping ?? booking.deliveryFee ?? 0);
  const details = { name: typeof body.name === "string" ? body.name.trim().slice(0, 120) : booking.name || "", phone: typeof body.phone === "string" ? body.phone.trim().slice(0, 40) : booking.phone || "", address: typeof body.address === "string" ? body.address.trim().slice(0, 500) : booking.address || "", pin: typeof body.pin === "string" ? body.pin.trim().slice(0, 500) : booking.pin || "", note: typeof body.note === "string" ? body.note.trim().slice(0, 500) : booking.note || "", method };
  const shippingOption = settings.shippingOptions.find(option => option.id === method);
  const shippingRecord = method === "pickup"
    ? { label: "รับเองที่ร้าน", base: 0, discount: 0 }
    : method === "messenger"
      ? { label: "แมสเซนเจอร์ (Grab / LINE MAN)", base: messengerDelivery?.fullFee ?? shipping, discount: messengerDelivery?.discount ?? 0 }
      : { label: shippingOption?.label || method, base: shipping, discount: 0 };
  const saveMessengerDelivery = () => messengerDelivery
    ? bookings.updateOne({ _id: booking._id }, { $set: { delivery: messengerDelivery } })
    : method !== "messenger" ? bookings.updateOne({ _id: booking._id }, { $unset: { delivery: "" } }) : Promise.resolve();
  if (!details.name || !details.phone) return Response.json({ error: "กรุณากรอกชื่อลูกค้าและเบอร์โทรศัพท์" }, { status: 400 });
  if (details.method !== "pickup" && !details.address) return Response.json({ error: "กรุณากรอกที่อยู่จัดส่ง" }, { status: 400 });
  if (booking.payment !== "paid") {
    const quote = booking.quote ? { ...booking.quote, rental, deposit, shipping, rentalBeforeDiscount: calculatedRental, discountAmount, discountPercent } : booking.quote;
    await bookings.updateOne({ _id: booking._id }, { $set: { ...details, start, end, days, schedule, items, shipping: shippingRecord, deliveryFee: shipping, ...(quote ? { quote } : {}), estimatedTotal: rental + deposit + shipping, updatedAt: now, updatedBy: auth.admin.email || auth.admin.username }, ...(standalonePenalty ? { $push: { extensions: standalonePenalty } } : {}) });
    await saveMessengerDelivery();
    await audit(request, auth.admin, { action: "booking.edited", targetType: "booking", targetId: booking._id, summary: `${changeSummary} ก่อนชำระเงิน`, changes });
    return Response.json({ ok: true, ...details, items, start, end, days, schedule, shipping: shippingRecord, deliveryFee: shipping, estimatedTotal: rental + deposit + shipping, quote, penalty: standalonePenalty });
  }
  // Paid edits are compared with the latest paid booking state. Older records
  // kept the original quote and stored each paid adjustment separately, so
  // include those adjustments to avoid charging against the stale quote again.
  const paidAdjustments = booking.quote?.adjustmentsApplied ? [] : (booking.extensions || []).filter(item => item.status === "paid" && item.chargeType === "adjustment");
  const paidRentalAdjustments = paidAdjustments.reduce((sum, item) => sum + (item.rentalAmount || 0), 0);
  const paidDepositAdjustments = paidAdjustments.reduce((sum, item) => sum + (item.depositAmount || 0), 0);
  const paidShippingAdjustments = paidAdjustments.reduce((sum, item) => sum + (item.shippingAmount || 0), 0);
  const oldRental = Math.round(((booking.quote?.rental || 0) + paidRentalAdjustments) * 100) / 100;
  const oldDeposit = Math.round(((booking.quote?.deposit || 0) + paidDepositAdjustments) * 100) / 100;
  const oldShipping = Math.round(((booking.quote?.shipping ?? booking.deliveryFee ?? 0) + paidShippingAdjustments) * 100) / 100;
  const oldTotal = oldRental + oldDeposit + oldShipping, newTotal = rental + deposit + shipping, difference = Math.round((newTotal - oldTotal) * 100) / 100;
  const breakdown = commissionChangeBreakdown(booking.items, items, difference);
  // A paid booking may not have a LINE link yet. Create a temporary customer key so a refund difference can still be recorded.
  if (difference < 0 && !booking.lineUserId) {
    const pendingCustomerId = `pending:${booking._id}`;
    await db.collection<{ _id: string; lineUserId: string; lineName: string; name: string; phone: string; bookingCount: number; completedCount: number; creditBalance: number; createdAt: Date; updatedAt: Date }>("customers").updateOne({ _id: pendingCustomerId }, { $setOnInsert: { _id: pendingCustomerId, lineUserId: pendingCustomerId, lineName: "ยังไม่เชื่อม LINE", name: booking.name || "", phone: booking.phone || "", bookingCount: 0, completedCount: 0, creditBalance: 0, createdAt: now }, $set: { updatedAt: now } }, { upsert: true });
    booking.lineUserId = pendingCustomerId;
  }
  if (difference < 0 && !booking.lineUserId) return Response.json({ error: "รายการนี้ยังไม่เชื่อม LINE จึงยังบันทึกเครดิตส่วนต่างไม่ได้" }, { status: 409 });
  const pendingAdjustment = pendingAdjustments[0];
  const rentalAmount = Math.round((rental - oldRental) * 100) / 100, depositAmount = Math.round((deposit - oldDeposit) * 100) / 100, shippingAmount = Math.round((shipping - oldShipping) * 100) / 100;
  const oldPenaltyItems = pendingPenalties.flatMap(item => item.penaltyItems?.length ? item.penaltyItems : item.amount > 0 ? [{ amount: item.amount, reason: item.penaltyReason || item.note || "" }] : []);
  const combinedPenaltyItems = penaltyItems.length ? penaltyItems : oldPenaltyItems;
  const combinedPenaltyAmount = Math.round(combinedPenaltyItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  const combinedPenaltyReason = combinedPenaltyItems.map(item => item.reason).filter(Boolean).join(" · ");
  const combinedAmount = Math.round((Math.max(0, difference) + combinedPenaltyAmount) * 100) / 100;
  const pendingAdditional = [...pendingAdjustments, ...pendingPenalties];
  const extension: Extension | undefined = combinedAmount > 0 ? { ...(pendingAdjustment || {}), id: pendingAdjustment?.id || randomUUID(), fromEnd: booking.end, toEnd: end, addedDays: Math.max(0, days - booking.days), amount: combinedAmount, rentalAmount, depositAmount, shippingAmount, ...breakdown, ...(combinedPenaltyAmount > 0 ? { penaltyAmount: combinedPenaltyAmount, penaltyItems: combinedPenaltyItems, ...(combinedPenaltyReason ? { penaltyReason: combinedPenaltyReason } : {}) } : {}), status: "unpaid", createdAt: pendingAdjustment?.createdAt || now, createdByName: pendingAdjustment?.createdByName || auth.admin.name, billToken: pendingAdjustment?.billToken || pendingPenalties[0]?.billToken || randomBytes(18).toString("base64url"), dueAt: new Date(now.getTime() + 3600000), chargeType: "adjustment", awaitingQuoteReview: false, note: ["บิลส่วนต่างจากการแก้ไขสินค้า/วันเช่า", combinedPenaltyReason ? `ค่าปรับ: ${combinedPenaltyReason}` : ""].filter(Boolean).join(" · ") } : undefined;
  const extensions = [extension].filter((item): item is Extension => !!item);
  const nextExtensions = pendingAdditional.length
    ? [...(booking.extensions || []).filter(item => !pendingAdditional.some(pending => pending.id === item.id)), ...extensions]
    : [...(booking.extensions || []), ...extensions];
  if (difference < 0 && booking.lineUserId) await grantCredit(db, { customerId: booking.lineUserId, amount: Math.abs(difference), reason: "ส่วนต่างจากการแก้ไขสินค้า/วันเช่า", bookingId: booking._id, billToken: booking.billToken, createdBy: auth.admin.email || auth.admin.username, createdByName: auth.admin.name });
  const currentQuote = booking.quote ? { ...booking.quote, rental, deposit, shipping, rentalBeforeDiscount: calculatedRental, discountAmount, discountPercent, adjustmentsApplied: true } : booking.quote;
  await bookings.updateOne({ _id: booking._id }, { $set: { ...details, start, end, days, schedule, items: assignedItems, shipping: shippingRecord, deliveryFee: shipping, estimatedTotal: newTotal, ...(currentQuote ? { quote: currentQuote } : {}), ...(pendingAdjustments.length || extensions.length ? { extensions: nextExtensions } : {}), updatedAt: now, updatedBy: auth.admin.email || auth.admin.username } });
    await saveMessengerDelivery();
  await audit(request, auth.admin, { action: "booking.edited", targetType: "booking", targetId: booking._id, summary: `${changeSummary} หลังชำระเงิน · ส่วนต่าง ${difference} บาท`, changes });
  return Response.json({ ok: true, ...details, items: assignedItems, start, end, days, schedule, shipping: shippingRecord, deliveryFee: shipping, estimatedTotal: newTotal, difference, credit: difference < 0 ? Math.abs(difference) : 0, extension, penalty: extension?.penaltyAmount ? extension : undefined, lineNotified: false });
}
