// Client-safe: money that changes after a booking was paid because the shop edited it (new dates, other pieces).
// The paid bill stays as it was; the difference is settled on its own, from the same bill link.
export type AdjustmentStatus = "unpaid" | "paid" | "refund" | "refunded";
export type Adjustment = {
  id: string; summary: string; amount: number; status: AdjustmentStatus; note?: string;
  rentalAmount?: number; depositAmount?: number; shippingAmount?: number;
  replacementAmount?: number; additionAmount?: number;
  createdAt: string | Date; createdByName: string; settledOn?: string; settledByName?: string;
};
export const adjustmentLabels: Record<AdjustmentStatus, string> = { unpaid: "รอลูกค้าชำระส่วนต่าง", paid: "ชำระส่วนต่างแล้ว", refund: "รอร้านคืนเงินส่วนต่าง", refunded: "คืนเงินส่วนต่างแล้ว" };
// What the customer owes for the rent beyond the paid bill: positive to pay, negative to get back.
export const openAdjustments = (list?: Adjustment[] | null) => (list || []).filter(item => item.status === "unpaid" || item.status === "refund");
export const adjustedRental = (rental: number, list?: Adjustment[] | null) => rental + (list || []).reduce((sum, item) => sum + item.amount, 0);

export type ChangeItem = { id: number; variantId?: string; quantity?: number; rentalPrice?: number | null; depositPrice?: number; deposit?: number };
export type CommissionChangeBreakdown = { replacementAmount: number; additionAmount: number };
const roundMoney = (value: number) => Math.round(value * 100) / 100;
const itemKey = (item: ChangeItem) => `${item.id}:${item.variantId || "legacy"}`;
const itemAmount = (item: ChangeItem) => (item.rentalPrice || 0) + (item.depositPrice ?? item.deposit ?? 0);

// Compare the old and new item lists. One removed item paired with one new item
// is a replacement; any remaining new item is an addition.
export function commissionChangeBreakdown(before: ChangeItem[], after: ChangeItem[], totalAmount: number): CommissionChangeBreakdown {
  const expand = (items: ChangeItem[]) => items.flatMap(item => Array.from({ length: Math.max(1, item.quantity || 1) }, () => item));
  const oldItems = expand(before), newItems = expand(after), oldByKey = new Map<string, ChangeItem[]>(), newByKey = new Map<string, ChangeItem[]>();
  for (const item of oldItems) oldByKey.set(itemKey(item), [...(oldByKey.get(itemKey(item)) || []), item]);
  for (const item of newItems) newByKey.set(itemKey(item), [...(newByKey.get(itemKey(item)) || []), item]);
  const removed: ChangeItem[] = [], added: ChangeItem[] = [];
  for (const [key, items] of oldByKey) removed.push(...items.slice(newByKey.get(key)?.length || 0));
  for (const [key, items] of newByKey) added.push(...items.slice(oldByKey.get(key)?.length || 0));
  const replacements = Math.min(removed.length, added.length);
  const replacementBase = added.slice(0, replacements).reduce((sum, item, index) => sum + itemAmount(item) - itemAmount(removed[index]), 0);
  const additionBase = added.slice(replacements).reduce((sum, item) => sum + itemAmount(item), 0);
  const base = replacementBase + additionBase;
  if (!base || !totalAmount) return { replacementAmount: 0, additionAmount: 0 };
  const factor = totalAmount / base;
  return { replacementAmount: roundMoney(replacementBase * factor), additionAmount: roundMoney(additionBase * factor) };
}
