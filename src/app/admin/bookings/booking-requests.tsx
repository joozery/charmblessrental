"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { Icon } from "@/components/ui/icon";
import { RentalDocument, dateLabel, money, quoteForRow, safeUrl, type DocRow, type Quote, type StoreInfo } from "@/components/rental-document";
import type { Permission } from "@/lib/permissions";
import { rentalStage, stageLabel } from "@/lib/rental-stage";
import { verificationLabels } from "@/lib/identity";
import type { UnitChoice } from "@/lib/rental-units";
import { extendedDays, lastUseDay } from "@/lib/extension";
import BookingFulfillment, { awaitingRefund, type FulfillmentRow } from "./booking-fulfillment";
import BookingModifyPanel from "./booking-modify-panel";
import SlipPanel from "./slip-panel";

type RequestRow = DocRow & { depositMode?: "deposit" | "identity"; slipReview?: { at: string; reason: string }; status: string; pin: string; note: string; discountCode?: string; method: string; estimatedTotal: number | null; payment?: "unpaid" | "paid"; billToken?: string; lineLinked?: boolean; lineName?: string; lineChatUrl?: string; lineSentAt?: string; paidAt?: string; delivery?: { km?: number; fee?: number; inBill?: boolean; address?: string; error?: string }; shipping?: { label: string; base: number | null; discount: number } } & Omit<FulfillmentRow, "_id" | "method" | "status" | "payment" | "end" | "items">;
const thaiToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const thaiTomorrow = () => { const date = new Date(); date.setDate(date.getDate() + 1); return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(date); };
const statuses = [{ key: "new", label: "ใหม่" }, { key: "contacted", label: "ติดต่อแล้ว" }, { key: "confirmed", label: "ยืนยันแล้ว" }, { key: "cancelled", label: "ยกเลิก" }, { key: "damaged", label: "ชำรุด" }];
const methodLabel = (value: string) => value === "pickup" ? "รับเองที่ร้าน" : value === "ems" ? "ไปรษณีย์ / EMS" : "แมสเซนเจอร์";
const isMessengerDelivery = (row: RequestRow) => row.method === "messenger" || /แมสเซนเจอร์|messenger|grab|lalamove/i.test(row.shipping?.label || "");
const paginationItems = (page: number, pageCount: number): (number | "ellipsis-start" | "ellipsis-end")[] => {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const numbers = new Set([1, pageCount, ...Array.from({ length: 5 }, (_, index) => page - 2 + index).filter(number => number > 1 && number < pageCount)]);
  const sorted = [...numbers].sort((a, b) => a - b), items: (number | "ellipsis-start" | "ellipsis-end")[] = [];
  sorted.forEach((number, index) => {
    if (index > 0 && number - sorted[index - 1] > 1) items.push(index === 1 ? "ellipsis-start" : "ellipsis-end");
    items.push(number);
  });
  return items;
};

export default function BookingRequests({ initial, store, permissions, selected, unitChoices, finePerDay = 0, page, pageCount, total: listTotal, statusCounts, filter: initialFilter, query: initialQuery, period: initialPeriod, shipped: initialShipped, journey: initialJourney, journeyDateType: initialJourneyDateType, journeyDate: initialJourneyDate }: { initial: RequestRow[]; store: StoreInfo; permissions: Permission[]; selected: string; unitChoices: Record<number, UnitChoice[]>; finePerDay?: number; page: number; pageCount: number; total: number; statusCounts: Record<string, number>; filter: string; query: string; period: string; shipped: string; journey: string; journeyDateType: string; journeyDate: string }) {
  const router = useRouter();
  const canPrice = permissions.includes("pricing"), canPay = permissions.includes("payments");
  const [payForm, setPayForm] = useState<{ id: string; paid: boolean; day: string; reason: string } | null>(null);
  const [rows, setRows] = useState(initial); const [choices, setChoices] = useState(unitChoices); const [filter, setFilterState] = useState(initialFilter); const [busy, setBusy] = useState<string | null>(null); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [detailId, setDetailId] = useState<string | null>(initial.find(row => row._id === selected)?._id || initial[0]?._id || null);
  const [query, setQuery] = useState(initialQuery); const [period, setPeriodState] = useState(initialPeriod); const shipped = initialShipped; const [journey, setJourney] = useState(initialJourney); const [journeyDateType, setJourneyDateType] = useState(initialJourneyDateType); const [journeyDate, setJourneyDate] = useState(initialJourneyDate); const [, setCutoff] = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const [quoteRow, setQuoteRow] = useState<RequestRow | null>(null); const [quote, setQuote] = useState<Quote | null>(null); const [savingQuote, setSavingQuote] = useState(false); const [pngExporting, setPngExporting] = useState(false); const [pngQrImage, setPngQrImage] = useState("");
  const [deleteRow, setDeleteRow] = useState<RequestRow | null>(null);
  const refunds = statusCounts.refund || 0, late = statusCounts.late || 0, clash = statusCounts.clash || 0, damaged = statusCounts.damaged || 0;
  const pageRows = rows, currentPage = page;
  useEffect(() => {
    if (!selected) return;
    const timer = window.setTimeout(() => setDetailId(selected), 0);
    return () => window.clearTimeout(timer);
  }, [selected]);
  const navigate = useCallback((next: { page?: number; status?: string; q?: string; period?: string; shipped?: string; journey?: string; journeyDateType?: string; journeyDate?: string }) => {
    const params = new URLSearchParams();
    const nextPage = next.page ?? currentPage;
    const nextStatus = next.q?.trim() ? "all" : next.status ?? filter;
    const nextQuery = next.q ?? query;
    const nextPeriod = next.q?.trim() ? "all" : next.period ?? period;
    const nextShipped = next.shipped ?? shipped;
    const nextJourney = next.journey ?? journey, nextJourneyDateType = next.journeyDateType ?? journeyDateType, nextJourneyDate = next.journeyDate ?? journeyDate;
    if (nextPage > 1) params.set("page", String(nextPage));
    if (nextStatus !== "all") params.set("status", nextStatus);
    if (nextQuery.trim()) params.set("q", nextQuery.trim());
    if (nextPeriod !== "all") params.set("period", nextPeriod);
    if (nextShipped) params.set("shipped", nextShipped);
    if (nextJourney !== "all") params.set("journey", nextJourney);
    if (nextJourneyDateType !== "shipped") params.set("journeyDateType", nextJourneyDateType);
    if (nextJourneyDate) params.set("journeyDate", nextJourneyDate);
    router.push(`/admin/bookings${params.toString() ? `?${params}` : ""}`);
  }, [router, currentPage, filter, query, period, shipped, journey, journeyDateType, journeyDate]);
  const setFilter = (value: string) => { setFilterState(value); navigate({ page: 1, status: value }); };
  const setPeriod = (value: string) => { setPeriodState(value); navigate({ page: 1, period: value }); };
  const setPage = (value: number | ((current: number) => number)) => navigate({ page: typeof value === "function" ? value(currentPage) : value });
  const total = statusCounts.all ?? listTotal;
  const today = thaiToday();
  const tomorrow = thaiTomorrow();
  const visible = { length: listTotal };
  useEffect(() => {
    let active = true;
    if (!initial.length) return () => { active = false; };
    void fetch("/api/admin/bookings/enrichment", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: initial.map(row => row._id) }) }).then(async response => response.ok ? response.json() : null).then(data => {
      if (!active || !data) return;
      const details = new Map<string, { suggestedUnits?: string[]; risks?: unknown[]; clashes?: unknown[] }>((data.rows || []).map((row: { id: string; suggestedUnits?: string[]; risks?: unknown[]; clashes?: unknown[] }) => [row.id, row]));
      setRows(current => {
        const currentIds = new Set(current.map(row => row._id));
        const source = [...current, ...initial.filter(row => !currentIds.has(row._id))];
        return source.map(row => { const extra = details.get(row._id); return extra ? { ...row, suggestedUnits: extra.suggestedUnits || [], risks: extra.risks || [], clashes: extra.clashes || [] } as RequestRow : row; });
      });
      if (selected) setDetailId(selected);
      setChoices(data.unitChoices || {});
    }).catch(() => undefined);
    return () => { active = false; };
  }, [initial, selected]);
  useEffect(() => {
    const layout = document.querySelector<HTMLElement>(".bookings-inbox-layout"), list = layout?.querySelector<HTMLElement>(".bookings-inbox-list"), panel = layout?.querySelector<HTMLElement>(".bookings-detail-panel");
    if (!layout || !list || !panel) return;
    const place = () => {
      if (window.matchMedia("(max-width: 760px)").matches) {
        const selected = list.querySelector<HTMLElement>(".bookings-inbox-row.is-selected");
        if (selected) { panel.hidden = false; selected.parentElement?.insertBefore(panel, selected.nextSibling); }
        else { panel.hidden = true; if (panel.parentElement !== layout) layout.appendChild(panel); }
      } else { panel.hidden = false; if (panel.parentElement !== layout) layout.appendChild(panel); }
    };
    place(); window.addEventListener("resize", place); return () => window.removeEventListener("resize", place);
  }, [detailId, currentPage, rows.length]);
  const detail = (detailId ? rows.find(row => row._id === detailId) : null) || (selected ? rows.find(row => row._id === selected) || initial.find(row => row._id === selected) : null);
  const statusLabel = (key: string) => statuses.find(status => status.key === key)?.label || key;
  const [copied, setCopied] = useState("");
  async function post(body: Record<string, unknown>) { const response = await fetch("/api/admin/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || "ทำรายการไม่สำเร็จ"); return data; }
  async function copyBillLink(row: RequestRow) { setBusy(row._id); setError(""); try { const data = await post({ id: row._id, action: "billLink" }); setRows(current => current.map(item => item._id === row._id ? { ...item, billToken: data.billToken } : item)); await navigator.clipboard.writeText(location.origin + "/bill/" + data.billToken); setCopied(row._id); setTimeout(() => setCopied(""), 2500); } catch (cause) { setError(cause instanceof Error ? cause.message : "คัดลอกลิงก์ไม่สำเร็จ"); } finally { setBusy(null); } }
  async function sendLine(row: RequestRow) { setBusy(row._id); setError(""); try { const data = await post({ id: row._id, action: "sendLine" }); setRows(current => current.map(item => item._id === row._id ? { ...item, billToken: data.billToken, lineSentAt: new Date().toISOString() } : item)); } catch (cause) { setError(cause instanceof Error ? cause.message : "ส่งบิลทาง LINE ไม่สำเร็จ"); } finally { setBusy(null); } }
  async function saveLineChatUrl(row: RequestRow) { setBusy(row._id); setError(""); try { const data = await post({ id: row._id, action: "saveLineChatUrl", lineChatUrl: row.lineChatUrl?.trim() || "" }); setRows(current => current.map(item => item._id === row._id ? { ...item, lineChatUrl: data.lineChatUrl || undefined } : item)); setNotice("บันทึกลิงก์แชท LINE แล้ว"); setTimeout(() => setNotice(""), 2500); } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกลิงก์แชท LINE ไม่สำเร็จ"); } finally { setBusy(null); } }
  async function setPaid() {
    if (!payForm) return; const row = rows.find(item => item._id === payForm.id); if (!row) return;
    setBusy(row._id); setError("");
    try {
      const data = await post({ id: row._id, action: "setPayment", paid: payForm.paid, ...(payForm.paid ? { paidOn: payForm.day } : { reason: payForm.reason }) });
      const deposit = row.quote?.deposit || 0;
      setRows(current => current.map(item => item._id !== row._id ? item : payForm.paid
        ? { ...item, payment: "paid", paidAt: data.paidAt, ...(deposit > 0 ? { deposit: { amount: deposit, status: "held" as const, receivedAt: data.paidAt, receivedByName: "คุณ" } } : {}) }
        : { ...item, payment: "unpaid", paidAt: "", ...(item.deposit ? { deposit: { ...item.deposit, status: "void" as const } } : {}) }));
      setPayForm(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "อัปเดตการชำระเงินไม่สำเร็จ"); } finally { setBusy(null); }
  }
  function openQuote(row: RequestRow) {
    const initial = quoteForRow(row, store.rentalDocument);
    // Once paid, the held-deposit ledger is the authoritative current amount.
    // It includes deposit differences collected after an item change, while an
    // older quote may still contain the original amount.
    const currentDeposit = row.payment === "paid" && row.deposit?.status === "held" && typeof row.deposit.amount === "number" ? row.deposit.amount : undefined;
    setQuoteRow(row);
    setQuote({ ...initial, ...(currentDeposit === undefined ? {} : { deposit: currentDeposit }), discountCode: initial.discountCode || row.discountCode || "" });
  }
  async function update(id: string, status: string) { setBusy(id); setError(""); try { const response = await fetch("/api/admin/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, status }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || "อัปเดตสถานะไม่สำเร็จ"); setRows(current => current.map(row => row._id === id ? { ...row, status, ...(data.items ? { items: data.items } : {}) } : row)); } catch (cause) { setError(cause instanceof Error ? cause.message : "อัปเดตสถานะไม่สำเร็จ"); } finally { setBusy(null); } }
  async function deleteBooking() {
    if (!deleteRow) return;
    const id = deleteRow._id;
    setBusy(id); setError("");
    try {
      await post({ id, action: "delete" });
      setRows(current => current.filter(row => row._id !== id));
      setDetailId(current => current === id ? null : current);
      setDeleteRow(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ลบคำขอไม่สำเร็จ"); } finally { setBusy(null); }
  }
  async function saveQuote() { if (!quoteRow || !quote) return false; if (!canPrice) return true; setSavingQuote(true); setError(""); try { const response = await fetch("/api/admin/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: quoteRow._id, action: "saveQuote", quote }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || "บันทึกใบสรุปไม่สำเร็จ"); const savedQuote = data.quote || quote; setQuote(savedQuote); setRows(current => current.map(row => { if (row._id !== quoteRow._id) return row; const extensions = data.extension ? (row.extensions || []).map(item => item.id === data.extension.id ? data.extension : item) : row.extensions; return { ...row, quote: savedQuote, extensions, estimatedTotal: savedQuote.rental + savedQuote.deposit + savedQuote.shipping, deliveryFee: savedQuote.shipping }; })); if (data.extension) setQuoteRow(current => current ? { ...current, quote: savedQuote, extensions: (current.extensions || []).map(item => item.id === data.extension.id ? data.extension : item) } : current); if (data.extension) setNotice(data.lineNotified ? "บันทึกราคาแล้ว และส่งบิลส่วนต่างทาง LINE แล้ว" : "บันทึกราคาแล้ว แต่ยังส่ง LINE ไม่สำเร็จ"); return true; } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกใบสรุปไม่สำเร็จ"); return false; } finally { setSavingQuote(false); } }
  async function printQuote() { if (await saveQuote()) window.print(); }
  async function downloadPng() {
    if (!quoteRow || !quote) return;
    setPngExporting(true);
    setPngQrImage("");
    try {
      if (!(await saveQuote())) return;
      if (quoteRow.billToken) {
        const qrResponse = await fetch(`/bill/${encodeURIComponent(quoteRow.billToken)}/qr?v=${Date.now()}`, { cache: "no-store" });
        if (qrResponse.ok) {
          const qrBlob = await qrResponse.blob();
          const reader = new FileReader();
          const qrData = await new Promise<string>((resolve, reject) => { reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(qrBlob); });
          setPngQrImage(qrData);
        }
      }
    // saveQuote updates React state asynchronously. Wait for the document to
    // render the saved quote before cloning it for the PNG export.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const source = document.getElementById("rental-paper"); if (!source) return;
    const clone = source.cloneNode(true) as HTMLElement;
    const originals = [source, ...Array.from(source.querySelectorAll<HTMLElement>("*"))];
    const copies = [clone, ...Array.from(clone.querySelectorAll<HTMLElement>("*"))];
    originals.forEach((element, index) => { const style = getComputedStyle(element); const declarations = Array.from(style).map(name => `${name}:${style.getPropertyValue(name)}`).join(";"); copies[index].setAttribute("style", declarations); });
    clone.style.width = `${source.offsetWidth}px`; clone.style.height = "auto";
    clone.querySelector<HTMLElement>(".rental-paper-wordmark")?.style.setProperty("min-width", "0");
    clone.querySelector<HTMLElement>(".rental-paper-wordmark img")?.style.setProperty("flex-shrink", "0");
    clone.querySelector<HTMLElement>(".rental-paper-wordmark > span")?.style.setProperty("min-width", "0");
    clone.querySelectorAll<HTMLElement>(".rental-paper-wordmark strong, .rental-paper-wordmark small, .rental-paper-title strong, .rental-paper-title small").forEach(element => {
      element.style.setProperty("display", "block");
      element.style.setProperty("white-space", "nowrap");
    });
    const width = source.offsetWidth, height = source.scrollHeight, scale = 2;
    try {
      const images = Array.from(clone.querySelectorAll<HTMLImageElement>("img"));
      await Promise.all(images.map(async image => {
        const sourceUrl = image.currentSrc || image.getAttribute("src") || "";
        if (!sourceUrl || sourceUrl.startsWith("data:")) return;
        try {
          const response = await fetch(`/api/admin/images/proxy?url=${encodeURIComponent(sourceUrl)}`, { cache: "no-store" });
          if (!response.ok) return;
          const blob = await response.blob();
          image.src = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob);
          });
          image.removeAttribute("srcset");
          image.removeAttribute("sizes");
        } catch {
          // Keep the original source when the image host does not allow fetching.
        }
      }));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">${new XMLSerializer().serializeToString(clone)}</div></foreignObject></svg>`;
      const image = new window.Image(); image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error("เบราว์เซอร์ไม่สามารถแปลงตัวอย่างเอกสารเป็นภาพได้")); });
      const canvas = document.createElement("canvas"); canvas.width = width * scale; canvas.height = height * scale;
      const context = canvas.getContext("2d"); if (!context) throw new Error("ไม่สามารถสร้างภาพได้"); context.drawImage(image, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("สร้างไฟล์ PNG ไม่สำเร็จ")), "image/png"));
      const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = `${quoteRow._id}-rental-summary.png`; link.click(); URL.revokeObjectURL(url);
    } catch { setError("แปลงภาพไม่สำเร็จ เบราว์เซอร์หรือรูปภายนอกไม่อนุญาตให้ส่งออก PNG กรุณาใช้ดาวน์โหลด PDF"); }
    } finally { setPngExporting(false); setPngQrImage(""); }
  }

  return <main className="admin-main bookings-page">
    <Dialog.Root open={!!deleteRow} onOpenChange={open => { if (!open && !busy) setDeleteRow(null); }}><Dialog.Portal><Dialog.Overlay className="admin-dialog-overlay"/><Dialog.Content className="admin-dialog booking-delete-dialog"><Dialog.Title>ยืนยันการลบคำขอ</Dialog.Title><Dialog.Description>ต้องการลบคำขอ {deleteRow?._id} ใช่หรือไม่? รายการที่ลบแล้วจะไม่สามารถกู้คืนได้</Dialog.Description><div className="booking-delete-actions"><button type="button" onClick={() => setDeleteRow(null)} disabled={!!busy}>ยกเลิก</button><button type="button" className="is-danger" onClick={deleteBooking} disabled={!!busy}>{busy ? "กำลังลบ…" : "ยืนยันลบ"}</button></div></Dialog.Content></Dialog.Portal></Dialog.Root>
    <header className="bookings-inbox-header">
      <div><span className="bookings-eyebrow">BOOKING INBOX</span><h1>คำขอจองจากหน้าร้าน</h1><p>คำขอใหม่ยังไม่ใช่การยืนยันจอง กรุณาตรวจสอบคิวและติดต่อยืนยันกับลูกค้า</p></div><Link href="/admin/bookings/new" className="bookings-new-button">+ สร้างรายการใหม่</Link>
      <div className="bookings-inbox-stats" aria-label="จำนวนคำขอตามสถานะ"><button type="button" className={filter === "all" ? "is-active" : ""} onClick={() => setFilter("all")}><span>ทั้งหมด</span><strong>{total.toLocaleString("th-TH")}</strong><small>รายการ</small></button>{statuses.map(status => <button type="button" key={status.key} className={filter === status.key ? "is-active is-" + status.key : "is-" + status.key} onClick={() => setFilter(status.key)}><span>{status.label}</span><strong>{(statusCounts[status.key] || 0).toLocaleString("th-TH")}</strong><small>รายการ</small></button>)}<button type="button" className={filter === "refund" ? "is-active is-refund" : refunds ? "is-refund has-alert" : "is-refund"} onClick={() => setFilter("refund")}><span>รอคืนมัดจำ</span><strong>{refunds.toLocaleString("th-TH")}</strong><small>รายการ</small></button><button type="button" className={filter === "late" ? "is-active is-late" : late ? "is-late has-danger" : "is-late"} onClick={() => setFilter("late")}><span>คืนช้า</span><strong>{late.toLocaleString("th-TH")}</strong><small>รายการ</small></button><button type="button" className={filter === "clash" ? "is-active is-late" : clash ? "is-late has-danger" : "is-late"} onClick={() => setFilter("clash")}><span>กระทบคิว</span><strong>{clash.toLocaleString("th-TH")}</strong><small>รายการ</small></button></div>
    </header>
    <div className="bookings-inbox-filters"><button type="button" className={filter === "damaged" ? "is-active is-damaged" : damaged ? "is-damaged has-danger" : "is-damaged"} onClick={() => setFilter("damaged")}>ชำรุด <b>{damaged}</b></button><button type="button" className={filter === "shipped" ? "is-active" : ""} onClick={() => setFilter("shipped")}>ส่งแล้ว <b>{statusCounts.shipped || 0}</b></button><button type="button" className={journey === "toShip" ? "is-active" : ""} onClick={() => { setJourney("toShip"); navigate({ page: 1, journey: "toShip" }); }}>รอจัดส่ง</button><button type="button" className={journey === "awaitingReturn" ? "is-active" : ""} onClick={() => { setJourney("awaitingReturn"); navigate({ page: 1, journey: "awaitingReturn" }); }}>รอส่งคืน</button><button type="button" className={journey === "returned" ? "is-active" : ""} onClick={() => { setJourney("returned"); navigate({ page: 1, journey: "returned" }); }}>รับคืนแล้ว</button></div>
    {error && <p className="admin-error" role="alert">{error}</p>}
    {notice && !error && <p className="admin-success" role="status">{notice}</p>}
    <div className="bookings-inbox-toolbar"><label className="bookings-search"><Icon name="search" /><input type="search" placeholder="ค้นหาเลขคำขอ ชื่อลูกค้า หรือสินค้า" value={query} onChange={event => setQuery(event.target.value)} onCompositionStart={() => setIsComposing(true)} onCompositionEnd={() => setIsComposing(false)} onKeyDown={event => { if (event.key === "Enter" && !isComposing) { event.preventDefault(); navigate({ page: 1, q: query }); } }} /></label><label className="bookings-period"><Icon name="calendar" /><select value={period} onChange={event => { const value = event.target.value; setPeriod(value); setCutoff(value === "all" ? "" : new Date(Date.now() - Number(value) * 86400000).toISOString()); }}><option value="all">ทุกช่วงเวลา</option><option value="7">7 วันล่าสุด</option><option value="30">30 วันล่าสุด</option></select></label><label className="bookings-period"><Icon name="delivery" /><select value={journeyDateType} aria-label="ประเภทวันที่" onChange={event => { setJourneyDateType(event.target.value); navigate({ page: 1, journeyDateType: event.target.value }); }}><option value="shipped">วันที่จัดส่งจริง</option><option value="returned">วันที่รับคืนจริง</option><option value="due">กำหนดคืน</option></select></label><label className="bookings-period"><Icon name="calendar" /><input type="date" value={journeyDate} aria-label="วันที่เดินทางของออเดอร์" onChange={event => { setJourneyDate(event.target.value); navigate({ page: 1, journeyDate: event.target.value }); }} /></label><button type="button" className="bookings-refresh" onClick={() => window.location.reload()} aria-label="รีเฟรชคำขอ"><Icon name="success" /></button></div>
    <div className="bookings-inbox-layout">
      <section className="bookings-inbox-list" aria-label="รายการคำขอจอง">
        <div className="bookings-inbox-filters"><button type="button" className={filter === "all" ? "is-active" : ""} onClick={() => setFilter("all")}>ทั้งหมด <b>{rows.length}</b></button>{statuses.map(status => <button type="button" key={status.key} className={filter === status.key ? "is-active" : ""} onClick={() => setFilter(status.key)}>{status.label} <b>{rows.filter(row => row.status === status.key).length}</b></button>)}<button type="button" className={filter === "refund" ? "is-active" : ""} onClick={() => setFilter("refund")}>รอคืนมัดจำ <b>{refunds}</b></button><button type="button" className={filter === "late" ? "is-active" : ""} onClick={() => setFilter("late")}>คืนช้า <b>{late}</b></button><button type="button" className={filter === "clash" ? "is-active" : ""} onClick={() => setFilter("clash")}>กระทบคิว <b>{clash}</b></button></div>
        <div className="bookings-inbox-rows">{visible.length ? pageRows.map(row => <button type="button" key={row._id} className={["bookings-inbox-row", isMessengerDelivery(row) ? "is-messenger-delivery" : "", detail?._id === row._id ? "is-selected" : ""].filter(Boolean).join(" ")} onClick={() => setDetailId(current => current === row._id ? null : row._id)} aria-pressed={detail?._id === row._id}>
          <span className="bookings-row-request"><strong>{row._id}</strong><small>{dateLabel(row.createdAt)}</small><small className={row.depositMode === "identity" || row.verification ? "is-identity" : "is-deposit"}>{row.depositMode === "identity" || row.verification ? "ไม่วางมัดจำ · ยืนยันตัวตนแทน" : "วางเงินมัดจำ"}</small></span>
          <span className="bookings-row-customer"><strong>{row.name}</strong><small>☎ ••• ••• {row.phone.slice(-4)}</small></span>
          <span className="bookings-row-product">{row.items[0]?.image && <Image unoptimized src={row.items[0].image} alt="" width={36} height={48} />}<span><strong>{row.items[0]?.sku || row.items[0]?.name || "สินค้า"}</strong><small>{row.items.length > 1 ? row.items.length + " รายการ" : row.items[0]?.name}</small></span></span>
          <span className="bookings-row-dates"><strong>{dateLabel(row.start)} – {dateLabel(lastUseDay(row))}</strong><small>{row.days + extendedDays(row)} วัน{extendedDays(row) ? ` (ต่อ +${extendedDays(row)})` : ""} | {(row.shipping?.label || methodLabel(row.method))}</small>{!row.shipment && row.status !== "cancelled" && (row.schedule?.ship === today || row.schedule?.ship === tomorrow) && <small className="bookings-row-urgent">{row.schedule.ship === today ? "ด่วน · ต้องจัดส่งวันนี้" : "ด่วน · จัดส่งพรุ่งนี้"}</small>}</span>
          <span className="bookings-row-money"><strong>{row.estimatedTotal === null ? "สอบถามราคา" : money(row.estimatedTotal) + " บาท"}</strong><small>ค่าส่ง {money(row.deliveryFee)} บาท{row.shipping?.discount ? ` (ลด ${money(row.shipping.discount)})` : ""}</small></span>
          <span className="bookings-row-status"><span className={"booking-request-status is-" + row.status}>{statusLabel(row.status)}</span>{row.slipReview && <small className="bookings-row-slip">สลิปรอตรวจ</small>}{row.status !== "cancelled" && rentalStage(row) !== "pending" && <small>{stageLabel(rentalStage(row), row.method)}</small>}{row.verification && row.status !== "cancelled" && <small className={`is-identity is-${row.verification.status}`}>ไม่วางมัดจำ · {verificationLabels[row.verification.status]}</small>}{awaitingRefund(row) && <small className="is-refund">รอโอนเงินมัดจำคืน</small>}{!!row.lateDays && <small className="is-clash">⏰ เลยกำหนดคืน {row.lateDays} วัน</small>}{!!row.risks?.length && <small className="is-clash">⚠️ กระทบคิวถัดไป</small>}{!!row.clashes?.length && <small className="is-clash">⚠️ คิวซ้อน</small>}</span>
        </button>) : <div className="bookings-inbox-empty"><Icon name="search" /><strong>ไม่พบคำขอจอง</strong><span>ลองเปลี่ยนคำค้นหาหรือตัวกรองสถานะ</span></div>}</div>
        <div className="bookings-inbox-list-footer"><span>{visible.length.toLocaleString("th-TH")} รายการ · หน้า {currentPage}/{pageCount}</span>{pageCount > 1 ? <nav className="bookings-pagination" aria-label="เปลี่ยนหน้าคำขอ"><button type="button" disabled={currentPage === 1} onClick={() => setPage(value => Math.max(1, value - 1))}>ก่อนหน้า</button><span>{currentPage} / {pageCount}</span><button type="button" disabled={currentPage === pageCount} onClick={() => setPage(value => Math.min(pageCount, value + 1))}>ถัดไป</button></nav> : <span>แสดงคำขอทั้งหมดแล้ว</span>}</div>
        {pageCount > 1 && <nav className="bookings-pagination bookings-pagination-numbered" aria-label="เปลี่ยนหน้าคำขอ">{paginationItems(currentPage, pageCount).map(item => typeof item === "number" ? <button type="button" key={item} className={item === currentPage ? "is-active" : ""} onClick={() => setPage(item)}>{item}</button> : <span key={item} aria-hidden="true">…</span>)}</nav>}
      </section>
      <aside className="bookings-detail-panel" aria-label="รายละเอียดคำขอจอง">{detail ? <>
        <div className="bookings-detail-heading"><div><span>รายละเอียดคำขอ</span><h2>{detail._id}</h2><small>สร้างคำขอ {dateLabel(detail.createdAt)}</small></div><div className="bookings-detail-heading-actions"><span className={"booking-request-status is-" + detail.status}>{statusLabel(detail.status)}</span></div></div>
        {detail.status !== "cancelled" && <div className="bookings-status-steps" aria-label="ความคืบหน้าคำขอ">{statuses.slice(0, 3).map((status, index) => <div key={status.key} className={statuses.findIndex(item => item.key === detail.status) >= index ? "is-current" : ""}><span>{index + 1}</span><small>{status.label}</small></div>)}</div>}
        <div className="bookings-detail-section"><Icon name="users" /><div><h3>ข้อมูลลูกค้า</h3><strong>{detail.name}</strong><a href={"tel:" + detail.phone.replace(/[^+\d]/g, "")}>{detail.phone}</a>{detail.address && <p>{detail.address}</p>}{safeUrl(detail.pin) && <a href={safeUrl(detail.pin)} target="_blank" rel="noopener noreferrer">เปิดหมุดแผนที่</a>}</div></div>
        <div className="bookings-detail-section"><Icon name="calendar" /><div><h3>ช่วงวันเช่า</h3><strong>{dateLabel(detail.start)} – {dateLabel(detail.end)}</strong><p>{detail.days} วัน | {(detail.shipping?.label || methodLabel(detail.method))}</p>{detail.method === "messenger" && detail.delivery && <p className="bookings-line-state">{detail.delivery.error ? `ค่าส่งแมส: คำนวณอัตโนมัติไม่ได้ (${detail.delivery.error})` : `ค่าส่งแมส ${money(detail.delivery.fee ?? 0)} บาท · ${detail.delivery.km} กม.${detail.delivery.inBill ? " · รวมในบิล" : " · ลูกค้าจ่ายแมสปลายทาง"}`}</p>}</div></div>
        <div className="bookings-detail-section"><Icon name="box" /><div><h3>สินค้า</h3><div className="bookings-detail-products">{detail.items.map((item, index) => <div key={`${item.id}:${item.variantId || "legacy"}:${index}`}>{item.image && <Image unoptimized src={item.image} alt="" width={44} height={56} />}<span><strong>{item.sku || item.name}</strong><small>{item.name}{item.color || item.size ? ` · ${item.color || ""}${item.color && item.size ? " / " : ""}${item.size || ""}` : ""}</small></span></div>)}</div></div></div>
        <div className="bookings-detail-section"><Icon name="booking" /><div className="bookings-detail-amount"><h3>ยอดประมาณการ</h3><strong>{detail.estimatedTotal === null ? "สอบถามราคา" : money(detail.estimatedTotal) + " บาท"}</strong><p>ค่าจัดส่ง {money(detail.deliveryFee)} บาท{detail.shipping?.discount ? ` · ส่วนลดค่าส่ง ${money(detail.shipping.discount)} บาท (โปรส่งฟรี)` : ""}</p>{detail.penalties?.map(item => <p className="bookings-penalty-line" key={item.id}>ค่าปรับ {money(item.amount)} บาท · {item.reason}</p>)}</div></div>
        {detail.discountCode && <div className="bookings-detail-section"><Icon name="booking" /><div><h3>โค้ดส่วนลดจากลูกค้า</h3><strong>{detail.discountCode}</strong><p>ระบบตรวจสอบโค้ดแล้ว ร้านจะนำไปคำนวณในใบสรุป</p></div></div>}
        {detail.note && <div className="bookings-detail-section"><Icon name="chat" /><div><h3>หมายเหตุจากลูกค้า</h3><p>{detail.note}</p></div></div>}
        <div className="bookings-detail-section bookings-detail-status"><Icon name="sliders" /><div><h3>สถานะคำขอ</h3><select value={detail.status} disabled={busy === detail._id} onChange={event => update(detail._id, event.target.value)} aria-label="อัปเดตสถานะคำขอ">{statuses.map(status => <option key={status.key} value={status.key}>{status.label}</option>)}</select></div></div>
        <div className="bookings-detail-section bookings-detail-bill"><Icon name="payment" /><div><h3>บิลและการชำระเงิน</h3><p>ส่งลิงก์บิลให้ลูกค้าทาง LINE หลังลูกค้าแจ้งเบอร์โทร</p><span className={"bookings-pay-badge is-" + (detail.payment || "unpaid")}>{detail.payment === "paid" ? "ชำระแล้ว" : "รอชำระ"}</span><p className={"bookings-line-state" + (detail.lineLinked ? " is-linked" : "")}>{detail.lineLinked ? <>LINE: เชื่อมแล้ว{detail.lineName && <> · {detail.lineChatUrl ? <a href={detail.lineChatUrl} target="_blank" rel="noopener noreferrer">{detail.lineName}</a> : detail.lineName}</>}{detail.lineSentAt && <> · ส่งบิลแล้ว {dateLabel(detail.lineSentAt)}</>}</> : "LINE: รอลูกค้าส่งเลขที่คำขอหรือเบอร์โทรในแชท"}</p><div className="bookings-line-chat-editor"><input aria-label="ลิงก์แชท LINE ของลูกค้า" value={detail.lineChatUrl || ""} placeholder="วางลิงก์จาก LINE OA Manager" onChange={event => setRows(current => current.map(item => item._id === detail._id ? { ...item, lineChatUrl: event.target.value } : item))} /><button type="button" disabled={busy === detail._id} onClick={() => saveLineChatUrl(detail)}>บันทึกลิงก์แชท</button></div>{detail.lineChatUrl && !detail.lineName && <p className="bookings-line-chat-link"><a href={detail.lineChatUrl} target="_blank" rel="noopener noreferrer">เปิดแชท LINE ของลูกค้า</a></p>}<div className="bookings-bill-buttons"><button type="button" disabled={busy === detail._id} onClick={() => copyBillLink(detail)}>{copied === detail._id ? "คัดลอกแล้ว ✓" : "คัดลอกลิงก์บิล"}</button><button type="button" disabled={busy === detail._id || !detail.lineLinked} onClick={() => sendLine(detail)}>{detail.lineSentAt ? "ส่งบิลทาง LINE อีกครั้ง" : "ส่งบิลทาง LINE"}</button>{detail.billToken && <a href={"/bill/" + detail.billToken} target="_blank" rel="noopener noreferrer">เปิดดูบิล</a>}{canPay && <button type="button" disabled={busy === detail._id} onClick={() => setPayForm({ id: detail._id, paid: detail.payment !== "paid", day: thaiToday(), reason: "" })}>{detail.payment === "paid" ? "ยกเลิกสถานะชำระแล้ว" : "ยืนยันว่าชำระแล้ว"}</button>}</div>
          {detail.payment === "paid" && detail.paidAt && <p className="bookings-line-state is-linked">ชำระเมื่อ {dateLabel(detail.paidAt)} · ลงรายรับค่าเช่า ค่าส่ง และแยกเงินมัดจำแล้ว</p>}
          {payForm?.id === detail._id && <div className="bookings-inline-form">{payForm.paid
            ? <><p className="is-wide">ระบบจะลงรายรับค่าเช่า {money(detail.quote?.rental ?? 0)} และค่าส่ง {money(detail.quote?.shipping ?? 0)} บาท ส่วนเงินมัดจำ {money(detail.quote?.deposit ?? 0)} บาท จะเก็บแยกไว้รอคืนลูกค้า</p><label>วันที่รับเงิน<input type="date" value={payForm.day} max={thaiToday()} onChange={event => setPayForm({ ...payForm, day: event.target.value })} /></label></>
            : <label className="is-wide">เหตุผลที่ยกเลิกสถานะชำระ<input value={payForm.reason} maxLength={300} onChange={event => setPayForm({ ...payForm, reason: event.target.value })} placeholder="เช่น กดยืนยันผิดรายการ / สลิปไม่ถูกต้อง" /></label>}
            <div><button type="button" disabled={busy === detail._id} onClick={() => setPayForm(null)}>ยกเลิก</button><button type="button" className="is-primary" disabled={busy === detail._id || (!payForm.paid && !payForm.reason.trim())} onClick={setPaid}>{payForm.paid ? "ยืนยันรับชำระ" : "ยืนยันยกเลิก"}</button></div></div>}
        </div></div>
        {canPay && <SlipPanel key={`slips-${detail._id}`} bookingId={detail._id} deposit={detail.quote?.deposit || 0} onChange={patch => setRows(current => current.map(item => item._id === detail._id ? { ...item, ...patch } : item))} />}
        {detail.status !== "cancelled" && <BookingModifyPanel key={`modify-${detail._id}`} row={detail} />}
        <BookingFulfillment key={detail._id} row={detail} permissions={permissions} unitChoices={choices} finePerDay={finePerDay} onChange={patch => setRows(current => current.map(item => item._id === detail._id ? { ...item, ...patch } as RequestRow : item))} />
        <div className="bookings-detail-actions"><Link href="/admin/availability" className="bookings-detail-primary"><Icon name="calendar" />ตรวจสอบคิวว่าง</Link><div><a href={"tel:" + detail.phone.replace(/[^+\d]/g, "")}><Icon name="chat" />โทรหาลูกค้า</a><button type="button" onClick={() => openQuote(detail)}><Icon name="booking" />ดูใบสรุป</button></div>{detail.status !== "cancelled" ? <button type="button" className="bookings-detail-cancel" disabled={busy === detail._id} onClick={() => update(detail._id, "cancelled")}>ยกเลิกคำขอ</button> : <button type="button" className="bookings-detail-delete" disabled={busy === detail._id} onClick={() => setDeleteRow(detail)}>ลบคำขอนี้</button>}</div>
        {detail.status === "new" && <p className="bookings-detail-warning"><Icon name="help" />ตรวจสอบคิวก่อนยืนยันคำขอ</p>}
      </> : <div className="bookings-detail-placeholder"><Icon name="booking" /><strong>เลือกรายการเพื่อดูรายละเอียด</strong></div>}</aside>
    </div>
    <Dialog.Root open={!!quoteRow} onOpenChange={open => { if (!open && !savingQuote && !pngExporting) setQuoteRow(null); }}><Dialog.Portal><Dialog.Overlay className="admin-dialog-overlay quote-overlay"/><Dialog.Content className="admin-dialog quote-dialog"><Dialog.Close className="admin-dialog-close" aria-label="ปิดใบสรุป" disabled={savingQuote || pngExporting}><Icon name="close" /></Dialog.Close><Dialog.Title>ใบสรุปก่อนชำระเงิน</Dialog.Title><Dialog.Description>{quoteRow?.extensions?.some(item => item.status === "unpaid" && item.awaitingQuoteReview) ? "ตรวจสอบยอดส่วนต่างในใบสรุป แล้วกดบันทึกราคาเพื่อส่งบิลและ QR Code ให้ลูกค้าทาง LINE" : "กรอกข้อมูลให้ครบ แล้วตรวจตัวอย่างเอกสารตามแบบร้าน"}</Dialog.Description>{quoteRow && quote && <><div className="quote-editor">{!canPrice && <p className="quote-editor-wide bookings-line-state">บัญชีนี้ดูใบสรุปได้ แต่ไม่มีสิทธิ์แก้ไขราคา</p>}<label>โค้ดส่วนลด<input readOnly={!canPrice} value={quote.discountCode || ""} placeholder="ถ้ามี" autoCapitalize="characters" onChange={event => setQuote({ ...quote, discountCode: event.target.value.trim().toUpperCase() })}/><small>คำนวณส่วนลดตอนกดบันทึก</small></label><label>ค่าเช่ารวม (ก่อนส่วนลด)<input readOnly={!canPrice || !!quoteRow?.extensions?.some(item => item.status === "unpaid" && item.awaitingQuoteReview)} type="number" min="0" value={quote.rentalBeforeDiscount ?? quote.rental} onChange={event => { const before = Number(event.target.value); setQuote({ ...quote, rentalBeforeDiscount: before, rental: Math.max(0, Math.round((before - before * (quote.discountPercent || 0) / 100) * 100) / 100), discountAmount: Math.round(before * (quote.discountPercent || 0) / 100 * 100) / 100 }); }}/></label><label>เงินมัดจำ<input readOnly={!canPrice || !!quoteRow?.extensions?.some(item => item.status === "unpaid" && item.awaitingQuoteReview)} type="number" min="0" value={quote.deposit} onChange={event => setQuote({ ...quote, deposit: Number(event.target.value) })}/></label><label>ค่าจัดส่ง<input readOnly={!canPrice || !!quoteRow?.extensions?.some(item => item.status === "unpaid" && item.awaitingQuoteReview)} type="number" min="0" value={quote.shipping} onChange={event => setQuote({ ...quote, shipping: Number(event.target.value) })}/></label><label>ธนาคาร<input readOnly={!canPrice} value={quote.bank} onChange={event => setQuote({ ...quote, bank: event.target.value })}/></label><label>ชื่อบัญชี<input readOnly={!canPrice} value={quote.accountName} onChange={event => setQuote({ ...quote, accountName: event.target.value })}/></label><label>เลขบัญชี<input readOnly={!canPrice} value={quote.accountNumber} onChange={event => setQuote({ ...quote, accountNumber: event.target.value })}/></label><label className="quote-editor-wide">ลิงก์ QR<input readOnly={!canPrice} value={quote.qrImage} placeholder="https://…" onChange={event => setQuote({ ...quote, qrImage: event.target.value })}/></label><label>ที่อยู่ส่งคืน<input readOnly={!canPrice} value={quote.returnAddress} onChange={event => setQuote({ ...quote, returnAddress: event.target.value })}/></label><label>เบอร์โทรร้าน<input readOnly={!canPrice} value={quote.returnPhone} onChange={event => setQuote({ ...quote, returnPhone: event.target.value })}/></label><label>วิธีส่งคืน<input readOnly={!canPrice} value={quote.returnMethod} onChange={event => setQuote({ ...quote, returnMethod: event.target.value })}/></label></div><RentalDocument row={quoteRow} quote={quote} store={store} qrPending={!pngExporting && !safeUrl(quote.qrImage)} qrImageOverride={pngQrImage} /><div className="quote-actions"><button type="button" onClick={printQuote} disabled={savingQuote || pngExporting}>เปิด / ดาวน์โหลด PDF</button><button type="button" onClick={downloadPng} disabled={savingQuote || pngExporting}>ดาวน์โหลด PNG</button>{canPrice && <button type="button" onClick={saveQuote} disabled={savingQuote || pngExporting}>{savingQuote ? "กำลังบันทึก…" : "บันทึกราคา"}</button>}</div></>}</Dialog.Content><div className="rental-print-only" aria-hidden="true">{quoteRow && quote && <RentalDocument row={quoteRow} quote={quote} store={store} printOnly />}</div></Dialog.Portal></Dialog.Root>
  </main>;
}
