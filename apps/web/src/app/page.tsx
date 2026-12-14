import { redirect } from "next/navigation";
import { requireActor } from "@/server/session";

export default async function Home() {
  const actor = await requireActor();
  redirect(actor.role === "EMPLOYEE" ? "/my" : "/register");
}
