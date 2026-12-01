export const tokenKey = "luatgt-access-token";
export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 0, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}
export async function apiResponse(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = sessionStorage.getItem(tokenKey);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...init, headers });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    if (path.startsWith("/admin/kag/"))
      throw new ApiError("Không kết nối được WebApp. Kiểm tra kết nối tới máy chủ WebApp rồi thử lại.", 0, "WEBAPP_UNAVAILABLE");
    throw new ApiError("Không kết nối được máy chủ. Vui lòng kiểm tra dịch vụ và thử lại.");
  }
  if (response.status === 401 && !path.startsWith("/auth/login")) {
    if (sessionStorage.getItem(tokenKey) === token) {
      sessionStorage.removeItem(tokenKey);
      window.dispatchEvent(new Event("luatgt-session-expired"));
    }
    throw new ApiError("Phiên đã hết hạn. Vui lòng đăng nhập lại.", 401);
  }
  const renewedToken = response.headers.get("X-LuatGT-Access-Token");
  if (response.ok && renewedToken && token && sessionStorage.getItem(tokenKey) === token) {
    sessionStorage.setItem(tokenKey, renewedToken);
  }
  return response;
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await apiResponse(path, init);
  if (response.status === 413) {
    throw new ApiError("Tệp hoặc yêu cầu tải lên vượt giới hạn. Kiểm tra dung lượng cho phép ở ô chọn tệp.", 413);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new ApiError("Không đọc được phản hồi máy chủ. Vui lòng thử lại.", response.status);
  }
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    if (path.startsWith("/admin/kag/") && [502, 504].includes(response.status))
      throw new ApiError("Máy chủ WebApp không nhận được phản hồi từ backend. Kiểm tra dịch vụ backend rồi thử lại.", response.status, "WEBAPP_BACKEND_UNAVAILABLE");
    throw new ApiError("Máy chủ chưa khả dụng hoặc phản hồi không hợp lệ.", response.status);
  }
  if (!response.ok) {
    throw new ApiError(
      (data as { message?: string })?.message ||
        (response.status === 401
          ? "Thư điện tử hoặc mật khẩu không đúng."
          : `Yêu cầu thất bại (${response.status}).`),
      response.status,
      (data as { code?: string })?.code,
    );
  }
  return data as T;
}
export const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
export type ContentRecord = {
  id: string;
  externalId: string;
  published: boolean;
  version: number;
  data: Record<string, unknown>;
};
export async function media(id: string, path?: string, signal?: AbortSignal): Promise<string> {
  const response = await apiResponse(path || `/content/${id}/media`, { signal });
  if (!response.ok) throw new ApiError("Không tải được ảnh/tài liệu nguồn.", response.status);
  return URL.createObjectURL(await response.blob());
}
