export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly details?: Record<string, unknown>;

  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const TOKEN_STORAGE_KEY = 'cheeseops_session_token';
const API_BASE_URL = (
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL ||
  ''
)
  .trim()
  .replace(/\/+$/, '');

export function resolveApiUrl(path: string): string {
  if (!API_BASE_URL || /^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export function getStoredToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function buildAuthedFileUrl(path: string, download = false): string {
  const resolved = resolveApiUrl(path);
  const token = getStoredToken();
  const sep = resolved.includes('?') ? '&' : '?';
  const params = new URLSearchParams();
  if (token) params.set('token', token);
  if (download) params.set('download', '1');
  const qs = params.toString();
  return qs ? `${resolved}${sep}${qs}` : resolved;
}

export function generateIdempotencyKey(prefix = 'op'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
  return `${prefix}-${rand}`;
}

export async function apiRequest<T>(
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
  }
): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (options?.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }

  const res = await fetch(resolveApiUrl(path), {
    method: options?.method ?? 'GET',
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401 && path !== '/api/auth/login') {
    setStoredToken(null);
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Permintaan gagal (${res.status})`;
    const errCode =
      typeof data === 'object' && data && 'code' in data
        ? String((data as { code: unknown }).code)
        : undefined;
    const details =
      typeof data === 'object' && data && 'details' in data
        ? ((data as { details: Record<string, unknown> }).details)
        : undefined;
    throw new ApiError(res.status, errMsg, errCode, details);
  }

  return data as T;
}

export type ExportableReportType =
  | 'orders'
  | 'production'
  | 'inventory'
  | 'shipments'
  | 'master_executive'
  | 'master_users'
  | 'master_feed'
  | 'master_branches';

export async function downloadCsvReport(
  type: ExportableReportType,
  dateFrom: string,
  dateTo: string,
  createdBy?: string
): Promise<void> {
  const token = getStoredToken();
  const qs = new URLSearchParams({
    type,
    dateFrom,
    dateTo,
    ...(createdBy ? { createdBy } : {}),
  });
  const url = resolveApiUrl(`/api/reports/export?${qs.toString()}`);
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Gagal mengekspor CSV' }));
    throw new ApiError(res.status, err.error || 'Gagal mengekspor CSV');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `cheeseops-${type}-${dateFrom}_${dateTo}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function downloadDatabaseReportBundle(payload: {
  datasets: string[];
  dateFrom: string;
  dateTo: string;
  timeFrom?: string;
  timeTo?: string;
  format: 'excel' | 'pdf' | 'csv';
  paperSize?: 'A4_PORTRAIT' | 'A4_LANDSCAPE' | 'F4_LANDSCAPE' | 'LETTER_LANDSCAPE';
  reportTitle?: string;
}): Promise<void> {
  const token = getStoredToken();
  const res = await fetch(resolveApiUrl('/api/reports/export-database'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Gagal mengunduh laporan database' }));
    throw new ApiError(res.status, err.error || 'Gagal mengunduh laporan database');
  }
  const blob = await res.blob();
  const ext = payload.format === 'pdf' ? 'pdf' : payload.format === 'csv' ? 'csv' : 'xls';
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `cheeseops-laporan-${payload.dateFrom}_${payload.dateTo}.${ext}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function downloadTabReport(params: {
  type: ExportableReportType;
  dateFrom: string;
  dateTo: string;
  timeFrom?: string;
  timeTo?: string;
  createdBy?: string;
  format: 'pdf' | 'excel';
  paperSize?: 'A4_PORTRAIT' | 'A4_LANDSCAPE' | 'F4_LANDSCAPE' | 'LETTER_LANDSCAPE';
}): Promise<void> {
  const token = getStoredToken();
  const qs = new URLSearchParams({
    type: params.type,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    format: params.format,
    ...(params.timeFrom ? { timeFrom: params.timeFrom } : {}),
    ...(params.timeTo ? { timeTo: params.timeTo } : {}),
    ...(params.createdBy ? { createdBy: params.createdBy } : {}),
    ...(params.paperSize ? { paperSize: params.paperSize } : {}),
  });
  const res = await fetch(resolveApiUrl(`/api/reports/export-tab?${qs.toString()}`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Gagal mengunduh laporan' }));
    throw new ApiError(res.status, err.error || 'Gagal mengunduh laporan');
  }
  const blob = await res.blob();
  const ext = params.format === 'excel' ? 'xls' : 'pdf';
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `cheeseops-${params.type}-${params.dateFrom}_${params.dateTo}.${ext}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function downloadDashboardPdf(
  dateFrom: string,
  dateTo: string,
  paperSize: 'A4_PORTRAIT' | 'A4_LANDSCAPE' | 'F4_LANDSCAPE' | 'LETTER_LANDSCAPE' = 'A4_LANDSCAPE'
): Promise<void> {
  const token = getStoredToken();
  const qs = new URLSearchParams({ dateFrom, dateTo, paperSize });
  const res = await fetch(resolveApiUrl(`/api/dashboard/pdf?${qs.toString()}`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Gagal mengunduh PDF Dashboard' }));
    throw new ApiError(res.status, err.error || 'Gagal mengunduh PDF Dashboard');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `cheeseops-dashboard-${dateFrom}_${dateTo}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function downloadShipmentPdf(shipmentId: string, shipmentNo: string): Promise<void> {
  const token = getStoredToken();
  const res = await fetch(resolveApiUrl(`/api/shipments/${encodeURIComponent(shipmentId)}/pdf`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Gagal mengunduh PDF Surat Jalan' }));
    throw new ApiError(res.status, err.error || 'Gagal mengunduh PDF Surat Jalan');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  const safeName = shipmentNo.replace(/[^a-zA-Z0-9_-]/g, '-');
  link.download = `${safeName}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function downloadRawMaterialReport(params: {
  month?: string;
  dateFrom?: string;
  dateTo?: string;
  granularity: 'daily' | 'weekly' | 'monthly';
  format: 'pdf' | 'excel';
  paperSize?: 'A4_PORTRAIT' | 'A4_LANDSCAPE' | 'F4_LANDSCAPE' | 'LETTER_LANDSCAPE';
}): Promise<void> {
  const token = getStoredToken();
  const qs = new URLSearchParams({
    granularity: params.granularity,
    format: params.format,
    ...(params.month ? { month: params.month } : {}),
    ...(params.dateFrom ? { dateFrom: params.dateFrom } : {}),
    ...(params.dateTo ? { dateTo: params.dateTo } : {}),
    ...(params.paperSize ? { paperSize: params.paperSize } : {}),
  });
  const res = await fetch(resolveApiUrl(`/api/raw-materials/report/export?${qs.toString()}`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Gagal mengunduh laporan bahan baku' }));
    throw new ApiError(res.status, err.error || 'Gagal mengunduh laporan bahan baku');
  }
  const blob = await res.blob();
  const ext = params.format === 'excel' ? 'xls' : 'pdf';
  const tag = params.month || `${params.dateFrom || 'awal'}_${params.dateTo || 'akhir'}`;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `cheeseops-bahan-baku-${params.granularity}-${tag}.${ext}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
