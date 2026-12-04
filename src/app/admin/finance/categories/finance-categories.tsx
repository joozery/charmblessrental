"use client";
import { useState } from "react";
import { Dialog } from "radix-ui";

type Category = { _id: string; type: "income" | "expense"; label: string; active: boolean };
export default function FinanceCategories({ initialCategories }: { initialCategories: Category[] }) {
  const [rows, setRows] = useState<Category[]>(initialCategories), [type, setType] = useState<Category["type"]>("income"), [label, setLabel] = useState(""), [error, setError] = useState("");
  async function add() { setError(""); const r = await fetch("/api/admin/finance/categories", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, label }) }); const data = await r.json().catch(() => ({})); if (!r.ok) return setError(data.error || "เพิ่มไม่สำเร็จ"); setRows(current => [...current, data.category]); setLabel(""); }
  async function toggle(id: string) { const r = await fetch("/api/admin/finance/categories", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "toggle", id }) }); const data = await r.json().catch(() => ({})); if (r.ok) setRows(current => current.map(row => row._id === id ? data.category : row)); else setError(data.error || "เปลี่ยนสถานะหมวดหมู่ไม่สำเร็จ"); }
  return <>
    <Dialog.Root>
      <Dialog.Trigger asChild><button type="button" className="finance-category-trigger">จัดการหมวดหมู่</button></Dialog.Trigger>
      <Dialog.Portal><Dialog.Overlay className="admin-dialog-overlay" /><Dialog.Content className="admin-dialog finance-category-dialog">
        <Dialog.Title>จัดการหมวดหมู่การเงิน</Dialog.Title><Dialog.Description>เพิ่มหมวดหมู่รายรับ/รายจ่าย หรือปิดใช้งานหมวดหมู่ที่ไม่ใช้แล้ว</Dialog.Description>
        <form className="finance-category-form" onSubmit={event => { event.preventDefault(); void add(); }}><label>ประเภท<select value={type} onChange={event => setType(event.target.value as Category["type"])}><option value="income">รายรับ</option><option value="expense">รายจ่าย</option></select></label><label>ชื่อหมวดหมู่<input value={label} maxLength={80} onChange={event => setLabel(event.target.value)} placeholder="เช่น ค่าซักรีด" required /></label><button type="submit">เพิ่มหมวดหมู่</button></form>
        {error && <p className="finance-error" role="alert">{error}</p>}
        <div className="finance-category-groups">{(["income", "expense"] as const).map(group => <section key={group}><h3>{group === "income" ? "หมวดหมู่รายรับ" : "หมวดหมู่รายจ่าย"}</h3><div className="finance-category-list">{rows.filter(row => row.type === group).map(row => <div key={row._id}><span>{row.label}<small>{row.active ? "ใช้งาน" : "ปิดใช้งาน"}</small></span><button type="button" onClick={() => void toggle(row._id)}>{row.active ? "ปิดใช้งาน" : "เปิดใช้งาน"}</button></div>)}</div></section>)}</div>
        <Dialog.Close className="admin-dialog-close" aria-label="ปิด"><span aria-hidden="true">×</span></Dialog.Close>
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>
  </>;
}
