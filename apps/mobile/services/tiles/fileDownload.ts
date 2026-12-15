/**
 * Download a file, check it against the manifest, and swap it in only once
 * it is complete and correct.
 *
 * Moved out of `TileManager.ts` unchanged when the search index download
 * (#208) took that file past the line cap.
 */

import * as FileSystem from "@/platform/fileSystem";

/**
 * Download a file and swap it in only once it is complete.
 *
 * The body is written to `<destPath>.part`; `destPath` — the copy the map may
 * be reading — is replaced only after a 2xx response, so a failed or cancelled
 * update leaves the previous file intact (#179). The swap is a rename: atomic
 * on Android, and on iOS a remove-then-move with nothing in between.
 *
 * There is no resume. An earlier "resume" sent a `Range` header, but
 * `downloadAsync` overwrites rather than appends, which kept only the tail of
 * the file; a restart is the only correct option until real resume data is used.
 *
 * When the manifest gives the file's size and MD5, the downloaded file must
 * match both before it replaces anything, so a truncated, corrupted or
 * substituted file never becomes the live copy (#292).
 *
 * @throws When the download fails, the server answers with anything but a
 *   2xx, or the file does not match `expected` (or its size or MD5 can't be
 *   read); the `.part` file is removed and `destPath` is untouched.
 */
export async function downloadFileResumable(
  url: string,
  destPath: string,
  onProgress?: (bytesWritten: number) => void,
  expected: ExpectedFile = {},
): Promise<void> {
  const partPath = `${destPath}.part`;
  await FileSystem.deleteAsync(partPath, { idempotent: true });

  const downloadResumable = FileSystem.createDownloadResumable(
    url,
    partPath,
    {},
    (progress) => {
      onProgress?.(progress.totalBytesWritten);
    },
  );

  let result: Awaited<ReturnType<typeof downloadResumable.downloadAsync>>;
  try {
    result = await downloadResumable.downloadAsync();
  } catch (error) {
    await FileSystem.deleteAsync(partPath, { idempotent: true });
    throw error;
  }
  if (!result || result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(partPath, { idempotent: true });
    throw new Error(
      `Download failed for ${url}${result ? `: HTTP ${result.status}` : ""}`,
    );
  }

  const mismatch = await checkDownloadedFile(partPath, expected);
  if (mismatch) {
    await FileSystem.deleteAsync(partPath, { idempotent: true });
    throw new Error(`Download for ${url} ${mismatch}`);
  }

  await FileSystem.moveAsync({ from: partPath, to: destPath });
}

/** What the manifest says a downloaded file must be; unset parts go unchecked. */
interface ExpectedFile {
  /** Exact size in bytes; checked when above zero. */
  bytes?: number | undefined;
  /** MD5 as hex; checked when present. */
  md5?: string | undefined;
}

/**
 * Compare a downloaded file with what the manifest says it must be (#292).
 * The MD5 is computed natively, so the file is never read into JS.
 *
 * @returns `null` when it matches, otherwise how it differs. A size or MD5
 *   that can't be read counts as a mismatch: the check fails closed.
 */
async function checkDownloadedFile(
  path: string,
  expected: ExpectedFile,
): Promise<string | null> {
  const bytes = expected.bytes ?? 0;
  const md5 = expected.md5 ?? "";
  if (bytes <= 0 && md5 === "") return null;

  const info = await FileSystem.getInfoAsync(
    path,
    md5 === "" ? undefined : { md5: true },
  );
  return sizeMismatch(info.size, bytes) ?? md5Mismatch(info.md5, md5);
}

/** How a file's size differs from `bytes`, or `null`; `bytes` 0 skips it. */
function sizeMismatch(size: number | undefined, bytes: number): string | null {
  if (bytes <= 0 || size === bytes) return null;
  return `is ${String(size ?? "of unknown size")} bytes, expected ${String(bytes)}`;
}

/** How a file's MD5 differs from `md5` (any hex case), or `null`; "" skips it. */
function md5Mismatch(actual: string | undefined, md5: string): string | null {
  if (md5 === "" || actual?.toLowerCase() === md5.toLowerCase()) return null;
  return `has MD5 ${actual ?? "unknown"}, expected ${md5}`;
}
