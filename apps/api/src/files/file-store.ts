/**
 * Where attachment bytes live (US-208). Azure Blob Storage implements it;
 * tests use a fake. Each company has its own container, so a wrong path
 * can never reach another company's files.
 */
export interface FileStore {
  put(tenantId: string, path: string, data: Buffer, contentType: string): Promise<void>;
  /** A link that opens the file for a few minutes, as a download. */
  readUrl(tenantId: string, path: string, fileName: string): Promise<string>;
  /** What the malware scanner said about the file so far. */
  scanResult(tenantId: string, path: string): Promise<ScanOutcome>;
}

export type ScanOutcome = 'pending' | 'clean' | 'malicious' | 'failed';

/** Files open as downloads for this long. */
export const READ_LINK_MINUTES = 5;
