"use client";
import { useRouter } from "next/navigation";

export function LogoutButton() {
  const router = useRouter();
  return (
    <button className="btn" onClick={async () => { await fetch("/api/auth/logout", { method: "POST" });
      // Do not leave cached register pages on a shared device.
      navigator.serviceWorker?.controller?.postMessage("CLEAR"); router.push("/login"); router.refresh(); }}>
      Sign out
    </button>
  );
}
