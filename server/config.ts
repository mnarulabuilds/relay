export function parseMediaQuota(raw: string | undefined): number {
  if (raw === undefined) return 50 * 1024 * 1024;
  const bytes = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(bytes)) {
    throw new Error("MEDIA_QUOTA_BYTES must be a non-negative integer");
  }
  return bytes;
}
