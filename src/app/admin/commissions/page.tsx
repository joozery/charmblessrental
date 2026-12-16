import { Suspense } from "react";
import { Icon } from "@/components/ui/icon";
import { pageAdmin } from "@/lib/admin-auth";
import type { AdminAccount } from "@/lib/admin-accounts";
import type { Adjustment } from "@/lib/adjustment";
import { backfillBillOwners, type BillOwner } from "@/lib/bill-owner";
import { activeExtensions, type Extension } from "@/lib/extension";
import { database } from "@/lib/mongodb";
import CommissionTable, { type CommissionRow } from "./commission-table";
import "./commissions.css";

export const metadata = { title: "สรุปบิลตามแอดมิน | Charm Bless", robots: { index: false, follow: false } };

type Query = { from?: string | string[]; to?: string | string[]; month?: string | string[]; tab?: string | string[] };
type BookingDoc = { _id: string; name?: string; status: string; payment?: "unpaid" | "paid"; paidAt?: Date | null; createdAt: Date; billOwner?: BillOwner; extensions?: Extension[]; adjustments?: Adjustment[]; quote?: { rental?: number; deposit?: number; shipping?: number; discountAmount?: number; updatedAt?: Date } };
type CommissionData = { bookings: BookingDoc[]; admins: AdminAccount[] };
const commissionCache = new Map<string, { at: number; data: CommissionData }>();
const commissionRuns = new Map<string, Promise<CommissionData>>();
const one = (value?: string | string[]) => Array.isArray(value) ? value[0] : value || "";
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T12:00:00Z`).toISOString().slice(0, 10) === day;
const shiftDay = (day: string, by: number) => { const date = new Date(`${day}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + by); return date.toISOString().slice(0, 10); };
const shiftMonth = (month: string, by: number) => { const date = new Date(`${month}-01T12:00:00Z`); date.setUTCMonth(date.getUTCMonth() + by); return date.toISOString().slice(0, 7); };
const lastOfMonth = (month: string) => shiftDay(`${shiftMonth(month, 1)}-01`, -1);
const dayLabel = (day: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

async function loadCommissionData(db: Awaited<ReturnType<typeof database>>, key: string, filter: Record<string, unknown>, open: boolean) {
  const now = Date.now();
  const cached = commissionCache.get(key);
  if (cached && now - cached.at < 5000) return cached.data;
  const running = commissionRuns.get(key);
  if (running) return running;
  const run = Promise.all([
    db.collection<BookingDoc>("bookingRequests").find(filter, { projection: { _id: 1, name: 1, status: 1, payment: 1, paidAt: 1, createdAt: 1, billOwner: 1, extensions: 1, adjustments: 1, quote: 1 } }).sort(open ? { createdAt: -1 } : { paidAt: -1 }).toArray(),
    db.collection<AdminAccount>("admins").find({}, { projection: { _id: 1, name: 1, active: 1 } }).sort({ name: 1 }).toArray(),
  ]).then(([bookings, admins]) => ({ bookings, admins }));
  commissionRuns.set(key, run);
  try {
    const data = await run;
    commissionCache.set(key, { at: Date.now(), data });
    return data;
  } finally {
    commissionRuns.delete(key);
  }
}

async function Commissions({ searchParams }: { searchParams: Promise<Query> }) {
  const admin = await pageAdmin("finance");
  const query = await searchParams;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()), thisMonth = today.slice(0, 7);
  // Paid bills in a date range (by payment day); an old ?month= link still opens that whole month.
  const month = /^\d{4}-\d{2}$/.test(one(query.month)) ? one(query.month) : "";
  let from = validDay(one(query.from)) ? one(query.from) : month ? `${month}-01` : `${thisMonth}-01`;
  let to = validDay(one(query.to)) ? one(query.to) : month ? lastOfMonth(month) : today;
  if (from > to) [from, to] = [to, from];
  const open = one(query.tab) === "open";
  const db = await database();
  await backfillBillOwners(db);
  // Paid bills count in the month they were paid; open bills are every priced bill still waiting for payment.
  const filter = open
    ? { status: { $ne: "cancelled" }, payment: { $ne: "paid" as const }, quote: { $exists: true } }
    : { status: { $ne: "cancelled" }, payment: "paid" as const, paidAt: { $gte: new Date(`${from}T00:00:00Z`), $lt: new Date(`${shiftDay(to, 1)}T00:00:00Z`) } };
  const { bookings, admins } = await loadCommissionData(db, `${open ? "open" : "paid"}:${from}:${to}`, filter, open);
  const rows: CommissionRow[] = bookings.map(row => {
    // Rent the bill earned: the quoted rent after discount, plus paid extensions and fines, plus settled edit differences.
    const paidExtensions = activeExtensions(row.extensions).filter(item => item.status === "paid");
    const extras = paidExtensions.reduce((sum, item) => sum + item.amount - (item.replacementAmount || 0) - (item.additionAmount || 0), 0);
    const replacement = paidExtensions.reduce((sum, item) => sum + (item.replacementAmount || 0), 0) + (row.adjustments || []).filter(item => item.status === "paid" || item.status === "refunded").reduce((sum, item) => sum + (item.replacementAmount || 0), 0);
    const addition = paidExtensions.reduce((sum, item) => sum + (item.additionAmount || 0), 0) + (row.adjustments || []).filter(item => item.status === "paid" || item.status === "refunded").reduce((sum, item) => sum + (item.additionAmount || 0), 0);
    const adjusted = (row.adjustments || []).filter(item => item.status === "paid" || item.status === "refunded").reduce((sum, item) => sum + item.amount - (item.replacementAmount || 0) - (item.additionAmount || 0), 0);
    const rental = row.quote?.rental || 0;
    return {
      id: row._id, customer: row.name || "", day: (row.paidAt || row.quote?.updatedAt || row.createdAt).toISOString(), paid: row.payment === "paid",
      ownerId: row.billOwner?.adminId || "", ownerName: row.billOwner?.name || "", reassignedBy: row.billOwner?.assignedByName || "",
      rental, discount: row.quote?.discountAmount || 0, extras, replacement, addition, adjusted, shipping: row.quote?.shipping || 0, deposit: row.quote?.deposit || 0, total: rental + extras + replacement + addition + adjusted,
    };
  });
  return <main className="admin-main commissions-page">
    <header className="commissions-header">
      <div><span className="commissions-eyebrow">ADMIN SALES</span><h1>สรุปบิลตามแอดมิน</h1><p>บิลของแต่ละแอดมินและยอดค่าเช่า ใช้คิดค่าคอมมิชชัน ผู้ทำบิลคือแอดมินที่บันทึกราคาในใบสรุปเป็นคนแรก หรือเปิดบิลจากหลังบ้าน</p></div>
      <nav className="commissions-tabs" aria-label="เลือกรายการ"><a href={`/admin/commissions?from=${from}&to=${to}`} className={open ? "" : "is-active"}>ชำระแล้ว</a><a href="/admin/commissions?tab=open" className={open ? "is-active" : ""}>ส่งบิลแล้ว รอชำระ</a></nav>
    </header>
    {!open && <section className="commissions-range" aria-label="เลือกช่วงวันที่ชำระ">
      <form action="/admin/commissions" method="get"><label>ตั้งแต่<input type="date" name="from" defaultValue={from} max={today} required /></label><span>ถึง</span><label>ถึงวันที่<input type="date" name="to" defaultValue={to} max={today} required /></label><button type="submit"><Icon name="calendar" />แสดง</button></form>
      <div className="commissions-presets">{[
        { label: "เดือนนี้", from: `${thisMonth}-01`, to: today },
        { label: "เดือนที่แล้ว", from: `${shiftMonth(thisMonth, -1)}-01`, to: lastOfMonth(shiftMonth(thisMonth, -1)) },
        { label: "7 วันล่าสุด", from: shiftDay(today, -6), to: today },
        { label: "30 วันล่าสุด", from: shiftDay(today, -29), to: today },
      ].map(preset => <a key={preset.label} href={`/admin/commissions?from=${preset.from}&to=${preset.to}`} className={preset.from === from && preset.to === to ? "is-active" : ""}>{preset.label}</a>)}</div>
      <small>วันที่ชำระ {dayLabel(from)} – {dayLabel(to)}</small>
    </section>}
    <CommissionTable key={open ? "open" : `${from}-${to}`} rows={rows} admins={admins.map(item => ({ id: String(item._id), name: item.name, active: item.active !== false }))} canAssign={admin.role === "owner"} fileName={open ? "บิลรอชำระ" : `บิลตามแอดมิน-${from}-ถึง-${to}`} open={open} />
  </main>;
}

export default function Page({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<main className="admin-loading" role="status">กำลังโหลดสรุปบิล…</main>}><Commissions searchParams={searchParams} /></Suspense>;
}
