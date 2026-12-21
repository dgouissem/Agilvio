import { DefaultAzureCredential } from '@azure/identity';
import { BlobServiceClient } from '@azure/storage-blob';
import type { AppConfig } from '../config.js';
import { containerName } from '../files/azure-file-store.js';
import { KeycloakProvisioner } from '../people/keycloak-provisioner.js';
import type { CompanyFiles, CompanyIdentity } from './company-data.js';

/** The company's container in Azure Blob Storage (one per company, US-208). */
export function azureCompanyFiles(config: AppConfig): CompanyFiles {
  const service = config.AZURE_STORAGE_ACCOUNT_URL
    ? new BlobServiceClient(config.AZURE_STORAGE_ACCOUNT_URL, new DefaultAzureCredential())
    : BlobServiceClient.fromConnectionString(config.AZURE_STORAGE_CONNECTION_STRING);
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
