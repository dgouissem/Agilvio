import { DefaultAzureCredential } from '@azure/identity';
import {
  BlobSASPermissions,
  BlobServiceClient,
  generateBlobSASQueryParameters,
  StorageSharedKeyCredential,
  type UserDelegationKey,
} from '@azure/storage-blob';
import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../config.js';
import { APP_CONFIG } from '../tokens.js';
import { READ_LINK_MINUTES, type FileStore, type ScanOutcome } from './file-store.js';

/** Blob index tag written by Microsoft Defender for Storage malware scanning. */
const SCAN_TAG = 'Malware Scanning scan result';

@Injectable()
export class AzureFileStore implements FileStore {
  private readonly service: BlobServiceClient;
  private readonly sharedKey?: StorageSharedKeyCredential;
  private delegationKey?: { key: UserDelegationKey; expires: number };

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    if (config.AZURE_STORAGE_ACCOUNT_URL) {
      // In Azure: the API's managed identity, no key anywhere.
      this.service = new BlobServiceClient(config.AZURE_STORAGE_ACCOUNT_URL, new DefaultAzureCredential());
    } else {
      this.service = BlobServiceClient.fromConnectionString(config.AZURE_STORAGE_CONNECTION_STRING);
      const credential = this.service.credential;
      if (credential instanceof StorageSharedKeyCredential) this.sharedKey = credential;
    }
  }

  async put(tenantId: string, path: string, data: Buffer, contentType: string): Promise<void> {
    const container = this.service.getContainerClient(containerName(tenantId));
    await container.createIfNotExists();
    await container.getBlockBlobClient(path).uploadData(data, { blobHTTPHeaders: { blobContentType: contentType } });
  }

  async readUrl(tenantId: string, path: string, fileName: string): Promise<string> {
    const blob = this.service.getContainerClient(containerName(tenantId)).getBlobClient(path);
    const startsOn = new Date(Date.now() - 60_000);
    const expiresOn = new Date(Date.now() + READ_LINK_MINUTES * 60_000);
    const values = {
      containerName: containerName(tenantId),
      blobName: path,
      permissions: BlobSASPermissions.parse('r'),
      startsOn,
      expiresOn,
      // Always a download, never shown inside the platform's own pages.
      contentDisposition: contentDisposition(fileName),
    };
    const sas = this.sharedKey
      ? generateBlobSASQueryParameters(values, this.sharedKey)
      : generateBlobSASQueryParameters(values, await this.userDelegationKey(), this.service.accountName);
    return `${blob.url}?${sas.toString()}`;
  }

  async scanResult(tenantId: string, path: string): Promise<ScanOutcome> {
    if (this.config.FILE_SCAN === 'skip') return 'clean';
    const blob = this.service.getContainerClient(containerName(tenantId)).getBlobClient(path);
    const { tags } = await blob.getTags();
    const result = tags[SCAN_TAG];
    if (!result) return 'pending';
    if (result === 'No threats found') return 'clean';
    if (result === 'Malicious') return 'malicious';
    return 'failed';
  }

  private async userDelegationKey(): Promise<UserDelegationKey> {
    if (this.delegationKey && this.delegationKey.expires > Date.now() + 10 * 60_000) return this.delegationKey.key;
    const expires = Date.now() + 60 * 60_000;
    const key = await this.service.getUserDelegationKey(new Date(Date.now() - 60_000), new Date(expires));
    this.delegationKey = { key, expires };
    return key;
  }
}

/** A plain-ASCII name for older browsers, then the exact UTF-8 name. */
export function contentDisposition(fileName: string) {
  const ascii = fileName.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '_') || 'file';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** One container per company: t-<company id>. */
export function containerName(tenantId: string) {
  return `t-${tenantId.toLowerCase()}`;
}
