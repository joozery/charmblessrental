import { database } from "@/lib/mongodb";
import { requireAdmin, sameOrigin } from "@/lib/admin-auth";
import { isReturnMethod } from "@/lib/schedule";
import { addDays } from "@/lib/schedule";
import { adminUseQueue } from "@/lib/admin-availability";

const day = (value: string | null) => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
export async function GET(request: Request) {
  // Same-origin GET fetches may omit Origin; a supplied Origin must still match.
  if (request.headers.get("origin") && !sameOrigin(request)) return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const auth = await requireAdmin("bookings"); if (auth.error) return auth.error;
  const url = new URL(request.url), start = url.searchParams.get("start"), end = url.searchParams.get("end"), returnMethod = url.searchParams.get("returnMethod") || "parcel", exceptId = url.searchParams.get("bookingId") || undefined, variantId = url.searchParams.get("variantId") || undefined;
  const ids = (url.searchParams.get("ids") || "").split(",").map(Number).filter(Number.isSafeInteger);
  if (!day(start) || !day(end) || end! < start! || !ids.length || !isReturnMethod(returnMethod)) return Response.json({ error: "ช่วงวันหรือรายการสินค้าไม่ถูกต้อง" }, { status: 400 });
  const db = await database();
  const historicalEdit = exceptId ? !!(await db.collection<{ _id: string; returned?: unknown }>("bookingRequests").findOne({ _id: exceptId }, { projection: { _id: 1, returned: 1 } }))?.returned : false;
  const products = await db.collection<{ id: number; stock?: number; gapDays?: number | null; units?: { variantId?: string; status: string }[] }>("products").find({ id: { $in: ids }, active: { $ne: false }, stock: { $gt: 0 } }, { projection: { _id: 0, id: 1, stock: 1, gapDays: 1, units: 1 } }).toArray();
  const availability = Object.fromEntries(await Promise.all(products.map(async product => {
    if (historicalEdit) {
      const stock = variantId ? (product.units || []).filter(unit => unit.variantId === variantId && unit.status !== "unavailable" && unit.status !== "retired").length : product.stock ?? 0;
      return [product.id, stock] as const;
    }
    const queue = await adminUseQueue(db, product.id, start!, addDays(end!, 1), exceptId, variantId || undefined);
    return [product.id, Math.min(product.stock ?? 0, ...queue.map(item => item.remaining))] as const;
  })));
  return Response.json({ availability }, { headers: { "Cache-Control": "private, no-store" } });
}
