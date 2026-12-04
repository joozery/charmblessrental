import { randomUUID } from "node:crypto";
import { requireAdmin, sameOrigin } from "@/lib/admin-auth";
import { database } from "@/lib/mongodb";
import { financeCategories, getFinanceCategories } from "@/lib/finance";

export async function GET() {
  const auth = await requireAdmin("finance"); if (auth.error) return auth.error;
  return Response.json({ categories: await getFinanceCategories(await database()) });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const auth = await requireAdmin("finance"); if (auth.error) return auth.error;
  const body = await request.json().catch(() => null) as { action?: string; type?: string; label?: string; id?: string } | null;
  const db = await database(), collection = financeCategories(db);
  if (body?.action === "toggle" && typeof body.id === "string") {
    const row = await collection.findOne({ _id: body.id }); if (!row) return Response.json({ error: "ไม่พบหมวดหมู่" }, { status: 404 });
    await collection.updateOne({ _id: row._id }, { $set: { active: !row.active, updatedAt: new Date() } });
    return Response.json({ category: { ...row, active: !row.active } });
  }
  const type = body?.type === "expense" ? "expense" : body?.type === "income" ? "income" : "";
  const label = typeof body?.label === "string" ? body.label.trim().slice(0, 80) : "";
  if (!type || !label) return Response.json({ error: "กรุณาระบุประเภทและชื่อหมวดหมู่" }, { status: 400 });
  if (await collection.findOne({ type, label })) return Response.json({ error: "มีหมวดหมู่นี้แล้ว" }, { status: 409 });
  const now = new Date(), category = { _id: randomUUID(), type, label, active: true, createdAt: now, updatedAt: now } as const;
  await collection.insertOne(category);
  return Response.json({ category }, { status: 201 });
}
