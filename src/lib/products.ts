import { effectivePricing, effectiveVariantPricing, type ExtraDayRates, type RentalPricing } from "./pricing";
export type Product = {
  id: number; name: string; thai: string; category: string; color: string;
  dailyRate: number | null; image: string; images: string[]; tag: string; description: string;
  active?: boolean; stock?: number; size?: string; deposit?: number | null; depositRequired?: boolean; deletedAt?: Date | string;
  legacyId?: string; sku?: string; cost?: number | null; legacyRevenue?: number | null;
  legacyProfit?: number | null; inventoryStatus?: string; notes?: string; imageStatus?: string;
  legacySkus?: string[];
  mergedIntoId?: number; mergedIntoSku?: string;
  units?: ProductUnit[];
  // customPricing is the admin-set table for this product; pricing is what the storefront charges (custom, legacy daily rate or the shop table).
  customPricing?: RentalPricing | null; pricing?: RentalPricing | null;
  // Lowest parcel fee when this item is in the order, for bulky items (The North Face 80).
  shippingFee?: number | null;
  gapDays?: number | null;
  // Colour/size options of one product; each piece (unit) belongs to one of them through `variantId`.
  variants?: ProductVariant[];
};
export type ProductVariant = { id: string; color: string; colorCode?: string; size: string; images: string[]; stock?: number; cost?: number | null; customPricing?: RentalPricing | null; pricing?: RentalPricing | null };
// One physical piece of a product. `sku` is the piece code (A0002-03); the product's `sku` is the code shared by its pieces (A0002).
// After a rental a piece goes inspection → washing (or repair) → available; only "available" may be sent to the next customer.
export type UnitStatus = "available" | "rented" | "inspection" | "washing" | "repair" | "unavailable" | "retired";
export type ProductUnit = {
  sku: string; cost: number | null; status: UnitStatus; note: string; addedAt: Date | string | null;
  legacyProductId?: number; legacyId?: string; legacyRevenue?: number | null; legacyProfit?: number | null; image?: string;
  variantId?: string;
};
export const unitStatusLabels: Record<UnitStatus, string> = { available: "พร้อมเช่า", rented: "อยู่กับลูกค้า", inspection: "รอตรวจสภาพ", washing: "รอซัก", repair: "รอซ่อม / ชำรุด", unavailable: "ไม่พร้อมเช่า", retired: "เลิกใช้แล้ว" };
export const prepStatuses: UnitStatus[] = ["inspection", "washing", "repair"];
// Pieces the shop still rents out, even while one is with a customer or being cleaned; the storefront lists a product while it has any.
export const inService = (status: UnitStatus) => status !== "unavailable" && status !== "retired";
// Products saved before pieces existed count as a single piece.
export function unitsOf(p: Product): ProductUnit[] {
  return Array.isArray(p.units) ? p.units : [{ sku: p.sku || "", cost: p.cost ?? null, status: p.active === false ? "unavailable" : "available", note: "", addedAt: null, legacyProductId: p.id, legacyId: p.legacyId, legacyRevenue: p.legacyRevenue ?? null, legacyProfit: p.legacyProfit ?? null }];
}
export const variantsOf = (p: Product): ProductVariant[] => p.variants?.length ? p.variants : [{ id: "legacy", color: p.color || "", size: p.size || "", images: p.images || [] }];
export const variantOf = (p: Product, variantId?: string) => variantsOf(p).find(variant => variant.id === variantId) || variantsOf(p)[0];
export const unitsForVariant = (p: Product, variantId?: string) => {
  const target = variantId || variantsOf(p)[0]?.id;
  const units = unitsOf(p);
  return units.filter(unit => target === "legacy" ? !unit.variantId || unit.variantId === "legacy" : unit.variantId === target);
};
// Variant stock must come from units assigned to that variant; aggregate stock cannot be copied to every colour.
type StockProduct = Pick<Product, "stock" | "variants" | "units">;
export const stockForVariant = (p: StockProduct, variantId?: string) => {
  const units = p.units || [];
  // For variant products, the physical units are the source of truth for the
  // aggregate too. The stored product.stock can be stale after older imports,
  // which made the unfiltered availability view report zero while a variant
  // view (which already counted units) was correct.
  if (!variantId || variantId === "legacy") return p.variants?.length ? units.filter(unit => inService(unit.status)).length : p.stock ?? units.filter(unit => !unit.variantId && inService(unit.status)).length;
  return units.filter(unit => unit.variantId === variantId && inService(unit.status)).length;
};
export const categoryLabels: Record<string, string> = {
  dress: "ชุดออกงาน", winter: "เสื้อกันหนาว", jacket: "แจ็กเก็ต", boots: "รองเท้า",
  ...Object.fromEntries(["ชุดเซ็ต", "ขนเฟอร์", "เสื้อ", "หนัง", "ชุดเดรส", "สเวตเตอร์", "กางเกง", "JACKET", "ผ้าพันคอ", "กระเป๋า", "กล้อง", "รองเท้า", "หมวก", "กระโปรง", "โปรโมชั่น", "ฝากร้าน", "ค่าปรับ", "เครดิต", "การจ่ายเงิน"].map(c => [c,c])),
};
export function publicProduct(p: Product, shopPricing?: RentalPricing | null, extras?: ExtraDayRates): Product {
  const variants = variantsOf(p).map(variant => { const publicVariant = { ...variant, pricing: effectiveVariantPricing(p, variant, shopPricing, extras) }; delete publicVariant.cost; delete publicVariant.customPricing; return { ...publicVariant, images: variant.images.length ? variant.images : p.images, stock: stockForVariant(p, variant.id) }; });
  const colors = [...new Set(variants.map(variant => variant.color).filter(Boolean))], sizes = [...new Set(variants.map(variant => variant.size).filter(Boolean))];
  return { id: p.id, name: p.name, thai: p.thai, category: p.category, color: colors.join(" / ") || p.color, dailyRate: p.dailyRate,
    image: p.image, images: p.images, tag: p.tag, description: p.description, active: p.active, stock: p.stock,
    size: sizes.join(" / ") || p.size, deposit: p.deposit, depositRequired: p.depositRequired === true, sku: p.sku, legacySkus: p.legacySkus, shippingFee: p.shippingFee ?? null, pricing: effectivePricing(p, shopPricing, extras), variants };
}
