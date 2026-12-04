import { redirect } from "next/navigation";
import { pageAdmin } from "@/lib/admin-auth";

export default async function Page() { await pageAdmin("finance"); redirect("/admin/finance"); }
