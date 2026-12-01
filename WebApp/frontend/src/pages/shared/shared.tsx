import { useEffect, useRef, useState } from "react";

import { api, media } from "../../api";

import { Button, LoadingIndicator } from "../../admin/ui";
import { useAdmin } from "../../admin/store";

export function useData<T>(path: string) {
  const [value, setValue] = useState<T>(),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setValue(undefined);
    api<T>(path, { signal: controller.signal })
      .then((v) => {
        if (!controller.signal.aborted) setValue(v);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, version]);

  return { value, error, loading, reload: () => setVersion((v) => v + 1) };
}

export function useTask() {
  const { notify } = useAdmin();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      const message = e instanceof Error ? e.message : "Không thực hiện được thao tác. Vui lòng thử lại.";
      setError(message);
      notify(message, "error");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, clearError: () => setError("") };
}

export function Notice({
  error,
  loading,
  empty = false,
  retry,
  inline = false,
}: {
  error?: string;
  loading?: boolean;
  empty?: boolean;
  retry?: () => void;
  inline?: boolean;
}) {
  return (
    <>
      {loading && <LoadingIndicator inline={inline} />}
      {error && (
        <div role="alert" className="py-4 text-red-700">
          {error}
          {retry && (
            <Button className="ml-3" onClick={retry}>
              Thử lại
            </Button>
          )}
        </div>
      )}
      {empty && !loading && !error && <p className="py-8 text-muted">Chưa có dữ liệu.</p>}
    </>
  );
}

export function observeNearViewport(element: Element, onVisible: () => void) {
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    onVisible();
  }, { rootMargin: "180px" });
  observer.observe(element);
  return () => observer.disconnect();
}

export function Asset({
  id,
  alt,
  path,
  className = "max-h-96 max-w-full object-contain my-4",
  lazy = false,
}: {
  id: string;
  alt: string;
  path?: string;
  className?: string;
  lazy?: boolean;
}) {
  const [url, setUrl] = useState(""),
    [error, setError] = useState("");
  const [nearViewport, setNearViewport] = useState(false);
  const placeholder = useRef<HTMLSpanElement>(null);
  const shouldLoad = !lazy || nearViewport;

  useEffect(() => {
    const element = placeholder.current;
    if (shouldLoad || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    return observeNearViewport(element, () => setNearViewport(true));
  }, [shouldLoad]);

  useEffect(() => {
    if (!shouldLoad) return;
    const controller = new AbortController();
    let objectUrl = "";
    setUrl("");
    setError("");
    media(id, path, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) URL.revokeObjectURL(value);
        else {
          objectUrl = value;
          setUrl(value);
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, path, shouldLoad]);
  return (
    <>
      {url && <img src={url} alt={alt} className={className} />}
      {lazy && !url && !error && (
        <span ref={placeholder} aria-hidden="true" className={`block ${className}`} />
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </>
  );
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function download(id: string) {
  const url = await media(id);
  const a = document.createElement("a");
  a.href = url;
  a.download = `nguon-${id}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
