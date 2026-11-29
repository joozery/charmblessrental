import { Suspense } from "react";
import { pageAdmin } from "@/lib/admin-auth";
import { slip2goAccount, slip2goStatus } from "@/lib/slip2go-settings";
import Slip2goSettings from "./slip2go-settings";
import "../rental-pricing/rental-pricing.css";

export const metadata = { title: "ตั้งค่า Slip2Go | Charm Bless", robots: { index: false, follow: false } };

async function Content() {
  await pageAdmin("settings");
  const [status, usage] = await Promise.all([slip2goStatus(), slip2goAccount()]);
  return <Slip2goSettings initial={status} initialUsage={status.configured ? usage : null} />;
}

export default function Page() {
  return <Suspense fallback={<main className="admin-loading" role="status">กำลังโหลดการตั้งค่า…</main>}><Content /></Suspense>;
}
