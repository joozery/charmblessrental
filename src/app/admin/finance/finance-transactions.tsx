"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { Dialog } from "radix-ui";
import FinanceCategories from "./categories/finance-categories";

type Transaction = { _id: string; type: "income" | "expense"; category: string; amount: number; date: string; note: string; createdBy?: string; createdByName?: string; bookingId?: string; attachments?: string[]; source?: "manual" | "booking" | "deposit" | "extension" | "late" | "adjustment"; voided?: { reason: string; byName: string; at: string } };
const sourceLabel = { manual: "บันทึกเอง", booking: "จากการยืนยันชำระ", deposit: "หักจากเงินมัดจำ", extension: "จากค่าเช่าต่อ", late: "จากค่าปรับคืนช้า", adjustment: "จากการแก้ไขการจอง" };
const money = (value: number) => `${value.toLocaleString("th-TH", { maximumFractionDigits: 2 })} บาท`;
const dateLabel = (value: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value));

async function prepareEvidenceImage(file: File) {
  const source = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => { const value = new Image(); value.onload = () => resolve(value); value.onerror = () => reject(new Error("ไม่สามารถอ่านรูปนี้ได้")); value.src = source; });
    const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d"); if (!context) throw new Error("ไม่สามารถเตรียมรูปได้");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", .86));
    if (!blob) throw new Error("ไม่สามารถแปลงรูปเป็น WebP ได้");
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "evidence"}.webp`, { type: "image/webp" });
  } finally { URL.revokeObjectURL(source); }
}

export default function FinanceTransactions({ categories, manageCategories, initial, today, totals: initialTotals, total, page, pageCount, from, to, transactionType, category: selectedCategory }: { categories: { income: string[]; expense: string[] }; manageCategories: { _id: string; type: "income" | "expense"; label: string; active: boolean }[]; initial: Transaction[]; today: string; totals: { income: number; expense: number }; total: number; page: number; pageCount: number; from: string; to: string; transactionType: string; category: string }) {
  const [transactions, setTransactions] = useState(initial);
  const [totals, setTotals] = useState(initialTotals);
  const [type, setType] = useState<"income" | "expense">("income");
  const [category, setCategory] = useState(categories.income[0]);
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [bookingId, setBookingId] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<{ id: string; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const urls = images.map(file => URL.createObjectURL(file));
    setImagePreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [images]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError("");
    try {
      const prepared = await Promise.all(images.map(prepareEvidenceImage));
      const payload = new FormData(); payload.set("type", type); payload.set("category", category); payload.set("date", date); payload.set("amount", amount); payload.set("note", note); if (bookingId.trim()) payload.set("bookingId", bookingId.trim()); prepared.forEach(file => payload.append("image", file));
      const response = await fetch("/api/admin/finance", { method: "POST", body: payload });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกรายการไม่สำเร็จ");
      const transaction = data.transaction as Transaction;
      setTransactions(rows => [transaction, ...rows]); setTotals(current => ({ ...current, [transaction.type]: current[transaction.type] + transaction.amount })); setAmount(""); setNote(""); setBookingId(""); setImages([]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกรายการไม่สำเร็จ กรุณาลองอีกครั้ง"); }
    finally { setSaving(false); }
  }
  async function voidRow() {
    if (!voiding?.reason.trim()) return;
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/admin/finance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "void", id: voiding.id, reason: voiding.reason }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ยกเลิกรายการไม่สำเร็จ");
      setTransactions(rows => rows.map(row => row._id === voiding.id ? { ...row, voided: data.voided } : row)); setVoiding(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ยกเลิกรายการไม่สำเร็จ"); }
    finally { setSaving(false); }
  }

  return <section className="finance-panel finance-ledger" aria-labelledby="finance-ledger-title">
    <div className="finance-panel-head"><div><span className="finance-eyebrow">CASH FLOW LEDGER</span><h2 id="finance-ledger-title">บันทึกรายรับ–รายจ่าย</h2></div><span className="finance-panel-caption">ช่วงที่เลือก</span></div>
    <form className="finance-ledger-filters" action="/admin/finance" method="get">
      <label>ตั้งแต่<input type="date" name="from" defaultValue={from} required /></label><span className="finance-filter-separator">ถึง</span><label>วันที่<input type="date" name="to" defaultValue={to} required /></label>
      <label>ประเภท<select name="transactionType" defaultValue={transactionType}><option value="">ทั้งหมด</option><option value="income">รายรับ</option><option value="expense">รายจ่าย</option></select></label>
      <label>หมวดหมู่<select name="category" defaultValue={selectedCategory}><option value="">ทั้งหมด</option>{[...categories.income, ...categories.expense].filter((item, index, list) => list.indexOf(item) === index).map(item => <option key={item}>{item}</option>)}</select></label>
      <button type="submit">กรองรายการ</button><Link href={`/admin/finance?from=${from}&to=${to}`}>ล้างตัวกรอง</Link><FinanceCategories initialCategories={manageCategories} />
    </form>
    <div className="finance-ledger-totals"><article><span>รายรับที่บันทึก</span><strong className="is-income">{money(totals.income)}</strong></article><article><span>รายจ่ายที่บันทึก</span><strong className="is-expense">{money(totals.expense)}</strong></article><article><span>สุทธิ</span><strong>{money(totals.income - totals.expense)}</strong></article></div>
    <form className="finance-entry-form" onSubmit={submit}>
      <label>ประเภทรายการ<select value={type} onChange={event => { const next = event.target.value as "income" | "expense"; setType(next); setCategory(categories[next][0]); }}><option value="income">รายรับ</option><option value="expense">รายจ่าย</option></select></label>
      <label>หมวดหมู่<select value={category} onChange={event => setCategory(event.target.value)}>{categories[type].map(item => <option key={item}>{item}</option>)}</select></label>
      <label>วันที่<input type="date" value={date} onChange={event => setDate(event.target.value)} required /></label>
      <label>จำนวนเงิน (บาท)<input type="number" min="0.01" max="1000000000" step="0.01" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" required /></label>
      <label>เลขที่คำขอ (ถ้ามี)<input value={bookingId} onChange={event => setBookingId(event.target.value)} maxLength={100} placeholder="BR-…" /></label>
      <label className="finance-entry-note">หมายเหตุ<input value={note} onChange={event => setNote(event.target.value)} maxLength={300} placeholder="รายละเอียดเพิ่มเติม (ถ้ามี)" /></label>
      <label className="finance-entry-images">รูปหลักฐาน<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={saving || images.length >= 3} onChange={event => { const selected = Array.from(event.target.files || []).slice(0, 3 - images.length); setImages(current => [...current, ...selected]); event.currentTarget.value = ""; }} /><small>{images.length ? `เลือกแล้ว ${images.length}/3 รูป · ระบบแปลงเป็น WebP อัตโนมัติ` : "สูงสุด 3 รูป · ไม่เกิน 5 MB/รูป"}</small></label>
      <button type="submit" disabled={saving}><Icon name="plus" />{saving ? "กำลังบันทึก…" : "เพิ่มรายการ"}</button>
    </form>
    {imagePreviews.length > 0 && <div className="finance-evidence-thumbs finance-entry-image-previews" aria-label="ตัวอย่างรูปหลักฐานที่เลือก">{imagePreviews.map((url, index) => <span key={url}><button type="button" onClick={() => setPreview(url)} aria-label={`ดูรูปที่เลือก ${index + 1}`}><img src={url} alt={`รูปที่เลือก ${index + 1}`} /></button><button type="button" onClick={() => setImages(current => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`ลบรูปที่เลือก ${index + 1}`}>×</button></span>)}</div>}
    {error && <p className="finance-error" role="alert">{error}</p>}
    <div className="finance-ledger-list-head"><h3>รายการในช่วงวันที่นี้</h3><span>{total.toLocaleString("th-TH")} รายการ · หน้า {page}/{pageCount}</span></div>
    {transactions.length ? <div className="finance-ledger-table-wrap"><table className="finance-ledger-table"><thead><tr><th>วันที่</th><th>ประเภท</th><th>หมวดหมู่</th><th>หมายเหตุ</th><th>จำนวนเงิน</th><th><span className="admin-sr-only">จัดการ</span></th></tr></thead><tbody>{transactions.map(row => <tr key={row._id} className={row.voided ? "is-void" : undefined}><td>{dateLabel(row.date)}</td><td><span className={`finance-ledger-badge ${row.type === "income" ? "is-income" : "is-expense"}`}>{row.type === "income" ? "รายรับ" : "รายจ่าย"}</span></td><td>{row.category}</td><td>{row.note || "—"}{row.bookingId && <> · <Link href={`/admin/bookings?id=${encodeURIComponent(row.bookingId)}`}>{row.bookingId}</Link></>}<span className="finance-ledger-meta">{sourceLabel[row.source || "manual"]} · {row.createdByName || row.createdBy || "—"}{row.voided && ` · ยกเลิกโดย ${row.voided.byName}: ${row.voided.reason}`}</span>{row.attachments?.length ? <div className="finance-evidence-thumbs">{row.attachments.map((url, index) => <button type="button" key={url} onClick={() => setPreview(url)} aria-label={`ดูรูปหลักฐานที่ ${index + 1}`}><img src={url} alt={`หลักฐานที่ ${index + 1}`} /></button>)}</div> : null}</td><td className={`is-${row.type}`}>{row.type === "income" ? "+" : "−"}{money(row.amount)}</td><td className="finance-ledger-actions">{!row.voided && (row.source || "manual") === "manual" && (voiding?.id === row._id ? <span className="finance-void-form"><input autoFocus value={voiding.reason} maxLength={300} placeholder="เหตุผลที่ยกเลิก" onChange={event => setVoiding({ id: row._id, reason: event.target.value })} /><button type="button" disabled={saving || !voiding.reason.trim()} onClick={voidRow}>ยืนยัน</button><button type="button" disabled={saving} onClick={() => setVoiding(null)}>ปิด</button></span> : <button type="button" onClick={() => setVoiding({ id: row._id, reason: "" })}>ยกเลิกรายการ</button>)}</td></tr>)}</tbody></table></div> : <p className="finance-empty">ยังไม่มีรายการรายรับหรือรายจ่ายในช่วงนี้</p>}
    {pageCount > 1 && <nav className="finance-pagination" aria-label="เปลี่ยนหน้ารายการธุรกรรม">{page > 1 && <Link href={`/admin/finance?from=${from}&to=${to}&transactionType=${transactionType}&category=${encodeURIComponent(selectedCategory)}&page=${page - 1}`}>ก่อนหน้า</Link>}<span>หน้า {page} / {pageCount}</span>{page < pageCount && <Link href={`/admin/finance?from=${from}&to=${to}&transactionType=${transactionType}&category=${encodeURIComponent(selectedCategory)}&page=${page + 1}`}>ถัดไป</Link>}</nav>}
    <p className="finance-panel-note">รายรับค่าเช่าและค่าส่งของคำขอจองจะลงให้อัตโนมัติเมื่อยืนยันชำระ เงินมัดจำไม่อยู่ในบัญชีนี้ รายการที่ยกเลิกยังแสดงไว้แต่ไม่นับยอด และไม่สามารถลบได้</p>
    <Dialog.Root open={!!preview} onOpenChange={open => { if (!open) setPreview(null); }}><Dialog.Portal><Dialog.Overlay className="admin-dialog-overlay" /><Dialog.Content className="admin-dialog finance-evidence-dialog"><Dialog.Title>รูปหลักฐาน</Dialog.Title><Dialog.Description>แสดงภายในหน้านี้</Dialog.Description>{preview && <img src={preview} alt="รูปหลักฐานรายการการเงิน" /> }<Dialog.Close className="admin-dialog-close" aria-label="ปิดรูปหลักฐาน"><Icon name="close" /></Dialog.Close></Dialog.Content></Dialog.Portal></Dialog.Root>
  </section>;
}
