"use client";

import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { money } from "@/components/rental-document";
import type { Permission } from "@/lib/permissions";
import { fieldLabels, showValue } from "@/lib/audit-labels";
import { unitStatusLabels } from "@/lib/products";
import { rentalStage, stageLabel, stageSteps } from "@/lib/rental-stage";
import type { UnitChoice } from "@/lib/rental-units";
import { returnDay, returnMethods, type ScheduleRecord } from "@/lib/schedule";
import { identityFileLabel, verificationLabels, type BookingVerification } from "@/lib/identity";
import type { RefundAccount } from "@/lib/refund-account";
import { lastUseDay, type Extension, type LateReturn } from "@/lib/extension";
import type { BookingPenalty } from "@/lib/penalty";
import ExtensionPanel from "./extension-panel";
import ExtensionAmountPanel from "./extension-amount-panel";
import LateReturnPanel from "./late-return-panel";
import type { NextRisk, QueueClash } from "@/lib/queue";

export type Shipment = { carrier: string; trackingNumber: string; shippedAt: string; byName: string };
export type Returned = { at: string; condition: string; note: string; byName: string };
export type Deposit = { amount: number; status: "held" | "refunded" | "partial" | "forfeited" | "void"; receivedAt: string; receivedByName: string; refund?: { amount: number; deducted: number; reason: string; transferRef?: string; date: string; evidence: string[]; at: string; byName: string } };
export type CustomerReturn = { carrier: string; trackingNumber: string; at: string; via?: "line" | "bill" };
export type FulfillmentItem = { id: number; name: string; sku: string; unitSku?: string; variantId?: string };
export type FulfillmentRow = { _id: string; method: string; status: string; start: string; end: string; schedule?: ScheduleRecord; items: FulfillmentItem[]; payment?: "unpaid" | "paid"; shipment?: Shipment; returned?: Returned; customerReturn?: CustomerReturn; returnReminderSentAt?: string; suggestedUnits?: string[]; verification?: BookingVerification; deposit?: Deposit; refundAccount?: RefundAccount; extensions?: Extension[]; penalties?: BookingPenalty[]; clashes?: QueueClash[]; lateDays?: number; risks?: NextRisk[]; lateNoticeSentAt?: string; lineLinked?: boolean; lateReturn?: LateReturn };
// Returned to the shop while its deposit is still held: the refund is the step left to do.
export const awaitingRefund = (row: FulfillmentRow) => row.status !== "cancelled" && !!row.returned && row.deposit?.status === "held";
type Log = { _id: string; at: string; action: string; summary: string; actorName: string; actorEmail: string; changes: { field: string; before: unknown; after: unknown }[] };

const conditions = [{ key: "good", label: "สภาพปกติ" }, { key: "damaged", label: "ชำรุด / มีคราบ" }, { key: "missing", label: "สูญหาย / ไม่ครบ" }];
export const depositStatus: Record<Deposit["status"], string> = { held: "ถือไว้ รอคืน", refunded: "คืนเต็มจำนวน", partial: "คืนบางส่วน", forfeited: "ยึดทั้งหมด", void: "ยกเลิก" };
const stamp = (value: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }).format(new Date(value));
const day = (value: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value));
const todayKey = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const photoLimit = 5 * 1024 * 1024;

async function prepareConditionPhoto(file: File) {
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

async function send(url: string, body: Record<string, unknown>) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "ทำรายการไม่สำเร็จ");
  return data;
}

type IdentityData = { profile: { fullName: string; address: string; consentAt: string } | null; files: { _id: string; kind: string }[] };
// Renting without a deposit: show what the customer sent (only to accounts with the "identity" permission) and approve it or ask again.
function IdentityReview({ row, canReview, onChange }: { row: FulfillmentRow; canReview: boolean; onChange: (verification: BookingVerification) => void }) {
  const verification = row.verification!;
  const [data, setData] = useState<IdentityData | null>(null);
  const [reason, setReason] = useState(""); const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  async function load() { setBusy(true); setError(""); try { const response = await fetch(`/api/admin/identity?bookingId=${encodeURIComponent(row._id)}`, { cache: "no-store" }); const result = await response.json(); if (!response.ok) throw new Error(result.error || "โหลดเอกสารไม่สำเร็จ"); setData(result); } catch (cause) { setError(cause instanceof Error ? cause.message : "โหลดเอกสารไม่สำเร็จ"); } finally { setBusy(false); } }
  async function review(approve: boolean) { setBusy(true); setError(""); try { const result = await send("/api/admin/identity", { action: "review", bookingId: row._id, approve, reason }); onChange(result.verification); setAsking(false); setReason(""); setNotice(`${approve ? "ยืนยันตัวตนผ่านแล้ว" : "ขอเอกสารใหม่แล้ว"}${result.lineNotified ? " · แจ้งลูกค้าทาง LINE แล้ว" : ""}`); } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกไม่สำเร็จ"); } finally { setBusy(false); } }
  return <div className="bookings-detail-section bookings-identity"><Icon name="users" /><div>
    <h3>ยืนยันตัวตนแทนเงินมัดจำ</h3>
    <p className={`bookings-identity-status is-${verification.status}`}>{verificationLabels[verification.status]}{verification.reused ? " (ใช้ข้อมูลเดิม)" : ""}{verification.submittedAt ? ` · ส่งเมื่อ ${stamp(String(verification.submittedAt))}` : ""}{verification.reviewedByName && verification.reviewedAt ? ` · ตรวจโดย ${verification.reviewedByName} ${stamp(String(verification.reviewedAt))}` : ""}</p>
    {verification.status === "rejected" && verification.reason && <p className="bookings-fulfillment-meta">เหตุผลที่ขอใหม่: {verification.reason}</p>}
    {verification.status !== "approved" && <p className="bookings-fulfillment-meta">จัดส่งได้หลังยืนยันตัวตนผ่าน · ในใบสรุปตั้งเงินมัดจำเป็น 0 ให้อัตโนมัติ</p>}
    {!canReview ? <p className="bookings-fulfillment-meta">บัญชีนี้ไม่มีสิทธิ์ดูเอกสารยืนยันตัวตน</p> : verification.status !== "pending" && <>
      {!data ? <button type="button" className="bookings-timeline-load" disabled={busy} onClick={load}>{busy ? "กำลังโหลด…" : "ดูเอกสาร (การเปิดดูจะถูกบันทึก)"}</button> : <div className="bookings-identity-data">
        {data.profile ? <dl><div><dt>ชื่อ-นามสกุล</dt><dd>{data.profile.fullName}</dd></div><div><dt>ที่อยู่</dt><dd>{data.profile.address}</dd></div></dl> : <p>ไม่พบข้อมูลลูกค้า</p>}
        <div className="bookings-identity-files">{data.files.length ? data.files.map(file => <a key={file._id} href={`/api/admin/identity/file/${file._id}`} target="_blank" rel="noopener noreferrer"><img src={`/api/admin/identity/file/${file._id}`} alt={identityFileLabel(file.kind)} /><span>{identityFileLabel(file.kind)}</span></a>) : <p>ไม่มีไฟล์ (อาจถูกลบตามกำหนดแล้ว)</p>}</div>
      </div>}
      {verification.status === "submitted" && data && (asking ? <div className="bookings-inline-form"><label className="is-wide">บอกลูกค้าว่าต้องแก้อะไร<input value={reason} maxLength={300} onChange={event => setReason(event.target.value)} placeholder="เช่น รูปบัตรไม่ชัด / ชื่อไม่ตรงกับบัตร" /></label><div><button type="button" disabled={busy} onClick={() => setAsking(false)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy || !reason.trim()} onClick={() => review(false)}>ส่งให้ลูกค้าแก้</button></div></div>
        : <p className="bookings-fulfillment-wait"><button type="button" disabled={busy} onClick={() => review(true)}>✓ ผ่าน ยืนยันตัวตนแล้ว</button><button type="button" disabled={busy} onClick={() => setAsking(true)}>ขอเอกสารใหม่</button></p>)}
    </>}
    {error && <p className="admin-error" role="alert">{error}</p>}{notice && <p className="admin-success" role="status">{notice}</p>}
  </div></div>;
}

function AdminConditionEditor({ bookingId, canEdit, existingReceived = [], onChange }: { bookingId: string; canEdit: boolean; existingReceived?: { url: string }[]; onChange: (patch: Partial<FulfillmentRow>) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const filePreviews = useMemo(() => files.map(file => ({ name: file.name, url: URL.createObjectURL(file) })), [files]);
  useEffect(() => () => filePreviews.forEach(file => URL.revokeObjectURL(file.url)), [filePreviews]);
  if (!canEdit) return null;
  async function save() {
    if (!files.length) { setError("กรุณาแนบรูปสินค้าที่ชำรุด"); return; }
    setBusy(true); setError("");
    try {
      const photos: { url: string }[] = [];
      for (const file of files.slice(0, 5)) {
        const prepared = await prepareConditionPhoto(file);
        const form = new FormData(); form.set("bookingId", bookingId); form.set("stage", "received"); form.set("image", prepared);
        const response = await fetch("/api/admin/bookings/photos", { method: "POST", body: form }); const data = await response.json();
        if (!response.ok) throw new Error(data.error || "อัปโหลดรูปไม่สำเร็จ");
        photos.push(data.photo);
      }
      const response = await fetch("/api/admin/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: bookingId, action: "setCondition", condition: "damaged", note }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "บันทึกสภาพสินค้าไม่สำเร็จ");
      const existing = existingReceived.map(photo => photo.url);
      onChange({ receivedCondition: data.receivedCondition, photos: { received: [...existing, ...photos.filter(photo => !existing.includes(photo.url))] } } as never); setOpen(false); setFiles([]); setNote("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกไม่สำเร็จ"); } finally { setBusy(false); }
  }
  return <div className="bookings-condition-editor">{!open ? <button type="button" disabled={busy} onClick={() => setOpen(true)}>บันทึกชำรุดภายหลังพร้อมรูป</button> : <div className="bookings-inline-form"><label>รูปสินค้าที่ชำรุด<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy} onChange={event => setFiles(Array.from(event.target.files || []).slice(0, 5))} /></label>{filePreviews.length > 0 && <div className="bookings-selected-photo-preview" aria-label="ตัวอย่างรูปที่เลือก">{filePreviews.map((file, index) => <span key={`${file.name}-${index}`}><img src={file.url} alt={`รูปที่เลือก ${index + 1}`} /><button type="button" onClick={() => setFiles(current => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`ลบรูปที่เลือก ${index + 1}`}>×</button></span>)}</div>}<small className="bookings-selected-photo-count">เลือกแล้ว {files.length} รูป จากสูงสุด 5 รูป</small><label>หมายเหตุ<input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="รายละเอียดความชำรุด" /></label><div><button type="button" disabled={busy} onClick={() => setOpen(false)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy || !files.length} onClick={() => { void save(); }}>{busy ? "กำลังบันทึก…" : "บันทึกชำรุด"}</button></div>{error && <p className="admin-error" role="alert">{error}</p>}</div>}</div>;
}

export default function BookingFulfillment({ row, permissions, unitChoices, finePerDay = 0, onChange }: { row: FulfillmentRow; permissions: Permission[]; unitChoices: Record<number, UnitChoice[]>; finePerDay?: number; onChange: (patch: Partial<FulfillmentRow>) => void }) {
  const canShip = permissions.includes("shipping"), canRefund = permissions.includes("deposits"), canReview = permissions.includes("identity");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [shipForm, setShipForm] = useState<{ carrier: string; trackingNumber: string; units: string[] } | null>(null);
  const [assignForm, setAssignForm] = useState<string[] | null>(null);
  const [returnForm, setReturnForm] = useState<{ condition: string; note: string; units: string[] } | null>(null);
  const [notice, setNotice] = useState(""), [photoPreview, setPhotoPreview] = useState("");
  const assigned = row.items.map(item => item.unitSku || "");
  const defaults = row.items.map((item, index) => item.unitSku || row.suggestedUnits?.[index] || "");
  const stage = rentalStage(row);
  const choicesFor = (item: FulfillmentItem) => { const list = unitChoices[item.id] || []; return item.unitSku && !list.some(choice => choice.sku === item.unitSku) ? [{ sku: item.unitSku, status: "unavailable" as const }, ...list] : list; };
  const statusOf = (item: FulfillmentItem, sku: string) => choicesFor(item).find(choice => choice.sku === sku)?.status;
  // Picks the physical piece for each booked item; pieces already recorded on the booking stay fixed when receiving it back.
  const unitPicker = (units: string[], set: (units: string[]) => void, lockAssigned: boolean) => <div className="bookings-unit-picks is-wide">{row.items.map((item, index) => {
    const status = units[index] ? statusOf(item, units[index]) : undefined;
    return <label key={index}>{item.sku || item.name}<select value={units[index]} disabled={lockAssigned && !!item.unitSku} onChange={event => set(units.map((sku, other) => other === index ? event.target.value : sku))}><option value="">ไม่ระบุชิ้น</option>{choicesFor(item).map(choice => <option key={choice.sku} value={choice.sku} disabled={units.includes(choice.sku) && units[index] !== choice.sku}>{choice.sku} · {unitStatusLabels[choice.status]}</option>)}</select>{!lockAssigned && status && status !== "available" && !(status === "rented" && item.unitSku === units[index]) && <small className="bookings-unit-warning">ชิ้นนี้ยัง{unitStatusLabels[status]} ยังไม่พร้อมให้เช่า</small>}</label>;
  })}</div>;
  const [refundForm, setRefundForm] = useState<{ refund: string; date: string; reason: string; transferRef: string; evidence: string[] } | null>(null);
  const [penaltyForm, setPenaltyForm] = useState<{ amount: string; reason: string } | null>(null);
  const [logs, setLogs] = useState<Log[] | null>(null);
  const pickup = row.method === "pickup";
    const conditionData = (row as FulfillmentRow & { receivedCondition?: { value: "normal" | "damaged"; at: string; by: string; note?: string; acknowledgedAt?: string; acknowledgedBy?: string }; photos?: { beforeShipment?: { url: string }[]; received?: { url: string }[]; return?: { url: string }[]; returnReceipt?: { url: string }[] } }).receivedCondition;
    const rentalPhotos = (row as FulfillmentRow & { photos?: { beforeShipment?: { url: string }[]; received?: { url: string }[]; return?: { url: string }[]; returnReceipt?: { url: string }[] } }).photos || {};
  const acknowledgeCondition = () => run(async () => { const data = await send("/api/admin/bookings", { id: row._id, action: "ackCondition" }); onChange({ receivedCondition: { ...conditionData, acknowledgedAt: data.acknowledgedAt, acknowledgedBy: data.acknowledgedBy } } as never); setNotice("รับทราบการแจ้งชำรุดแล้ว"); await refreshLogs(); });

  async function run(task: () => Promise<void>) { setBusy(true); setError(""); try { await task(); } catch (cause) { setError(cause instanceof Error ? cause.message : "ทำรายการไม่สำเร็จ"); } finally { setBusy(false); } }
  const refreshLogs = async () => { if (logs) setLogs((await (await fetch(`/api/admin/activity?targetId=${encodeURIComponent(row._id)}`, { cache: "no-store" })).json()).logs || []); };
  const ship = () => run(async () => { const data = await send("/api/admin/bookings", { id: row._id, action: "ship", carrier: shipForm?.carrier || "", trackingNumber: shipForm?.trackingNumber || "", units: shipForm?.units || assigned }); onChange({ shipment: data.shipment, items: data.items }); setShipForm(null); setNotice(data.lineNotified ? "บันทึกแล้ว และส่ง LINE แจ้งลูกค้าแล้ว" : "บันทึกแล้ว"); await refreshLogs(); });
  const assign = () => run(async () => { if (!assignForm) return; const data = await send("/api/admin/bookings", { id: row._id, action: "assignUnits", units: assignForm }); onChange({ items: data.items }); setAssignForm(null); setNotice("ระบุชิ้นสินค้าให้รายการนี้แล้ว"); await refreshLogs(); });
  const receive = () => run(async () => { const data = await send("/api/admin/bookings", { id: row._id, action: "receiveReturn", condition: returnForm?.condition, note: returnForm?.note || "", units: returnForm?.units || assigned }); onChange({ returned: data.returned, items: data.items }); setReturnForm(null); setNotice(returnForm?.condition === "missing" ? "บันทึกรับคืนแล้ว ชิ้นที่สูญหายถูกตั้งเป็นไม่พร้อมเช่า" : "บันทึกรับคืนแล้ว ชิ้นสินค้าถูกส่งไปที่หน้าเตรียมสินค้า"); await refreshLogs(); });
  const refund = () => run(async () => { if (!refundForm) return; const data = await send("/api/admin/deposits", { bookingId: row._id, refund: Number(refundForm.refund), date: refundForm.date, reason: refundForm.reason, transferRef: refundForm.transferRef, evidence: refundForm.evidence }); onChange({ deposit: data.deposit }); setRefundForm(null); setNotice(data.lineNotified ? "บันทึกแล้ว และส่ง LINE แจ้งลูกค้าแล้ว" : "บันทึกแล้ว · ไม่ได้ส่ง LINE (ลูกค้ายังไม่ได้เชื่อม LINE หรือส่งไม่สำเร็จ)"); await refreshLogs(); });
  const createPenalty = () => run(async () => { if (!penaltyForm) return; const data = await send("/api/admin/deposits", { action: "penalty", bookingId: row._id, amount: Number(penaltyForm.amount), reason: penaltyForm.reason }); onChange({ extensions: [...(row.extensions || []), data.extension] }); setPenaltyForm(null); setNotice(data.lineNotified ? "สร้างบิลค่าปรับแล้ว และส่ง LINE ให้ลูกค้าแล้ว" : "สร้างบิลค่าปรับแล้ว · ลูกค้ายังไม่ได้เชื่อม LINE"); await refreshLogs(); });
  const upload = (files: FileList | null) => run(async () => {
    if (!files?.length || !refundForm) return;
    const urls: string[] = [];
    for (const file of Array.from(files).slice(0, 5 - refundForm.evidence.length)) {
      const form = new FormData(); form.append("image", file);
      const response = await fetch("/api/admin/deposits/evidence", { method: "POST", body: form }); const data = await response.json();
      if (!response.ok) throw new Error(data.error || "อัปโหลดหลักฐานไม่สำเร็จ");
      urls.push(data.url);
    }
    setRefundForm(current => current && { ...current, evidence: [...current.evidence, ...urls] });
  });
  const loadLogs = () => run(async () => { const response = await fetch(`/api/admin/activity?targetId=${encodeURIComponent(row._id)}`, { cache: "no-store" }); const data = await response.json(); if (!response.ok) throw new Error(data.error || "โหลดประวัติไม่สำเร็จ"); setLogs(data.logs); });
  const deducted = refundForm && row.deposit ? Math.max(0, row.deposit.amount - (Number(refundForm.refund) || 0)) : 0;

  return <>
    {!row.returned && row.items.some(item => !item.unitSku) && canShip && !assignForm && <p className="bookings-fulfillment-wait"><button type="button" disabled={busy} onClick={() => setAssignForm(defaults)}>ระบุชิ้นสินค้า</button><small>เลือกและบันทึกชิ้นจริงได้โดยไม่ต้องเปลี่ยนสถานะหรือจัดส่ง</small></p>}
    {assignForm && <div className="bookings-inline-form"><h4>ระบุชิ้นสินค้า</h4>{unitPicker(assignForm, units => setAssignForm(units), false)}<div><button type="button" disabled={busy} onClick={() => setAssignForm(null)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy || assignForm.some((sku, index) => !sku || !statusOf(row.items[index], sku))} onClick={assign}>{busy ? "กำลังบันทึก…" : "บันทึกชิ้นสินค้า"}</button></div></div>}
    {(conditionData || rentalPhotos.beforeShipment?.length || rentalPhotos.received?.length || rentalPhotos.return?.length || rentalPhotos.returnReceipt?.length) && <div className="bookings-detail-section bookings-rental-photos"><Icon name="image" /><div><h3>หลักฐานรูปภาพการเช่า</h3>{conditionData && <p><strong>สภาพตอนลูกค้าได้รับ: {conditionData.value === "damaged" ? "ชำรุด" : "ปกติ"}</strong>{conditionData.note ? ` · ${conditionData.note}` : ""}{conditionData.value === "damaged" && !conditionData.acknowledgedAt && <button type="button" disabled={busy} onClick={acknowledgeCondition}>รับทราบ</button>}</p>}<AdminConditionEditor bookingId={row._id} canEdit={canShip} existingReceived={rentalPhotos.received} onChange={onChange} /><div className="bookings-photo-groups">{([ ["ก่อนจัดส่ง", rentalPhotos.beforeShipment], ["ตอนลูกค้าได้รับ", rentalPhotos.received], ["รูปตอนส่งคืนสินค้า", rentalPhotos.return], ["ใบเสร็จ/หลักฐานส่งคืนพัสดุ", rentalPhotos.returnReceipt] ] as [string, { url: string }[] | undefined][]).map(([label, photos]) => photos?.length ? <div key={label}><small>{label}</small><div>{photos.map(photo => <button type="button" className="bookings-photo-thumb" key={photo.url} onClick={() => setPhotoPreview(photo.url)}><img src={photo.url} alt={label} /></button>)}</div></div> : null)}</div></div></div>}
    {!!row.risks?.length && <div className="bookings-clash bookings-clash-banner" role="alert"><strong>⚠️ {row.lateDays ? `ชุดยังไม่กลับ เลยกำหนดคืน ${row.lateDays} วัน` : "ใกล้ถึงกำหนดคืน แต่ลูกค้ายังไม่ได้แจ้งส่งคืน"} · กระทบลูกค้าคนต่อไป</strong>{row.risks.map(risk => { const left = Math.round((Date.parse(`${risk.next.ship}T00:00:00Z`) - Date.parse(`${todayKey()}T00:00:00Z`)) / 86400000); return <p key={`${risk.item}-${risk.next.id}`}>{risk.unitSku || risk.item} · ลูกค้าคนต่อไป <a href={`/admin/bookings?id=${encodeURIComponent(risk.next.id)}`}>{risk.next.name || risk.next.id} ({risk.next.id})</a> ต้องส่ง {day(`${risk.next.ship}T00:00:00Z`)} {left > 0 ? `เหลืออีก ${left} วัน` : left === 0 ? "คือวันนี้" : `เลยวันส่งมาแล้ว ${-left} วัน`}{risk.swap.length ? <b className="bookings-risk-swap"> · สลับไปใช้ชิ้น {risk.swap.slice(0, 3).join(", ")} ได้</b> : " · ไม่มีชิ้นอื่นว่าง"}</p>; })}<small>ติดต่อลูกค้าที่ยังไม่คืนชุด ถ้าจะคืนช้าให้กด &quot;ขยายวันเช่า&quot; เพื่อคิดค่าวันที่เกิน และเตรียมสลับชิ้นหรือแจ้งลูกค้าคนต่อไป</small></div>}
    {!!row.clashes?.length && <div className="bookings-clash bookings-clash-banner" role="alert"><strong>⚠️ คิวซ้อน: ชุดมีคนจองทับกันเกินจำนวนที่มี</strong>{row.clashes.map(clash => <p key={`${clash.item}-${clash.date}`}>{day(`${clash.date}T00:00:00Z`)} · {clash.item} · ชนกับ{clash.with.length ? clash.with.map(other => <a key={other.id} href={`/admin/bookings?id=${encodeURIComponent(other.id)}`}> {other.name || other.id} ({other.id})</a>) : " คำขอที่ไม่อยู่ในรายการนี้"}</p>)}<small>ติดต่อลูกค้าเพื่อสลับชุด เลื่อนวัน หรือยกเลิกคิวใดคิวหนึ่ง ป้ายนี้จะหายเมื่อคิวไม่ซ้อนแล้ว</small></div>}
    {row.verification && row.status !== "cancelled" && <IdentityReview row={row} canReview={canReview} onChange={verification => onChange({ verification })} />}
    {row.status !== "cancelled" && <div className="bookings-detail-section bookings-fulfillment"><Icon name="delivery" /><div>
      <h3>{pickup ? "ส่งมอบและรับคืน" : "จัดส่งและรับคืน"}</h3>
      {row.schedule && <p className="bookings-fulfillment-meta">{pickup ? "เตรียมให้ลูกค้ารับ" : "ต้องส่งของ"} <b>{day(`${row.schedule.ship}T00:00:00Z`)}</b> · ใช้งาน {day(`${row.start}T00:00:00Z`)} – {day(`${lastUseDay(row)}T00:00:00Z`)} · คืน {day(`${row.schedule.returnDate}T00:00:00Z`)} ({returnMethods.find(item => item.key === row.schedule!.returnMethod)?.label}) · Gap {row.schedule.gap} วัน · รับคิวใหม่ได้ {day(`${row.schedule.ready}T00:00:00Z`)}</p>}
      <div className="bookings-stage-steps" aria-label="ขั้นตอนการเช่า">{stageSteps.map((step, index) => <div key={step} className={stageSteps.indexOf(stage) >= index ? "is-current" : ""}><span>{index + 1}</span><small>{stageLabel(step, row.method)}</small></div>)}</div>
      {assigned.some(Boolean) && <p className="bookings-fulfillment-units">ชิ้นที่ใช้: {row.items.map((item, index) => assigned[index] ? `${assigned[index]}${!row.shipment && statusOf(item, assigned[index]) ? ` (${unitStatusLabels[statusOf(item, assigned[index])!]})` : ""}` : `${item.sku || item.name} (ยังไม่ระบุชิ้น)`).join(" · ")}</p>}
      {row.shipment && !shipForm ? <p className="bookings-fulfillment-done"><Icon name="success" />{pickup ? "ส่งมอบที่ร้านแล้ว" : `${row.shipment.carrier} ${row.shipment.trackingNumber}`.trim()}<small>{stamp(row.shipment.shippedAt)} · {row.shipment.byName}</small>{canShip && !row.returned && <button type="button" onClick={() => setShipForm({ carrier: row.shipment!.carrier, trackingNumber: row.shipment!.trackingNumber, units: defaults })}>แก้ไข</button>}</p>
        : !row.shipment && !shipForm ? <p className="bookings-fulfillment-wait">{pickup ? "ยังไม่ได้ส่งมอบสินค้า" : "ยังไม่ได้บันทึกเลขพัสดุ"}{canShip && <button type="button" disabled={busy} onClick={() => setShipForm({ carrier: pickup ? "" : "ไปรษณีย์ไทย", trackingNumber: "", units: defaults })}>{pickup ? "บันทึกส่งมอบ" : "บันทึกเลขพัสดุ"}</button>}</p> : null}
      {shipForm && <div className="bookings-inline-form">{unitPicker(shipForm.units, units => setShipForm({ ...shipForm, units }), false)}{!pickup && <><label>ขนส่ง<input value={shipForm.carrier} maxLength={60} onChange={event => setShipForm({ ...shipForm, carrier: event.target.value })} placeholder="ไปรษณีย์ไทย / Flash / Kerry" /></label><label>เลขพัสดุ<input value={shipForm.trackingNumber} maxLength={60} onChange={event => setShipForm({ ...shipForm, trackingNumber: event.target.value.toUpperCase() })} placeholder="EX123456789TH" /></label></>}<div><button type="button" disabled={busy} onClick={() => setShipForm(null)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy || (!pickup && !shipForm.trackingNumber.trim())} onClick={ship}>{busy ? "กำลังบันทึก…" : pickup ? "ยืนยันส่งมอบแล้ว" : "บันทึกเลขพัสดุ"}</button></div></div>}
      {row.shipment && !row.returned && row.customerReturn && <p className="bookings-fulfillment-done is-customer"><Icon name="delivery" />ลูกค้าแจ้งส่งคืนแล้ว · {`${row.customerReturn.carrier} ${row.customerReturn.trackingNumber}`.trim()}<small>{stamp(row.customerReturn.at)}{row.customerReturn.via === "line" ? " · แจ้งทาง LINE" : ""}{!row.customerReturn.trackingNumber && row.customerReturn.carrier === "แจ้งทาง LINE" ? " · ยังไม่มีเลขพัสดุ" : ""} · รอร้านรับสินค้า</small></p>}
      {!!row.lateDays && <p className="bookings-late-alert" role="status">⏰ เลยกำหนดคืน {row.lateDays} วัน · ลูกค้ายังไม่ได้แจ้งส่งคืน{row.lateNoticeSentAt ? ` · ส่ง LINE ถามลูกค้าแล้ว ${stamp(row.lateNoticeSentAt)}` : row.lineLinked ? " · ระบบจะส่ง LINE ถามลูกค้าอัตโนมัติ" : " · ลูกค้ายังไม่ได้เชื่อม LINE กรุณาโทรติดต่อ"}</p>}
      {row.shipment && !row.returned && !row.customerReturn && <p className="bookings-fulfillment-meta">กำหนดส่งคืน {day(`${returnDay(row)}T00:00:00Z`)}{row.returnReminderSentAt ? ` · ส่ง LINE เตือนแล้ว ${stamp(row.returnReminderSentAt)}` : " · ระบบจะส่ง LINE เตือนลูกค้า 1 วันก่อนกำหนด"}</p>}
      {row.shipment && (row.returned ? <p className="bookings-fulfillment-done"><Icon name="success" />รับคืนแล้ว · {conditions.find(item => item.key === row.returned!.condition)?.label}<small>{stamp(row.returned.at)} · {row.returned.byName}{row.returned.note ? ` · ${row.returned.note}` : ""}</small></p>
        : !returnForm ? <p className="bookings-fulfillment-wait">ยังไม่ได้รับคืนสินค้า{canShip && <button type="button" disabled={busy} onClick={() => setReturnForm({ condition: "good", note: "", units: defaults })}>ยืนยันรับสินค้าคืน</button>}</p>
        : <div className="bookings-inline-form">{unitPicker(returnForm.units, units => setReturnForm({ ...returnForm, units }), true)}<label>สภาพสินค้า<select value={returnForm.condition} onChange={event => setReturnForm({ ...returnForm, condition: event.target.value })}>{conditions.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label><label>หมายเหตุ<input value={returnForm.note} maxLength={500} onChange={event => setReturnForm({ ...returnForm, note: event.target.value })} placeholder="เช่น มีคราบที่ชายกระโปรง" /></label><div><button type="button" disabled={busy} onClick={() => setReturnForm(null)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy} onClick={receive}>{busy ? "กำลังบันทึก…" : "ยืนยันรับคืน"}</button></div></div>)}
    </div></div>}
    {row.status !== "cancelled" && <LateReturnPanel row={row} permissions={permissions} finePerDay={finePerDay} onChange={onChange} />}
    {row.status !== "cancelled" && <ExtensionPanel row={row} permissions={permissions} onChange={onChange} />}
    {row.status !== "cancelled" && <ExtensionAmountPanel row={row} canEdit={permissions.includes("pricing")} onChange={extensions => onChange({ extensions })} />}
    {row.deposit && row.deposit.status !== "void" && <div className="bookings-detail-section bookings-deposit"><Icon name="shield" /><div>
      <h3>เงินมัดจำ</h3>
      <p className="bookings-deposit-head"><strong>{money(row.deposit.amount)} บาท</strong><span className={`bookings-deposit-badge is-${row.deposit.status}`}>{depositStatus[row.deposit.status]}</span></p>
      <p className="bookings-deposit-meta">รับเมื่อ {day(row.deposit.receivedAt)} · {row.deposit.receivedByName}</p>
      {awaitingRefund(row) && <p className="bookings-deposit-alert" role="status"><Icon name="payment" />รับชุดคืนแล้ว แต่ยังไม่ได้โอนเงินมัดจำคืน</p>}
      {row.refundAccount ? <div className="bookings-refund-account"><span>บัญชีรับเงินคืน</span><strong>{row.refundAccount.bank} · {row.refundAccount.accountNumber}</strong><small>{row.refundAccount.accountName}</small>{row.deposit.status === "held" && <button type="button" onClick={() => { void navigator.clipboard?.writeText(row.refundAccount!.accountNumber).then(() => { setNotice("คัดลอกเลขบัญชีแล้ว"); setError(""); }).catch(() => undefined); }}>คัดลอกเลขบัญชี</button>}</div>
        : row.deposit.status === "held" && <p className="bookings-deposit-meta">ลูกค้ายังไม่ได้กรอกบัญชีรับเงินคืน (กรอกได้ในลิงก์บิล)</p>}
      {row.deposit.refund && <div className="bookings-deposit-refund"><p>คืน <b>{money(row.deposit.refund.amount)}</b> บาท{row.deposit.refund.deducted > 0 && <> · หัก <b>{money(row.deposit.refund.deducted)}</b> บาท</>} · {day(row.deposit.refund.date)}</p>{row.deposit.refund.reason && <p>เหตุผล: {row.deposit.refund.reason}</p>}{row.deposit.refund.transferRef && <p>เลขอ้างอิงโอน: {row.deposit.refund.transferRef}</p>}<p className="bookings-deposit-meta">บันทึกโดย {row.deposit.refund.byName} · {stamp(row.deposit.refund.at)}</p>{!!row.deposit.refund.evidence.length && <div className="bookings-evidence">{row.deposit.refund.evidence.map((url, index) => <a key={url} href={url} target="_blank" rel="noopener noreferrer">หลักฐาน {index + 1}</a>)}</div>}</div>}
      {row.deposit.status === "held" && canRefund && (!row.returned ? <p className="bookings-fulfillment-wait">คืนเงินมัดจำได้หลังบันทึกรับคืนสินค้า</p>
        : !refundForm ? <p className="bookings-fulfillment-wait">รอคืนเงินมัดจำ<button type="button" disabled={busy} onClick={() => setRefundForm({ refund: String(row.deposit!.amount), date: todayKey(), reason: "", transferRef: "", evidence: [] })}>ยืนยันโอนเงินมัดจำคืน</button></p>
        : <div className="bookings-inline-form"><label>ยอดคืน (บาท)<input type="number" min="0" max={row.deposit.amount} step="0.01" value={refundForm.refund} onChange={event => setRefundForm({ ...refundForm, refund: event.target.value })} /></label><label>วันที่คืน<input type="date" value={refundForm.date} max={todayKey()} onChange={event => setRefundForm({ ...refundForm, date: event.target.value })} /></label>
          {deducted > 0 && <label className="is-wide">เหตุผลที่หัก {money(deducted)} บาท<input value={refundForm.reason} maxLength={500} required onChange={event => setRefundForm({ ...refundForm, reason: event.target.value })} placeholder="เช่น ค่าซักคราบ / ส่งคืนล่าช้า 1 วัน" /></label>}
          <label className="is-wide">เลขอ้างอิงการโอน (ถ้ามี)<input value={refundForm.transferRef} maxLength={120} onChange={event => setRefundForm({ ...refundForm, transferRef: event.target.value })} placeholder="เช่น เลขรายการจากธนาคาร" /></label>
          <label className="is-wide">หลักฐานการโอนคืน{Number(refundForm.refund) > 0 ? " (จำเป็น)" : ""}<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy || refundForm.evidence.length >= 5} onChange={event => { void upload(event.target.files); event.target.value = ""; }} /></label>
          {!!refundForm.evidence.length && <div className="bookings-evidence is-wide">{refundForm.evidence.map((url, index) => <span key={url}><a href={url} target="_blank" rel="noopener noreferrer">หลักฐาน {index + 1}</a><button type="button" aria-label={`ลบหลักฐาน ${index + 1}`} onClick={() => setRefundForm({ ...refundForm, evidence: refundForm.evidence.filter(item => item !== url) })}>×</button></span>)}</div>}
          <div><button type="button" disabled={busy} onClick={() => setRefundForm(null)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy || (deducted > 0 && !refundForm.reason.trim()) || (Number(refundForm.refund) > 0 && !refundForm.evidence.length)} onClick={refund}>{busy ? "กำลังบันทึก…" : "ยืนยันโอนเงินมัดจำคืน"}</button></div></div>)}
      {canRefund && row.returned && !penaltyForm && <p className="bookings-fulfillment-wait"><button type="button" disabled={busy} onClick={() => setPenaltyForm({ amount: "", reason: "" })}>+ สร้างบิลค่าปรับ / ยอดเรียกเก็บเพิ่ม</button></p>}
      {penaltyForm && <div className="bookings-inline-form"><label>ยอดค่าปรับ / ยอดเรียกเก็บเพิ่ม (บาท)<input type="number" min="0.01" max="1000000" step="0.01" value={penaltyForm.amount} onChange={event => setPenaltyForm({ ...penaltyForm, amount: event.target.value })} /></label><label className="is-wide">รายละเอียด / เหตุผล<input maxLength={500} value={penaltyForm.reason} onChange={event => setPenaltyForm({ ...penaltyForm, reason: event.target.value })} placeholder="เช่น ค่าซ่อมสินค้า / ค่าส่งคืนล่าช้า" /></label><div><button type="button" disabled={busy} onClick={() => setPenaltyForm(null)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy || !(Number(penaltyForm.amount) > 0) || !penaltyForm.reason.trim()} onClick={createPenalty}>{busy ? "กำลังสร้าง…" : "สร้างบิลและแจ้งลูกค้า"}</button></div></div>}
    </div></div>}
    {error && <p className="admin-error" role="alert">{error}</p>}
    {notice && !error && <p className="admin-success" role="status"><Icon name="success" /> {notice}</p>}
    {photoPreview && <div className="bookings-photo-popup" role="dialog" aria-modal="true" aria-label="ดูรูปหลักฐาน" onClick={() => setPhotoPreview("")}><div className="bookings-photo-popup-content" onClick={event => event.stopPropagation()}><button type="button" className="bookings-photo-popup-close" onClick={() => setPhotoPreview("")} aria-label="ปิด">×</button><img src={photoPreview} alt="รูปหลักฐานการเช่า" /></div></div>}
    <div className="bookings-detail-section bookings-timeline"><Icon name="history" /><div>
      <h3>ประวัติการทำรายการ</h3>
      {!logs ? <button type="button" className="bookings-timeline-load" disabled={busy} onClick={loadLogs}>ดูว่าใครทำอะไรกับคำขอนี้</button>
        : logs.length ? <ol>{logs.map(log => <li key={log._id}><strong>{log.summary}</strong><small>{stamp(log.at)} · {log.actorName || log.actorEmail}</small>{!!log.changes.length && log.action !== "booking.payment_confirmed" && <ul>{log.changes.map(change => <li key={change.field}><span>{fieldLabels[change.field] || change.field}</span>{showValue(change.before, change.field)} → <b>{showValue(change.after, change.field)}</b></li>)}</ul>}</li>)}</ol>
        : <p className="bookings-fulfillment-wait">ยังไม่มีประวัติที่บันทึกไว้</p>}
    </div></div>
  </>;
}
