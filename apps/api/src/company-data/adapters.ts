import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DefaultAzureCredential } from '@azure/identity';
import { BlobServiceClient } from '@azure/storage-blob';
import type { AppConfig } from '../config.js';
import { containerName } from '../files/azure-file-store.js';
import { KeycloakProvisioner } from '../people/keycloak-provisioner.js';
import { HttpGitHubClient } from '../integrations/github/github-client.js';
import { ConfiguredSecretStore } from '../integrations/secrets/secret-store.js';
import type { CompanyFiles, CompanyIdentity, CompanyIntegrations } from './company-data.js';

function blobService(config: AppConfig): BlobServiceClient {
  return config.AZURE_STORAGE_ACCOUNT_URL
    ? new BlobServiceClient(config.AZURE_STORAGE_ACCOUNT_URL, new DefaultAzureCredential())
    : BlobServiceClient.fromConnectionString(config.AZURE_STORAGE_CONNECTION_STRING);
}

/** Exports and receipts wait here for the operator. Never a company's own container (`t-...`). */
export const EXPORTS_CONTAINER = 'company-exports';

/**
 * Copies a folder to the exports container, under `name`. For places that keep
 * no files, such as a job in Azure Container Apps.
 */
export async function uploadExport(config: AppConfig, folder: string, name: string): Promise<number> {
  const container = blobService(config).getContainerClient(EXPORTS_CONTAINER);
  await container.createIfNotExists();
  let count = 0;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const blob = [name, ...relative(folder, path).split(sep)].join('/');
    await container.getBlockBlobClient(blob).uploadFile(path);
    count += 1;
  }
  return count;
}

/** The company's container in Azure Blob Storage (one per company, US-208). */
export function azureCompanyFiles(config: AppConfig): CompanyFiles {
  const service = blobService(config);
  return {
    async *list(tenantId) {
      const container = service.getContainerClient(containerName(tenantId));
      if (!(await container.exists())) return;
      for await (const blob of container.listBlobsFlat()) {
        yield { path: blob.name, data: await container.getBlobClient(blob.name).downloadToBuffer() };
      }
    },
    async removeAll(tenantId) {
      await service.getContainerClient(containerName(tenantId)).deleteIfExists();
    },
  };
}

/** Sign-in accounts and identity providers in Keycloak. */
export function keycloakIdentity(config: AppConfig): CompanyIdentity {
  const keycloak = new KeycloakProvisioner(config);
  return {
    deleteAccount: (subject) => keycloak.deleteAccount(subject),
    removeProvider: (alias) => keycloak.removeProvider(alias),
  };
}

/** Integration secrets in Key Vault and the GitHub App installation (US-805). */
export function companyIntegrations(config: AppConfig): CompanyIntegrations {
  const secrets = new ConfiguredSecretStore(config);
  const github = new HttpGitHubClient(config);
  return {
    removeSecret: (name) => secrets.remove(name),
    async uninstallGitHub(installationId) {
      if (!github.configured()) throw new Error('The GitHub App is not set up here: uninstall it from the company\u2019s GitHub settings by hand, or run again with --no-integrations.');
      await github.deleteInstallation(installationId);
    },
  };
}
