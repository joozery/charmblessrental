"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment } from "react";
import { useEffect, useMemo, useState } from "react";
import QueueCalendar from "../bookings/queue-calendar";

export type ShipRow = {
  id: string; legacy?: boolean; name: string; phone: string; address: string; pickup: boolean; methodLabel: string;
  shipDay: string; start: string; returnDay: string; paidAt: string; identityPending: boolean; beforeShipmentPhotos: string[];
  items: { id: number; name: string; quantity?: number; sku: string; unitSku?: string; variantId?: string; image: string; note?: string; ready: boolean; state: string; previousCondition: "good" | "damaged" | "missing"; checkedForShipment: boolean }[];
};
export type ShipCounts = { all: number; late: number; today: number; tomorrow: number; later: number };
const carriers = ["ไปรษณีย์ไทย", "Flash Express", "Kerry Express", "J&T Express", "แมสเซนเจอร์", "Lalamove"];
const messengerCarrier = "แมสเซนเจอร์";
const photoLimit = 5 * 1024 * 1024;
const dayLabel = (day: string) => new Intl.DateTimeFormat("th-TH", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
const addDays = (day: string, by: number) => { const date = new Date(`${day}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + by); return date.toISOString().slice(0, 10); };
type Tab = "all" | "late" | "today" | "tomorrow" | "later";

export default function ShipBoard({ rows: initial, today, page, pageCount, total, counts, filters }: { rows: ShipRow[]; today: string; page: number; pageCount: number; total: number; counts: ShipCounts; filters: { query: string; shipDate: string; tab: string } }) {
  const router = useRouter();
  const [rows, setRows] = useState(initial), [query, setQuery] = useState(filters.query), [shipDate, setShipDate] = useState(filters.shipDate);
  const [tab, setTab] = useState<Tab>((filters.tab as Tab) || "all");
  const [form, setForm] = useState<{ id: string; carrier: string; trackingNumber: string; photos: string[] } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [done, setDone] = useState(""), [copied, setCopied] = useState(""), [preview, setPreview] = useState<{ urls: string[]; index: number } | null>(null);
  const checkedFromRows = (source: ShipRow[]) => Object.fromEntries(source.flatMap(row => row.items.map((item, index) => [`${row.id}:${index}`, item.checkedForShipment])));
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>(() => checkedFromRows(initial));
  const [calendar, setCalendar] = useState<{ id: number; label: string; unitSku?: string; variantId?: string; startMonth: string; bookingId: string } | null>(null);
  const openPreview = (urls: string[], index: number) => setPreview({ urls, index });
  const shiftPreview = (by: number) => setPreview(current => current && { ...current, index: (current.index + by + current.urls.length) % current.urls.length });
  // The board is refreshed by the server after navigation; keep the local form state while it is open.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setRows(initial); setCheckedItems(checkedFromRows(initial)); setQuery(filters.query); setShipDate(filters.shipDate); setTab((filters.tab as Tab) || "all"); }, [initial, filters.query, filters.shipDate, filters.tab]);
  async function toggleChecked(rowId: string, itemIndex: number, checked: boolean) {
    const key = `${rowId}:${itemIndex}`;
    const previous = !!checkedItems[key];
    setCheckedItems(current => ({ ...current, [key]: checked }));
    try {
      const response = await fetch("/api/admin/to-ship/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bookingId: rowId, itemIndex, checked }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "บันทึกสถานะเช็กสินค้าไม่สำเร็จ");
    } catch (cause) {
      setCheckedItems(current => ({ ...current, [key]: previous }));
      setError(cause instanceof Error ? cause.message : "บันทึกสถานะเช็กสินค้าไม่สำเร็จ");
    }
  }
  const tomorrow = addDays(today, 1);
  const bucket = (row: ShipRow): Exclude<Tab, "all"> => row.shipDay < today ? "late" : row.shipDay === today ? "today" : row.shipDay === tomorrow ? "tomorrow" : "later";
  const visible = useMemo(() => { const text = query.trim().toLowerCase(); return rows.filter(row => (tab === "all" || bucket(row) === tab) && (!shipDate || row.shipDay === shipDate) && (!text || `${row.id} ${row.name} ${row.phone} ${row.address} ${row.items.map(item => `${item.name} ${item.sku}`).join(" ")}`.toLowerCase().includes(text))); }, [rows, query, shipDate, tab]);
  const navigate = (nextPage = 1, nextQuery = query, nextDate = shipDate, nextTab = tab) => { const params = new URLSearchParams({ page: String(nextPage) }); if (nextQuery.trim()) params.set("q", nextQuery.trim()); if (nextDate) params.set("date", nextDate); if (nextTab !== "all") params.set("tab", nextTab); router.push(`/admin/to-ship?${params}`); };
  async function copyCustomer(row: ShipRow) { const value = [`ชื่อ: ${row.name}`, `เบอร์โทร: ${row.phone}`, ...(!row.pickup && row.address ? [`ที่อยู่: ${row.address}`] : [])].join("\n"); try { await navigator.clipboard.writeText(value); setCopied(row.id); window.setTimeout(() => setCopied(current => current === row.id ? "" : current), 1600); } catch { setError("คัดลอกข้อมูลไม่สำเร็จ กรุณาลองใหม่"); } }
  async function preparePhoto(file: File) {
    if (/^image\/(png|jpeg|webp)$/.test(file.type) && file.size <= photoLimit) return file;
    const source = URL.createObjectURL(file);
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => { const value = new Image(); value.onload = () => resolve(value); value.onerror = () => reject(new Error("ไม่สามารถอ่านไฟล์รูปนี้ได้ กรุณาใช้ PNG, JPG หรือ WebP")); value.src = source; });
      const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d"); if (!context) throw new Error("ไม่สามารถเตรียมไฟล์รูปได้"); context.drawImage(image, 0, 0, canvas.width, canvas.height);
      let quality = 0.85;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= photoLimit) return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`, { type: "image/jpeg" });
        quality -= 0.12;
      }
      throw new Error("ลดขนาดรูปให้ไม่เกิน 5 MB ไม่สำเร็จ");
    } finally { URL.revokeObjectURL(source); }
  }
  async function upload(file: File) { if (!form) return; const prepared = await preparePhoto(file); const data = new FormData(); data.set("bookingId", form.id); data.set("stage", "beforeShipment"); data.set("image", prepared); const response = await fetch("/api/admin/bookings/photos", { method: "POST", body: data }), result = await response.json(); if (!response.ok) throw new Error(result.error || "อัปโหลดรูปไม่สำเร็จ"); setForm(current => current && { ...current, photos: [...current.photos, result.photo.url] }); }
  async function uploadFiles(files: File[]) { for (const file of files) { try { await upload(file); } catch (cause) { setError(cause instanceof Error ? cause.message : "อัปโหลดรูปไม่สำเร็จ"); } } }
  async function removePhoto(url: string) { if (!form) return; const response = await fetch("/api/admin/bookings/photos", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bookingId: form.id, stage: "beforeShipment", url }) }); const result = await response.json(); if (!response.ok) throw new Error(result.error || "ลบรูปไม่สำเร็จ"); setForm(current => current && { ...current, photos: current.photos.filter(item => item !== url) }); setPreview(current => current && current.urls.includes(url) ? null : current); }
  async function ship(row: ShipRow) { if (!form || !form.photos.length || !row.pickup && !form.trackingNumber.trim()) return; setBusy(true); setError(""); setDone(""); try { const response = await fetch("/api/admin/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: row.id, action: "ship", carrier: row.pickup ? "" : form.carrier.trim(), trackingNumber: row.pickup ? "" : form.trackingNumber.trim() }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || "บันทึกการจัดส่งไม่สำเร็จ"); setRows(current => current.filter(item => item.id !== row.id)); setForm(null); setDone(`${row.id} ${row.pickup ? "ส่งมอบแล้ว" : "บันทึกการจัดส่งแล้ว"}${data.lineNotified ? " · แจ้งลูกค้าทาง LINE แล้ว" : ""}`); } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกการจัดส่งไม่สำเร็จ"); } finally { setBusy(false); } }
  const tabs: { key: Tab; label: string }[] = [{ key: "all", label: `ทั้งหมด (${counts.all})` }, { key: "late", label: `เลยกำหนด (${counts.late})` }, { key: "today", label: `วันนี้ (${counts.today})` }, { key: "tomorrow", label: `พรุ่งนี้ (${counts.tomorrow})` }, { key: "later", label: `วันถัดไป (${counts.later})` }];
  const formFor = (row: ShipRow) => form?.id === row.id ? <tr className="to-ship-form-row"><td colSpan={8}><div className="to-ship-form"><label>รูปก่อนจัดส่ง (ต้องมีอย่างน้อย 1 รูป)<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy || form.photos.length >= 5} onChange={event => { const files = Array.from(event.target.files || []).slice(0, 5 - form.photos.length); void uploadFiles(files); event.currentTarget.value = ""; }} /></label><div className="to-ship-photo-preview" aria-label="ตัวอย่างรูปก่อนจัดส่ง">{form.photos.map((url, index) => <span className="to-ship-photo-thumb" key={url}><button type="button" onClick={() => openPreview(form.photos, index)} aria-label={`ดูรูปก่อนจัดส่ง ${index + 1}`}><img src={url} alt={`รูปก่อนจัดส่ง ${index + 1}`} /></button><button type="button" className="to-ship-photo-remove" onClick={event => { event.stopPropagation(); void removePhoto(url).catch(cause => setError(cause instanceof Error ? cause.message : "ลบรูปไม่สำเร็จ")); }} aria-label={`ลบรูปก่อนจัดส่ง ${index + 1}`}>×</button></span>)}</div><small>{form.photos.length} รูป</small>{!row.pickup && <><label>ขนส่ง<select value={form.carrier} onChange={event => setForm({ ...form, carrier: event.target.value })}>{carriers.map(item => <option key={item}>{item}</option>)}</select></label><label>{form.carrier === messengerCarrier ? "ลิงก์จัดส่ง" : "เลขพัสดุ"}<input type={form.carrier === messengerCarrier ? "url" : "text"} maxLength={form.carrier === messengerCarrier ? 2000 : 60} value={form.trackingNumber} onChange={event => setForm({ ...form, trackingNumber: form.carrier === messengerCarrier ? event.target.value : event.target.value.toUpperCase() })} placeholder={form.carrier === messengerCarrier ? "https://..." : "เช่น TH0123456789"} /></label></>}<button type="button" className="to-ship-primary" disabled={busy || !form.photos.length || !row.pickup && !form.trackingNumber.trim()} onClick={() => void ship(row)}>{busy ? "กำลังบันทึก…" : row.pickup ? "ยืนยันส่งมอบที่ร้าน" : "บันทึกการจัดส่ง"}</button><button type="button" disabled={busy} onClick={() => setForm(null)}>ยกเลิก</button></div>{error && <p className="to-ship-error">{error}</p>}</td></tr> : null;
  return <>
    <div className="to-ship-toolbar"><label className="to-ship-search"><input value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => event.key === "Enter" && navigate(1, query)} placeholder="ค้นหาชื่อลูกค้า เบอร์โทร หรือเลขออเดอร์" /></label><label className="to-ship-date">วันที่ต้องส่ง<input type="date" value={shipDate} onChange={event => { setShipDate(event.target.value); navigate(1, query, event.target.value); }} /></label><button type="button" onClick={() => { setQuery(""); setShipDate(""); setTab("all"); navigate(1, "", "", "all"); }}>รีเซ็ต</button></div>
    <div className="to-ship-tabs" role="tablist">{tabs.map(item => <button type="button" key={item.key} role="tab" aria-selected={tab === item.key} onClick={() => { setTab(item.key); navigate(1, query, shipDate, item.key); }}>{item.label}</button>)}</div>
    {done && <p className="to-ship-done">✓ {done}</p>}{error && <p className="to-ship-error">{error}</p>}
    <div className="to-ship-table-wrap"><table className="to-ship-table"><thead><tr><th>วันที่ต้องส่ง</th><th>เลขออเดอร์</th><th>ลูกค้า</th><th>สินค้า</th><th>ที่อยู่จัดส่ง</th><th>ขนส่ง</th><th>สถานะ</th><th>จัดการ</th></tr></thead><tbody>{visible.map(row => { const kind = bucket(row); const imageUrls = row.items.map(item => item.image).filter((url): url is string => !!url); return <Fragment key={row.id}><tr className={`is-${kind}`}><td><strong>{row.pickup ? "รับที่ร้าน" : dayLabel(row.shipDay)}</strong><small>คืน {dayLabel(row.returnDay)}</small></td><td><Link href={`/admin/bookings?id=${encodeURIComponent(row.id)}`} className="to-ship-order">{row.id}</Link><small>ใช้งาน {dayLabel(row.start)}</small></td><td><strong>{row.name}</strong><a href={`tel:${row.phone.replace(/[^+\d]/g, "")}`}>{row.phone}</a><button type="button" className="to-ship-copy" onClick={() => void copyCustomer(row)}>{copied === row.id ? "คัดลอกแล้ว" : "คัดลอกข้อมูล"}</button></td><td><div className="to-ship-product-list">{row.items.map((item, index) => { const checkKey = `${row.id}:${index}`; const conditionLabel = item.previousCondition === "damaged" ? "ชำรุด" : item.previousCondition === "missing" ? "สูญหาย/ไม่ครบ" : "พร้อมเช่า"; return <div className="to-ship-product-item" key={`${item.sku}-${index}`}><label className="to-ship-item-check"><input type="checkbox" checked={!!checkedItems[checkKey]} onChange={event => void toggleChecked(row.id, index, event.target.checked)} aria-label={`เช็กสินค้า ${item.name}`} /><span>เช็ก</span></label><button type="button" className="to-ship-product-image" disabled={!item.image} onClick={() => item.image && openPreview(imageUrls, imageUrls.indexOf(item.image))} aria-label={item.image ? `ดูรูป${item.name}` : "ไม่มีรูปสินค้า"}>{item.image && <img src={item.image} alt="" />}</button><div><strong>{item.sku || "—"}</strong><small>{item.name}</small><small className={`to-ship-item-condition is-${item.previousCondition}`}>{conditionLabel}</small>{!item.ready && <em>{item.state || "ยังเตรียมไม่ครบ"}</em>}</div><button type="button" className="to-ship-item-queue" onClick={() => setCalendar({ id: item.id, label: item.sku || item.name, unitSku: item.unitSku, variantId: item.variantId, startMonth: row.shipDay, bookingId: row.id })}>ดูคิวชุด</button></div>; })}</div></td><td><span className="to-ship-address-cell">{row.pickup ? "รับสินค้าที่ร้าน" : row.address || "—"}</span></td><td>{row.methodLabel}</td><td><span className={`to-ship-status is-${kind}`}>{kind === "late" ? "เลยกำหนด" : kind === "today" ? "ต้องส่งวันนี้" : kind === "tomorrow" ? "ต้องส่งพรุ่งนี้" : "รอจัดส่ง"}</span>{row.identityPending && <small className="to-ship-status-note">รอยืนยันตัวตน</small>}</td><td><div className="to-ship-row-actions"><button type="button" className="to-ship-primary" disabled={busy || row.identityPending} onClick={() => { setError(""); setForm({ id: row.id, carrier: carriers[0], trackingNumber: "", photos: row.beforeShipmentPhotos }); }}>{row.pickup ? "ยืนยันส่งมอบ" : "บันทึกเลขพัสดุ"}</button><Link href={`/admin/bookings?id=${encodeURIComponent(row.id)}`}>รายละเอียด</Link></div></td></tr>{formFor(row)}</Fragment>; })}</tbody></table></div>
    <nav className="to-ship-pagination"><button type="button" disabled={page <= 1} onClick={() => navigate(page - 1)}>ก่อนหน้า</button><span>{page} / {pageCount} · {total} รายการ</span><button type="button" disabled={page >= pageCount} onClick={() => navigate(page + 1)}>ถัดไป</button></nav>
    {preview && <div className="to-ship-photo-popup" role="dialog" aria-modal="true" aria-label="ดูรูปก่อนจัดส่ง" onClick={() => setPreview(null)}><div className="to-ship-photo-popup-content" onClick={event => event.stopPropagation()}>{preview.urls.length > 1 && <button type="button" className="to-ship-photo-nav is-prev" onClick={() => shiftPreview(-1)} aria-label="รูปก่อนหน้า">‹</button>}<button type="button" className="to-ship-photo-popup-close" onClick={() => setPreview(null)} aria-label="ปิด">×</button><img src={preview.urls[preview.index]} alt="รูปขนาดใหญ่" /><small className="to-ship-photo-counter">รูปที่ {preview.index + 1} / {preview.urls.length}</small>{preview.urls.length > 1 && <button type="button" className="to-ship-photo-nav is-next" onClick={() => shiftPreview(1)} aria-label="รูปถัดไป">›</button>}</div></div>}
    {calendar && <QueueCalendar productId={calendar.id} variantId={calendar.variantId} unitSku={calendar.unitSku} label={calendar.label} highlight={calendar.bookingId} startMonth={calendar.startMonth} onClose={() => setCalendar(null)} />}
  </>;
}
