"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { Slip2goAccount } from "@/lib/slip2go-settings";
import "./slip2go-settings.css";

type Usage = { ok: true; account: Slip2goAccount } | { ok: false; error: string } | null;
const n = (value: number) => value.toLocaleString("th-TH", { maximumFractionDigits: 2 });
const dateText = (iso: string) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? "-" : date.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" }); };
const daysLeft = (iso: string) => Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);

type Status = { configured: boolean; source: "admin" | "env" | "none"; masked: string; apiUrl: string };
const defaultUrl = "https://connect.slip2go.com";
const customUrl = (status: Status) => status.apiUrl === defaultUrl ? "" : status.apiUrl;

export default function Slip2goSettings({ initial, initialUsage }: { initial: Status; initialUsage: Usage }) {
  const [status, setStatus] = useState(initial);
  const [secretKey, setSecretKey] = useState(""); const [apiUrl, setApiUrl] = useState(customUrl(initial)); const [show, setShow] = useState(false);
  const [usage, setUsage] = useState<Usage>(initialUsage); const [loadingUsage, setLoadingUsage] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  async function send(body: Record<string, unknown>, done: string) {
    setError(""); setNotice(""); setBusy(true);
    try {
      const response = await fetch("/api/admin/slip2go-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกไม่สำเร็จ");
      setStatus(data.status); setUsage(data.usage ?? null); setApiUrl(customUrl(data.status)); setSecretKey(""); setShow(false); setNotice(done);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "บันทึกไม่สำเร็จ"); } finally { setBusy(false); }
  }
  async function refreshUsage() {
    setLoadingUsage(true);
    try { const response = await fetch("/api/admin/slip2go-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "account" }) }); const data = await response.json(); setUsage(response.ok ? data.usage : { ok: false, error: data.error || "โหลดไม่สำเร็จ" }); }
    catch { setUsage({ ok: false, error: "โหลดไม่สำเร็จ" }); } finally { setLoadingUsage(false); }
  }
  const save = (event: FormEvent) => { event.preventDefault(); void send({ ...(secretKey.trim() ? { secretKey } : {}), apiUrl: apiUrl.trim() }, "บันทึกแล้ว ใช้งานได้ทันที"); };
  const changed = !!secretKey.trim() || apiUrl.trim() !== customUrl(status);
  const sourceText = status.source === "admin" ? "ตั้งค่าจากหลังบ้าน" : status.source === "env" ? "ใช้ค่าจากเซิร์ฟเวอร์ (SLIP2GO_SECRET_KEY) บันทึก key ที่นี่เพื่อใช้แทน" : "";
  return <main className="admin-main rental-pricing-page">
    <header className="rental-pricing-header"><span className="rental-pricing-eyebrow">SLIP VERIFICATION</span><h1>ตั้งค่า Slip2Go</h1><p>เชื่อมระบบตรวจสลิปอัตโนมัติ ลูกค้าแนบสลิปในหน้าบิลแล้วระบบตรวจกับธนาคารให้</p></header>
    <div className="s2g">
      <section className={`s2g-hero${status.configured ? " is-on" : ""}`} role="status">
        <div className="s2g-state"><i className="s2g-dot" aria-hidden /><div>
          <strong>{status.configured ? "เปิดตรวจสลิปอัตโนมัติอยู่" : "ยังไม่ได้ตั้งค่า"}</strong>
          <span>{status.configured ? <>Key: <code>{status.masked}</code>{sourceText && <> · {sourceText}</>}</> : "ลูกค้าจะถูกขอให้ส่งสลิปทาง LINE แทน"}</span>
        </div></div>
        <span className="s2g-pill">{status.configured ? "ใช้งานอยู่" : "ปิดอยู่"}</span>
      </section>
      {status.configured && <section className="s2g-card s2g-usage">
        <div className="s2g-usage-head"><h2>โทเคนคงเหลือ</h2><button type="button" onClick={() => void refreshUsage()} disabled={loadingUsage}>{loadingUsage ? "กำลังโหลด…" : "รีเฟรช"}</button></div>
        {usage?.ok ? (() => { const a = usage.account, pct = a.tokenLimit > 0 ? Math.max(0, Math.min(100, a.tokenRemaining / a.tokenLimit * 100)) : 0, left = a.expiresAt ? daysLeft(a.expiresAt) : null, low = pct <= 15 || a.tokenRemaining <= 0; return <>
          <div className="s2g-meter"><strong className={low ? "is-low" : ""}>{n(a.tokenRemaining)}</strong><span>/ {n(a.tokenLimit)} โทเคน</span></div>
          <div className="s2g-bar" role="progressbar" aria-valuemin={0} aria-valuemax={a.tokenLimit} aria-valuenow={a.tokenRemaining}><i className={low ? "is-low" : ""} style={{ width: `${pct}%` }} /></div>
          {low && <p className="admin-error" role="alert" style={{ margin: "12px 0 0" }}>โทเคนใกล้หมด{a.creditRemaining > 0 ? " ระบบจะตัดจากเครดิตต่อ" : " ลูกค้าจะแนบสลิปในบิลไม่ได้เมื่อหมด"} กรุณาต่อแพ็กเกจหรือเติมเครดิตที่ Slip2Go</p>}
          <dl className="s2g-facts">
            <div><dt>แพ็กเกจ</dt><dd>{a.package || "-"}</dd></div>
            <div><dt>หมดอายุ</dt><dd>{a.expiresAt ? dateText(a.expiresAt) : "-"}{left !== null && <small className={left <= 7 ? "is-low" : ""}> {left < 0 ? "หมดอายุแล้ว" : `อีก ${left} วัน`}</small>}</dd></div>
            <div><dt>เครดิตคงเหลือ</dt><dd>{n(a.creditRemaining)}</dd></div>
            <div><dt>ตรวจได้อีกประมาณ</dt><dd>{n(a.estimatedSlips)} สลิป</dd></div>
          </dl>
        </>; })() : <p className="s2g-usage-error">{usage ? usage.error : "กดรีเฟรชเพื่อดูโทเคนคงเหลือ"}</p>}
      </section>}
      <div className="s2g-grid">
        <form className="s2g-card" onSubmit={save} autoComplete="off">
          <h2>{status.configured ? "เปลี่ยน Secret key" : "ใส่ Secret key"}</h2>
          <p>คัดลอกจาก Slip2Go → API Connect → Authentication แล้ววางด้านล่าง</p>
          <div className="s2g-form">
            <label className="s2g-field">Secret key
              <span className="s2g-input"><input type={show ? "text" : "password"} value={secretKey} onChange={event => setSecretKey(event.target.value)} placeholder={status.configured ? "เว้นว่างไว้ถ้าไม่ต้องการเปลี่ยน" : "วาง Secret key ที่นี่"} maxLength={500} autoComplete="new-password" spellCheck={false} /><button type="button" onClick={() => setShow(!show)}>{show ? "ซ่อน" : "แสดง"}</button></span>
              <small>เก็บในฐานข้อมูล และจะไม่แสดงเต็มอีกหลังบันทึก</small>
            </label>
            <label className="s2g-field">API URL <small>(ไม่บังคับ)</small>
              <span className="s2g-input"><input type="url" value={apiUrl} onChange={event => setApiUrl(event.target.value)} placeholder={defaultUrl} maxLength={300} /></span>
              <small>ปล่อยว่างเพื่อใช้ค่าปกติของ Slip2Go</small>
            </label>
            {error && <p className="admin-error" role="alert" style={{ margin: 0 }}>{error}</p>}
            {notice && <p className="admin-success" role="status" style={{ margin: 0 }}><Icon name="success" /> {notice}</p>}
            <div className="s2g-actions">
              {status.source === "admin" ? <button type="button" className="s2g-remove" disabled={busy} onClick={() => { if (confirm("ลบ Secret key ที่ตั้งไว้? ลูกค้าจะแนบสลิปในบิลไม่ได้จนกว่าจะตั้งค่าใหม่")) void send({ clear: true }, "ลบ key แล้ว"); }}>ลบ key</button> : <span />}
              <Button type="submit" variant="primary" disabled={busy || !changed}>{busy ? "กำลังบันทึก…" : "บันทึก"}</Button>
            </div>
          </div>
        </form>
        <aside className="s2g-card">
          <h2>ระบบทำงานอย่างไร</h2>
          <p>ตรวจสลิปแบบอัตโนมัติ ไม่ต้องรอแอดมิน</p>
          <ol className="s2g-steps">
            <li><b>ลูกค้าแนบสลิป</b>ในหน้าบิลหลังโอนเงิน</li>
            <li><b>Slip2Go ตรวจกับธนาคาร</b>เช็กยอด บัญชีร้าน และสลิปซ้ำ</li>
            <li><b>ผ่านแล้วยืนยันชำระทันที</b>ถ้าไม่ผ่านจะเข้าคิว &ldquo;สลิปรอตรวจ&rdquo; ให้แอดมินตัดสิน</li>
          </ol>
          <p className="s2g-note">การตรวจแต่ละครั้งหักโทเคนของ Slip2Go ระบบจึงจำกัดจำนวนครั้งต่อบิล</p>
        </aside>
      </div>
    </div>
  </main>;
}
