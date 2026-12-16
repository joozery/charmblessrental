"use client";
/* eslint-disable react-hooks/set-state-in-effect */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

export type ReturnRow = { id: string; legacy?: boolean; name: string; phone: string; address: string; pickup: boolean; returnDay: string; start: string; items: { name: string; quantity?: number; sku: string; unitSku?: string; image: string }[]; customerReturn: { carrier: string; trackingNumber: string; at: string } | null; photos?: { beforeShipment?: { url: string }[]; received?: { url: string }[]; return?: { url: string }[] } };
export type ReturnCounts = { all: number; late: number; today: number; later: number };
type Tab = "all" | "late" | "today" | "later";
type ReturnFormItem = { unitSku: string; issue: boolean; condition: "damaged" | "missing"; note: string };
const addDays = (day: string, by: number) => { const date = new Date(`${day}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + by); return date.toISOString().slice(0, 10); };
const dayLabel = (day: string) => new Intl.DateTimeFormat("th-TH", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
const photoDate = (value: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value));

export default function ReturnBoard({ rows: initial, today, page, pageCount, total, counts, filters }: { rows: ReturnRow[]; today: string; page: number; pageCount: number; total: number; counts: ReturnCounts; filters: { query: string; tab: string } }) {
  const router = useRouter();
  const [rows, setRows] = useState(initial), [query, setQuery] = useState(filters.query), [tab, setTab] = useState<Tab>((filters.tab as Tab) || "all");
  const [form, setForm] = useState<{ id: string; items: ReturnFormItem[] } | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [done, setDone] = useState("");
  const [preview, setPreview] = useState<{ urls: string[]; index: number } | null>(null);
  const tomorrow = addDays(today, 1), bucket = (row: ReturnRow) => row.returnDay < today ? "late" : row.returnDay <= tomorrow ? "today" : "later";
  const openPreview = (urls: string[], index: number) => urls.length && setPreview({ urls, index: Math.max(0, index) });
  const shiftPreview = (by: number) => setPreview(current => current && { ...current, index: (current.index + by + current.urls.length) % current.urls.length });
  useEffect(() => { setRows(initial); setQuery(filters.query); setTab((filters.tab as Tab) || "all"); }, [initial, filters.query, filters.tab]);
  const visible = useMemo(() => { const text = query.trim().toLowerCase(); return rows.filter(row => (tab === "all" || bucket(row) === tab) && (!text || `${row.id} ${row.name} ${row.phone} ${row.address} ${row.customerReturn?.trackingNumber || ""}`.toLowerCase().includes(text))); }, [rows, query, tab]);
  const navigate = (nextPage = 1, nextQuery = query, nextTab = tab) => { const params = new URLSearchParams({ page: String(nextPage) }); if (nextQuery.trim()) params.set("q", nextQuery.trim()); if (nextTab !== "all") params.set("tab", nextTab); const href = `/admin/to-return?${params}`; router.push(href, { scroll: true }); if (nextPage === 1) window.setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 0); };
  const openReturnForm = (row: ReturnRow) => setForm({ id: row.id, items: row.items.map(item => ({ unitSku: item.unitSku || "", issue: false, condition: "damaged", note: "" })) });
  const updateFormItem = (index: number, patch: Partial<ReturnFormItem>) => setForm(current => current ? { ...current, items: current.items.map((item, at) => at === index ? { ...item, ...patch } : item) } : current);
  async function receive(row: ReturnRow) {
    if (!form) return;
    setBusy(true); setError("");
    try {
      const itemConditions = form.items.map(item => ({ unitSku: item.unitSku, condition: item.issue ? item.condition : "good", note: item.note.trim() }));
      const response = await fetch(row.legacy ? "/api/admin/rentals" : "/api/admin/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(row.legacy ? { id: row.id, action: "return", itemConditions } : { id: row.id, action: "receiveReturn", itemConditions }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกรับคืนไม่สำเร็จ");
      setRows(current => current.filter(item => item.id !== row.id)); setForm(null); setDone(`${row.id} รับคืนแล้ว`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกรับคืนไม่สำเร็จ"); }
    finally { setBusy(false); }
  }
  const tabs: { key: Tab; label: string }[] = [{ key: "all", label: `ทั้งหมด (${counts.all})` }, { key: "late", label: `เลยกำหนด (${counts.late})` }, { key: "today", label: `ใกล้ถึงกำหนด (${counts.today})` }, { key: "later", label: `ภายหลัง (${counts.later})` }];
  return <>
    <div className="to-ship-toolbar"><label className="to-ship-search"><input value={query} onChange={event => { const value = event.target.value; setQuery(value); navigate(1, value); }} onKeyDown={event => event.key === "Enter" && navigate(1, query)} placeholder="ค้นหาชื่อลูกค้า เบอร์โทร หรือเลขออเดอร์" /></label><button type="button" onClick={() => { setQuery(""); setTab("all"); navigate(1, "", "all"); }}>รีเซ็ต</button></div>
    <div className="to-ship-tabs" role="tablist">{tabs.map(item => <button type="button" key={item.key} role="tab" aria-selected={tab === item.key} className={tab === item.key ? "is-active" : ""} onClick={() => { setTab(item.key); navigate(1, query, item.key); }}>{item.label}</button>)}</div>
    {done && <p className="to-ship-done">✓ {done}</p>}{error && <p className="to-ship-error">{error}</p>}
    <div className="to-ship-table-wrap"><table className="to-ship-table"><thead><tr><th>กำหนดส่งคืน</th><th>เลขออเดอร์</th><th>ลูกค้า</th><th>สินค้า</th><th>ที่อยู่จัดส่ง</th><th>ขนส่ง</th><th>หลักฐานรูป</th><th>สถานะ</th><th>จัดการ</th></tr></thead><tbody>
      {visible.map(row => { const open = form?.id === row.id, kind = bucket(row); const productUrls = row.items.map(item => item.image).filter(Boolean); const photos = [...(row.photos?.beforeShipment || []), ...(row.photos?.received || []), ...(row.photos?.return || [])], photoUrls = photos.map(photo => photo.url); return <tr key={row.id} className={`to-return-order-row is-${kind}`}>
        <td><strong>{row.pickup ? "คืนที่ร้าน" : dayLabel(row.returnDay)}</strong><small>ใช้งาน {dayLabel(row.start)}</small></td>
        <td><span className="to-return-order-label">ออเดอร์</span><Link className="to-return-order-id" href={`/admin/bookings?id=${encodeURIComponent(row.id)}`}>{row.id}</Link></td>
        <td><strong>{row.name}</strong><a href={`tel:${row.phone}`}>{row.phone}</a></td>
        <td><div className="to-ship-product-list">{row.items.map((item, index) => <div className="to-ship-product-item" key={`${item.sku}-${index}`}><button type="button" className="to-ship-product-image" disabled={!item.image} onClick={() => item.image && openPreview(productUrls, productUrls.indexOf(item.image))} aria-label={item.image ? `ดูรูป${item.name}` : "ไม่มีรูปสินค้า"}>{item.image && <img src={item.image} alt="" />}</button><div><strong>{item.sku || "—"}</strong><small>{item.name}</small></div></div>)}</div></td>
        <td><span className="to-ship-address-cell">{row.pickup ? "รับคืนที่ร้าน" : row.address || "—"}</span></td>
        <td>{row.customerReturn ? <div className="to-return-shipping"><strong>{row.customerReturn.carrier || "ไม่ระบุขนส่ง"}</strong><small>{row.customerReturn.trackingNumber || "ยังไม่มีเลขพัสดุ"}</small><small>{photoDate(row.customerReturn.at)}</small></div> : "ยังไม่แจ้งส่งคืน"}</td>
        <td>{photos.length ? <div className="to-return-photo-grid">{photos.map((photo, index) => <button type="button" className="to-return-photo-thumb" key={photo.url} onClick={() => openPreview(photoUrls, index)} aria-label={`เปิดรูปที่ ${index + 1}`}><img src={photo.url} alt={`หลักฐานรูปที่ ${index + 1}`} /><span>{index + 1}</span></button>)}</div> : "ไม่มีรูป"}</td>
        <td><span className={`to-ship-status is-${kind}`}>{kind === "late" ? "เลยกำหนด" : kind === "today" ? "ใกล้ถึงกำหนด" : "ภายหลัง"}</span></td>
        <td><button type="button" className="to-ship-primary" disabled={busy} onClick={() => openReturnForm(row)}>ยืนยันรับคืน</button>{open && <div className="to-ship-form"><strong>ตรวจสภาพแยกตามชิ้น</strong>{row.items.map((item, index) => { const selected = form.items[index]; return <div className="to-return-item-check" key={`${item.sku}-${index}`}><label><input type="checkbox" checked={selected.issue} onChange={event => updateFormItem(index, { issue: event.target.checked })} /> <span><b>{item.sku || "—"}</b> {item.name} · มีปัญหา</span></label>{selected.issue && <><select value={selected.condition} onChange={event => updateFormItem(index, { condition: event.target.value as "damaged" | "missing" })}><option value="damaged">ชำรุด</option><option value="missing">สูญหาย/ไม่ครบ</option></select><input value={selected.note} maxLength={500} placeholder="หมายเหตุของชิ้นนี้" onChange={event => updateFormItem(index, { note: event.target.value })} /></>}</div>; })}<small>ชิ้นที่ไม่ติ๊กจะบันทึกเป็นปกติ</small><button type="button" className="to-ship-primary" disabled={busy} onClick={() => void receive(row)}>ยืนยันรับคืน</button><button type="button" disabled={busy} onClick={() => setForm(null)}>ยกเลิก</button></div>}</td>
      </tr>; })}
    </tbody></table></div>
    <nav className="to-ship-pagination"><button type="button" disabled={page <= 1} onClick={() => navigate(page - 1)}>ก่อนหน้า</button><span>{page} / {pageCount} · {total} รายการ</span><button type="button" disabled={page >= pageCount} onClick={() => navigate(page + 1)}>ถัดไป</button></nav>
    {preview && <div className="to-ship-photo-popup" role="dialog" aria-modal="true" aria-label="ดูรูป" onClick={() => setPreview(null)}><div className="to-ship-photo-popup-content" onClick={event => event.stopPropagation()}>{preview.urls.length > 1 && <button type="button" className="to-ship-photo-nav is-prev" onClick={() => shiftPreview(-1)} aria-label="รูปก่อนหน้า">‹</button>}<button type="button" className="to-ship-photo-popup-close" onClick={() => setPreview(null)} aria-label="ปิด">×</button><img src={preview.urls[preview.index]} alt="รูปขนาดใหญ่" /><small className="to-ship-photo-counter">รูปที่ {preview.index + 1} / {preview.urls.length}</small>{preview.urls.length > 1 && <button type="button" className="to-ship-photo-nav is-next" onClick={() => shiftPreview(1)} aria-label="รูปถัดไป">›</button>}</div></div>}
  </>;
}
