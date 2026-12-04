import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";

export type FinanceTransaction = {
  _id: string; type: "income" | "expense"; category: string; amount: number; date: Date; note: string;
  createdAt: Date; createdBy: string; createdByName?: string;
  bookingId?: string; source?: "manual" | "booking" | "deposit" | "extension" | "late" | "adjustment";
  attachments?: string[];
  voided?: { at: Date; by: string; byName: string; reason: string };
};
export type FinanceCategory = { _id: string; type: "income" | "expense"; label: string; active: boolean; createdAt: Date; updatedAt: Date };
export const defaultFinanceCategories = { income: ["ค่าเช่า", "ค่าจัดส่ง", "ค่าปรับ", "อื่น ๆ"], expense: ["ซื้อสินค้า", "ค่าซ่อมแซม", "ค่าแพ็กของ", "ค่าโฆษณา", "ค่าเดินทาง", "ค่าสาธารณูปโภค", "อื่น ๆ"] } as const;
export type DepositRefund = { amount: number; deducted: number; reason: string; transferRef?: string; date: Date; evidence: string[]; at: Date; by: string; byName: string };
// Customer money held by the shop, kept apart from income. _id is the booking id: one deposit per booking.
export type DepositRecord = {
  _id: string; bookingId: string; customerName: string; amount: number;
  status: "held" | "refunded" | "partial" | "forfeited" | "void";
  receivedAt: Date; receivedBy: string; receivedByName: string; refund?: DepositRefund; updatedAt: Date;
};
type Actor = { name: string; email?: string; username: string };
type PaidBooking = { _id: string; name?: string; quote?: { rental?: number; deposit?: number; shipping?: number } };
type PaidEdit = { amount: number; rentalAmount?: number; depositAmount?: number; shippingAmount?: number; penaltyAmount?: number; penaltyReason?: string; penaltyItems?: { amount: number; reason: string }[] };

export const thaiDay = (date = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
export const validDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
export const ledgerDate = (day: string) => new Date(`${day}T12:00:00.000Z`);
export const transactions = (db: Db) => db.collection<FinanceTransaction>("financeTransactions");
export const financeCategories = (db: Db) => db.collection<FinanceCategory>("financeCategories");
export async function getFinanceCategories(db: Db) {
  const existing = await financeCategories(db).find({ active: true }, { projection: { _id: 1, type: 1, label: 1, active: 1 } }).sort({ type: 1, label: 1 }).toArray();
  if (existing.length) return existing;
  const now = new Date(), seeded = (Object.entries(defaultFinanceCategories) as ["income" | "expense", readonly string[]][]).flatMap(([type, labels]) => labels.map(label => ({ _id: `${type}:${label}`, type, label, active: true, createdAt: now, updatedAt: now })));
  await financeCategories(db).insertMany(seeded, { ordered: false }).catch(() => undefined);
  return seeded;
}
export const deposits = (db: Db) => db.collection<DepositRecord>("deposits");

// Confirming payment books rent and shipping as income and the deposit as money held, never as income.
export async function recordBookingPayment(db: Db, booking: PaidBooking, actor: Actor, day: string) {
  const by = actor.email || actor.username, date = ledgerDate(day), now = new Date();
  const rental = booking.quote?.rental || 0, shipping = booking.quote?.shipping || 0, deposit = booking.quote?.deposit || 0;
  const rows: FinanceTransaction[] = [
    ...(rental > 0 ? [{ category: "ค่าเช่า", amount: rental }] : []),
    ...(shipping > 0 ? [{ category: "ค่าจัดส่ง", amount: shipping }] : []),
  ].map(row => ({ _id: randomUUID(), type: "income", ...row, date, note: `รับชำระคำขอ ${booking._id}`, createdAt: now, createdBy: by, createdByName: actor.name, bookingId: booking._id, source: "booking" }));
  if (rows.length) await transactions(db).insertMany(rows);
  if (deposit > 0) await deposits(db).replaceOne({ _id: booking._id }, { bookingId: booking._id, customerName: booking.name || "", amount: deposit, status: "held", receivedAt: date, receivedBy: by, receivedByName: actor.name, updatedAt: now }, { upsert: true });
  return { rental, shipping, deposit };
}

export async function voidBookingPayment(db: Db, bookingId: string, actor: Actor, reason: string) {
  const voided = { at: new Date(), by: actor.email || actor.username, byName: actor.name, reason };
  await transactions(db).updateMany({ bookingId, source: "booking", voided: { $exists: false } }, { $set: { voided } });
  await deposits(db).updateOne({ _id: bookingId, status: "held" }, { $set: { status: "void", updatedAt: new Date() } });
}

// A paid booking edit can contain both rent and extra deposit. Keep each part
// in the correct ledger instead of booking the whole difference as rent.
export async function recordBookingEditPayment(db: Db, booking: { _id: string; name?: string }, edit: PaidEdit, actor: Actor, day: string) {
  const by = actor.email || actor.username, date = ledgerDate(day), now = new Date();
  const rental = edit.rentalAmount || 0, shipping = edit.shippingAmount || 0, depositAmount = edit.depositAmount || 0, penalty = edit.penaltyAmount || 0;
  const rows: FinanceTransaction[] = [
    ...(rental !== 0 ? [{ type: rental > 0 ? "income" as const : "expense" as const, category: rental > 0 ? "ค่าเช่า" : "คืนเงินค่าเช่า", amount: Math.abs(rental) }] : []),
    ...(shipping !== 0 ? [{ type: shipping > 0 ? "income" as const : "expense" as const, category: shipping > 0 ? "ค่าจัดส่ง" : "คืนค่าจัดส่ง", amount: Math.abs(shipping) }] : []),
  ].map(row => ({ _id: randomUUID(), ...row, date, note: `ส่วนต่างจากการแก้ไขคำขอ ${booking._id}`, createdAt: now, createdBy: by, createdByName: actor.name, bookingId: booking._id, source: "adjustment" }));
  if (rows.length) await transactions(db).insertMany(rows);
  const penaltyItems = edit.penaltyItems?.length ? edit.penaltyItems : penalty > 0 ? [{ amount: penalty, reason: edit.penaltyReason || "" }] : [];
  if (penaltyItems.length) await transactions(db).insertMany(penaltyItems.map(item => ({ _id: randomUUID(), type: "income" as const, category: "ค่าปรับ", amount: item.amount, date, note: `ค่าปรับจากการแก้ไขคำขอ ${booking._id}${item.reason ? ` · ${item.reason}` : ""}`, createdAt: now, createdBy: by, createdByName: actor.name, bookingId: booking._id, source: "adjustment" as const })));
  if (depositAmount !== 0) {
    const existing = await deposits(db).findOne({ _id: booking._id, status: "held" });
    if (existing && existing.amount + depositAmount >= 0) await deposits(db).updateOne({ _id: booking._id, status: "held" }, { $inc: { amount: depositAmount }, $set: { updatedAt: now } });
    else if (!existing && depositAmount > 0) await deposits(db).replaceOne({ _id: booking._id }, { bookingId: booking._id, customerName: booking.name || "", amount: depositAmount, status: "held", receivedAt: date, receivedBy: by, receivedByName: actor.name, updatedAt: now }, { upsert: true });
  }
  return { rental, shipping, deposit: depositAmount };
}
