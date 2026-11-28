import { createContext, useCallback, useContext, useRef, useState } from "react";

interface Store {
  toast: { message: string; tone: "info" | "error" } | null;
  notify: (message: string, tone?: "info" | "error") => void;
}

const Ctx = createContext<Store | null>(null);

export function AdminProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<Store["toast"]>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const notify = useCallback<Store["notify"]>((message, tone = "info") => {
    setToast({ message, tone });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), tone === "error" ? 5500 : 3500);
  }, []);

  return <Ctx.Provider value={{ toast, notify }}>{children}</Ctx.Provider>;
}

export function useAdmin() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAdmin outside AdminProvider");
  return c;
}

export function NotificationToast({ inDialog = false }: { inDialog?: boolean }) {
  const { toast } = useAdmin();
  return (
    <div
      role="status"
      aria-atomic="true"
      className={`pointer-events-none fixed bottom-16 left-1/2 z-[70] w-max max-w-[90vw] -translate-x-1/2 ${inDialog ? "" : "app-toast"}`}
    >
      {toast && (
        <p className={`break-words rounded-xl px-4 py-2 text-[13px] text-white shadow-lg ${toast.tone === "error" ? "bg-red-800" : "bg-navy"}`}>
          {toast.message}
        </p>
      )}
    </div>
  );
}
