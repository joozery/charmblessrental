import { Suspense } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import FinanceTransactions from "./finance-transactions";
import FinanceCategories from "./categories/finance-categories";
import { pageAdmin } from "@/lib/admin-auth";
import { database } from "@/lib/mongodb";
import { deposits, transactions, getFinanceCategories } from "@/lib/finance";
import type { BookingPenalty } from "@/lib/penalty";
import "./finance.css";

export const metadata = { title: "สรุปการเงิน | Charm Bless", robots: { index: false, follow: false } };

type Query = { from?: string | string[]; to?: string | string[]; page?: string | string[]; transactionType?: string | string[]; category?: string | string[] };
type Rental = { legacyId: string; customerName?: string; enteredAt?: Date | null; paidAt?: Date | null; legacyStatus?: string; rentalTotal?: number | null; deposit?: number | null; shipping?: number | null; total?: number | null; bankId?: string; slips?: string[] };
type CurrentBooking = { _id: string; name?: string; status: string; payment?: "unpaid" | "paid"; createdAt: Date; paidAt?: Date | null; estimatedTotal?: number | null; quote?: { rental?: number; deposit?: number; shipping?: number }; penalties?: BookingPenalty[] };
type Summary = { count: number; rentalTotal: number; deposit: number; shipping: number; total: number; pendingCount: number; pendingTotal: number };
type Trend = { _id: string; total: number; count: number };

const one = (value?: string | string[]) => Array.isArray(value) ? value[0] : value || "";
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T12:00:00Z`));
const amount = (value?: number | null) => `${(value || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 })} บาท`;
const dateLabel = (value?: Date | null) => value ? new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(value) : "—";
const bookingTotal = (row: CurrentBooking) => row.estimatedTotal ?? (row.quote?.rental || 0) + (row.quote?.deposit || 0) + (row.quote?.shipping || 0);
const dayLabel = (value: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
const monthLabel = (value: string) => new Intl.DateTimeFormat("th-TH", { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${value}-01T12:00:00Z`));

async function Finance({ searchParams }: { searchParams: Promise<Query> }) {
  await pageAdmin("finance");
  const query = await searchParams;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const defaultFrom = `${today.slice(0, 7)}-01`;
  const from = validDay(one(query.from)) ? one(query.from) : defaultFrom;
  const to = validDay(one(query.to)) ? one(query.to) : today;
  const reversed = from > to;
  const transactionType = ["income", "expense"].includes(one(query.transactionType)) ? one(query.transactionType) : "";
  const selectedCategory = one(query.category);
  const startDate = new Date(`${from}T00:00:00.000Z`);
  const endDate = new Date(`${nextDay(to)}T00:00:00.000Z`);
  const db = await database();
  const rentals = db.collection<Rental>("rentals"), bookings = db.collection<CurrentBooking>("bookingRequests");
  const pageSize = 30, requestedPage = Math.max(1, Number.parseInt(one(query.page), 10) || 1);
  const match = reversed ? { _id: { $exists: false } } : { enteredAt: { $gte: startDate, $lt: endDate } };
  const paidMatch = reversed ? { _id: { $exists: false } } : { paidAt: { $gte: startDate, $lt: endDate } };
  const transactionMatch: Record<string, unknown> = reversed ? { _id: { $exists: false } } : { date: { $gte: startDate, $lt: endDate } };
  if (transactionType) transactionMatch.type = transactionType;
  if (selectedCategory) transactionMatch.category = selectedCategory;
  const categoryRows = await getFinanceCategories(db);
  const [summaryResult, paidResult, trend, legacyPaidRows, legacyPendingRows, transactionCount, transactionSummary, transactionRows, currentRows] = await Promise.all([
    rentals.aggregate<Summary>([
      { $match: match },
      { $group: { _id: null, count: { $sum: 1 }, rentalTotal: { $sum: { $ifNull: ["$rentalTotal", 0] } }, deposit: { $sum: { $ifNull: ["$deposit", 0] } }, shipping: { $sum: { $ifNull: ["$shipping", 0] } }, total: { $sum: { $ifNull: ["$total", 0] } }, pendingCount: { $sum: { $cond: [{ $eq: ["$legacyStatus", "รอชำระเงิน"] }, 1, 0] } }, pendingTotal: { $sum: { $cond: [{ $eq: ["$legacyStatus", "รอชำระเงิน"] }, { $ifNull: ["$total", 0] }, 0] } } } },
      { $project: { _id: 0 } },
    ]).next(),
    rentals.aggregate<{ count: number; total: number }>([
      { $match: paidMatch },
      { $group: { _id: null, count: { $sum: 1 }, total: { $sum: { $ifNull: ["$total", 0] } } } },
      { $project: { _id: 0 } },
    ]).next(),
    rentals.aggregate<Trend>([
      { $match: match },
      { $group: { _id: { $dateToString: { format: (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000 <= 31 ? "%Y-%m-%d" : "%Y-%m", date: "$enteredAt", timezone: "UTC" } }, total: { $sum: { $ifNull: ["$total", 0] } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]).toArray(),
    rentals.find(paidMatch, { projection: { _id: 0, legacyId: 1, customerName: 1, paidAt: 1, legacyStatus: 1, total: 1, bankId: 1, slips: 1 } }).sort({ paidAt: -1 }).limit(8).toArray(),
    rentals.find({ ...match, legacyStatus: "รอชำระเงิน" }, { projection: { _id: 0, legacyId: 1, customerName: 1, enteredAt: 1, total: 1 } }).sort({ enteredAt: -1 }).limit(8).toArray(),
    transactions(db).countDocuments(transactionMatch),
    transactions(db).aggregate<{ _id: "income" | "expense"; total: number }>([
      { $match: { ...transactionMatch, voided: { $exists: false } } },
      { $group: { _id: "$type", total: { $sum: "$amount" } } },
    ]).toArray(),
    transactions(db).find(transactionMatch, { projection: { _id: 1, type: 1, category: 1, amount: 1, date: 1, note: 1, createdBy: 1, createdByName: 1, bookingId: 1, source: 1, attachments: 1, voided: 1 } }).sort({ date: -1, _id: -1 }).skip((requestedPage - 1) * pageSize).limit(pageSize).toArray(),
    bookings.find(reversed ? { _id: { $exists: false } } : { status: { $ne: "cancelled" }, $or: [{ createdAt: { $gte: startDate, $lt: endDate } }, { paidAt: { $gte: startDate, $lt: endDate } }, { "penalties.createdAt": { $gte: startDate, $lt: endDate } }] }, { projection: { _id: 1, name: 1, status: 1, payment: 1, createdAt: 1, paidAt: 1, estimatedTotal: 1, quote: 1, penalties: 1 } }).toArray(),
  ]);
  const transactionPageCount = Math.max(1, Math.ceil(transactionCount / pageSize));
  const transactionPage = Math.min(requestedPage, transactionPageCount);
  const transactionTotals = { income: transactionSummary.find(row => row._id === "income")?.total || 0, expense: transactionSummary.find(row => row._id === "expense")?.total || 0 };
  const currentInPeriod = currentRows.filter(row => row.createdAt >= startDate && row.createdAt < endDate);
  const currentPaidRows = currentRows.filter(row => row.payment === "paid" && row.paidAt && row.paidAt >= startDate && row.paidAt < endDate);
  const currentPendingRows = currentInPeriod.filter(row => row.payment !== "paid");
  const penaltyRows = currentRows.flatMap(row => (row.penalties || []).map(item => ({ ...item, bookingId: row._id, customerName: row.name || "ไม่ระบุชื่อลูกค้า" }))).filter(item => { const date = new Date(item.createdAt); return !reversed && date >= startDate && date < endDate; }).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const penaltyTotal = penaltyRows.reduce((sum, row) => sum + row.amount, 0);
  const currentSummary = currentInPeriod.reduce((sum, row) => ({ count: sum.count + 1, rentalTotal: sum.rentalTotal + (row.quote?.rental || 0), deposit: sum.deposit + (row.quote?.deposit || 0), shipping: sum.shipping + (row.quote?.shipping || 0), total: sum.total + bookingTotal(row), pendingCount: sum.pendingCount + (row.payment !== "paid" ? 1 : 0), pendingTotal: sum.pendingTotal + (row.payment !== "paid" ? bookingTotal(row) : 0) }), { count: 0, rentalTotal: 0, deposit: 0, shipping: 0, total: 0, pendingCount: 0, pendingTotal: 0 });
  const paidRows = [...legacyPaidRows.map(row => ({ id: row.legacyId, name: row.customerName, date: row.paidAt, total: row.total })), ...currentPaidRows.map(row => ({ id: row._id, name: row.name, date: row.paidAt, total: bookingTotal(row) }))].sort((a, b) => (b.date?.getTime() || 0) - (a.date?.getTime() || 0)).slice(0, 8);
  const pendingRows = [...legacyPendingRows.map(row => ({ id: row.legacyId, name: row.customerName, date: row.enteredAt, total: row.total })), ...currentPendingRows.map(row => ({ id: row._id, name: row.name, date: row.createdAt, total: bookingTotal(row) }))].sort((a, b) => (b.date?.getTime() || 0) - (a.date?.getTime() || 0)).slice(0, 8);
  const [heldDeposits, depositPeriod] = await Promise.all([
    deposits(db).find({ status: "held" }, { projection: { _id: 1, customerName: 1, amount: 1, receivedAt: 1 } }).sort({ receivedAt: 1 }).toArray(),
    reversed ? Promise.resolve(null) : deposits(db).aggregate<{ received: number; refunded: number; deducted: number }>([
      { $match: { status: { $ne: "void" } } },
      { $group: { _id: null, received: { $sum: { $cond: [{ $and: [{ $gte: ["$receivedAt", startDate] }, { $lt: ["$receivedAt", endDate] }] }, "$amount", 0] } }, refunded: { $sum: { $cond: [{ $and: [{ $gte: ["$refund.date", startDate] }, { $lt: ["$refund.date", endDate] }] }, "$refund.amount", 0] } }, deducted: { $sum: { $cond: [{ $and: [{ $gte: ["$refund.date", startDate] }, { $lt: ["$refund.date", endDate] }] }, "$refund.deducted", 0] } } } },
    ]).next(),
  ]);
  const heldTotal = heldDeposits.reduce((sum, row) => sum + row.amount, 0);
  const legacySummary = summaryResult || { count: 0, rentalTotal: 0, deposit: 0, shipping: 0, total: 0, pendingCount: 0, pendingTotal: 0 };
  const summary = { count: legacySummary.count + currentSummary.count, rentalTotal: legacySummary.rentalTotal + currentSummary.rentalTotal, deposit: legacySummary.deposit + currentSummary.deposit, shipping: legacySummary.shipping + currentSummary.shipping, total: legacySummary.total + currentSummary.total, pendingCount: legacySummary.pendingCount + currentSummary.pendingCount, pendingTotal: legacySummary.pendingTotal + currentSummary.pendingTotal };
  const paid = { count: (paidResult?.count || 0) + currentPaidRows.length, total: (paidResult?.total || 0) + currentPaidRows.reduce((sum, row) => sum + bookingTotal(row), 0) };
  const maxTrend = Math.max(1, ...trend.map(row => row.total));
  const isDaily = (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000 <= 31;
  const breakdown = [
    { label: "ค่าเช่า", value: summary.rentalTotal, className: "is-rental", color: "#97718b" },
    { label: "เงินมัดจำ", value: summary.deposit, className: "is-deposit", color: "#d29b55" },
    { label: "ค่าจัดส่ง", value: summary.shipping, className: "is-shipping", color: "#5e9aba" },
  ];
  const breakdownTotal = breakdown.reduce((total, item) => total + Math.max(0, item.value || 0), 0);
  let pieOffset = 0;
  const pieSlices = breakdown.map(item => {
    const share = breakdownTotal ? Math.max(0, item.value || 0) / breakdownTotal * 100 : 0;
    const slice = { ...item, share, start: pieOffset, end: pieOffset + share };
    pieOffset += share;
    return slice;
  });
  const pieBackground = breakdownTotal
    ? `conic-gradient(${pieSlices.map(slice => `${slice.color} ${slice.start}% ${slice.end}%`).join(", ")})`
    : "conic-gradient(#e8ebef 0 100%)";

  return <main className="admin-main finance-page">
    <header className="finance-header"><div><span className="finance-eyebrow">FINANCIAL OVERVIEW</span><h1>สรุปการเงิน</h1><p>ภาพรวมยอดเช่า ยอดที่มีบันทึกชำระ และเงินมัดจำจากประวัติการเช่า</p></div></header>
    {reversed && <p className="finance-error" role="alert">ช่วงวันที่ไม่ถูกต้อง กรุณาเลือกวันเริ่มต้นก่อนวันสิ้นสุด</p>}
    <div className="finance-period-label"><Icon name="calendar" />ช่วงวันที่ {dateLabel(startDate)} – {dateLabel(new Date(`${to}T12:00:00.000Z`))}<span>อิงวันที่ลงข้อมูล</span></div>
    <section className="finance-metrics" aria-label="ตัวเลขสรุปการเงิน">
      <article className="is-total"><span className="finance-metric-icon"><Icon name="payment" /></span><div><span>ยอดรวมตามรายการเช่า</span><strong>{amount(summary.total)}</strong><small>{summary.count.toLocaleString("th-TH")} รายการที่ลงข้อมูลในช่วงนี้</small></div></article>
      <article className="is-paid"><span className="finance-metric-icon"><Icon name="check" /></span><div><span>ยอดที่มีวันที่ชำระบันทึก</span><strong>{amount(paid.total)}</strong><small>{paid.count.toLocaleString("th-TH")} รายการ · กรองตามวันที่ชำระ</small></div></article>
      <article className="is-pending"><span className="finance-metric-icon"><Icon name="calendar" /></span><div><span>สถานะรอชำระเงิน</span><strong>{amount(summary.pendingTotal)}</strong><small>{summary.pendingCount.toLocaleString("th-TH")} รายการ · กรองตามวันที่ลงข้อมูล</small></div></article>
    </section>
    <section className="finance-panel finance-penalties" aria-labelledby="finance-penalties-title"><div className="finance-panel-head"><div><span className="finance-eyebrow">RECORDED PENALTIES</span><h2 id="finance-penalties-title">ค่าปรับที่บันทึกหลังรับคืน</h2></div><strong className="finance-penalty-total">{amount(penaltyTotal)}</strong></div>{penaltyRows.length ? <div className="finance-list">{penaltyRows.map(row => <article key={row.id}><div><strong>{row.bookingId} · {row.customerName}</strong><span>{row.reason}</span></div><strong>{amount(row.amount)}</strong></article>)}</div> : <p className="finance-empty">ยังไม่มีค่าปรับที่บันทึกในช่วงนี้</p>}<p className="finance-panel-note">ยอดนี้เป็นค่าปรับที่บันทึกไว้ในบิลเดิม ยังไม่ถือว่าเป็นยอดโอนหรือรายรับที่ได้รับจริง</p></section>
    <FinanceTransactions categories={{ income: categoryRows.filter(row => row.type === "income").map(row => row.label), expense: categoryRows.filter(row => row.type === "expense").map(row => row.label) }} manageCategories={categoryRows} initial={transactionRows.map(({ voided, ...row }) => ({ ...row, _id: String(row._id), date: row.date.toISOString(), note: row.note || "", attachments: row.attachments || [], ...(voided ? { voided: { reason: voided.reason, byName: voided.byName, at: voided.at.toISOString() } } : {}) }))} today={today} totals={transactionTotals} total={transactionCount} page={transactionPage} pageCount={transactionPageCount} from={from} to={to} transactionType={transactionType} category={selectedCategory} />
    <section className="finance-panel finance-deposits" aria-labelledby="finance-deposits-title">
      <div className="finance-panel-head"><div><span className="finance-eyebrow">SECURITY DEPOSITS</span><h2 id="finance-deposits-title">เงินมัดจำชุด</h2></div><span className="finance-panel-caption">แยกจากรายรับ</span></div>
      <div className="finance-ledger-totals"><article><span>ถืออยู่ตอนนี้ (ต้องคืนลูกค้า)</span><strong>{amount(heldTotal)}</strong></article><article><span>รับเงินมัดจำในช่วงนี้</span><strong className="is-income">{amount(depositPeriod?.received)}</strong></article><article><span>คืนแล้ว / หักไว้ในช่วงนี้</span><strong>{amount(depositPeriod?.refunded)} <small>/ {amount(depositPeriod?.deducted)}</small></strong></article></div>
      {heldDeposits.length ? <div className="finance-list">{heldDeposits.slice(0, 12).map(row => <article key={row._id}><div><strong><Link href={`/admin/bookings?id=${encodeURIComponent(row._id)}`}>{row._id}</Link></strong><span>{row.customerName || "ไม่ระบุชื่อลูกค้า"} · รับเมื่อ {dateLabel(row.receivedAt)}</span></div><strong>{amount(row.amount)}</strong></article>)}</div> : <p className="finance-empty">ไม่มีเงินมัดจำที่รอคืน</p>}
      <p className="finance-panel-note">เงินมัดจำบันทึกอัตโนมัติเมื่อยืนยันชำระในหน้าคำขอจอง และคืนได้หลังรับคืนสินค้า ยอดที่หักไว้จะลงเป็นรายรับหมวด “ค่าปรับ”{heldDeposits.length > 12 ? ` · แสดง 12 จาก ${heldDeposits.length.toLocaleString("th-TH")} รายการ` : ""}</p>
    </section>
    <div className="finance-main-grid">
      <section className="finance-panel finance-trend"><div className="finance-panel-head"><div><span className="finance-eyebrow">RENTAL VALUE</span><h2>ยอดรวมรายการเช่าตามช่วงเวลา</h2></div><span className="finance-panel-caption">{isDaily ? "รายวัน" : "รายเดือน"}</span></div>{trend.length ? <div className="finance-chart" role="img" aria-label="กราฟยอดรวมรายการเช่า"><div className="finance-chart-y"><span>{amount(maxTrend)}</span><span>{amount(maxTrend / 2)}</span><span>0 บาท</span></div><div className="finance-chart-bars">{trend.map(row => <div className="finance-chart-column" key={row._id} title={`${isDaily ? dayLabel(row._id) : monthLabel(row._id)} · ${amount(row.total)} · ${row.count} รายการ`}><div className="finance-chart-track"><span style={{ height: `${Math.max(3, row.total / maxTrend * 100)}%` }} /></div><small>{isDaily ? dayLabel(row._id) : monthLabel(row._id)}</small></div>)}</div></div> : <p className="finance-empty">ไม่มีรายการเช่าในช่วงวันที่นี้</p>}<p className="finance-panel-note">เป็นยอดตามข้อมูลที่ลงรายการ ไม่ใช่กำไรสุทธิ และรวมเงินมัดจำกับค่าจัดส่งไว้ด้วย</p></section>
      <section className="finance-panel finance-breakdown"><div className="finance-panel-head"><div><span className="finance-eyebrow">AMOUNT BREAKDOWN</span><h2>ส่วนประกอบยอดรวม</h2></div></div><div className="finance-breakdown-content"><div className="finance-pie" role="img" aria-label={`สัดส่วนยอดรวมองค์ประกอบ: ${pieSlices.map(slice => `${slice.label} ${slice.share.toFixed(1)} เปอร์เซ็นต์`).join(", ")}`} style={{ background: pieBackground }} /><div className="finance-breakdown-legend">{pieSlices.map(slice => <div className="finance-breakdown-row" key={slice.className}><span><i className={slice.className} />{slice.label}</span><strong>{slice.share.toFixed(1)}%<small>{amount(slice.value)}</small></strong></div>)}</div></div><div className="finance-breakdown-total"><span>รวมทั้งหมด</span><strong>{amount(summary.total)}</strong></div><p className="finance-panel-note">เงินมัดจำแยกจากรายได้ค่าเช่า เนื่องจากอาจต้องคืนให้ลูกค้าหลังจบการเช่า</p></section>
    </div>
    <div className="finance-tables-grid">
      <section className="finance-panel finance-list-panel"><div className="finance-panel-head"><div><span className="finance-eyebrow">PAYMENTS RECORDED</span><h2>รายการที่มีวันที่ชำระในช่วงนี้</h2></div><span className="finance-list-count">{paid.count.toLocaleString("th-TH")}</span></div>{paidRows.length ? <div className="finance-list">{paidRows.map(row => <article key={row.id}><div><strong>{row.id}</strong><span>{row.name || "ไม่ระบุชื่อลูกค้า"} · {dateLabel(row.date)}</span></div><strong>{amount(row.total)}</strong></article>)}</div> : <p className="finance-empty">ไม่มีวันที่ชำระที่บันทึกในช่วงนี้</p>}<Link className="finance-list-link" href={`/admin/rentals?from=${from}&to=${to}`}>ดูประวัติการเช่า<Icon name="arrowRight" /></Link></section>
      <section className="finance-panel finance-list-panel"><div className="finance-panel-head"><div><span className="finance-eyebrow">PAYMENT FOLLOW-UP</span><h2>รายการสถานะรอชำระเงิน</h2></div><span className="finance-list-count is-warning">{summary.pendingCount.toLocaleString("th-TH")}</span></div>{pendingRows.length ? <div className="finance-list">{pendingRows.map(row => <article key={row.id}><div><strong>{row.id}</strong><span>{row.name || "ไม่ระบุชื่อลูกค้า"} · {dateLabel(row.date)}</span></div><strong>{amount(row.total)}</strong></article>)}</div> : <p className="finance-empty">ไม่มีรายการสถานะรอชำระในช่วงนี้</p>}<Link className="finance-list-link" href={`/admin/rentals?status=${encodeURIComponent("รอชำระเงิน")}&from=${from}&to=${to}`}>ดูรายการรอชำระทั้งหมด<Icon name="arrowRight" /></Link></section>
    </div>
    <p className="finance-source-note">ข้อมูลจากแท็บ “ข้อมูลการเช่า” · ยอดชำระคำนวณจากรายการที่มีวันที่ชำระบันทึกไว้ โดยไม่มีข้อมูลค่าใช้จ่ายและการคืนเงินมัดจำครบถ้วน จึงไม่แสดงกำไรสุทธิหรือยอดเงินสดคงเหลือ</p>
  </main>;
}

function nextDay(day: string) { const date = new Date(`${day}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + 1); return date.toISOString().slice(0, 10); }

export default function Page({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<main className="admin-loading" role="status">กำลังโหลดสรุปการเงิน…</main>}><Finance searchParams={searchParams} /></Suspense>;
}
