import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { AppConfig } from '../../config.js';
import { APP_CONFIG } from '../../tokens.js';

/**
 * Integration secrets (US-601): a client secret or a token is written here
 * and the database keeps only its name. Names are made per company, so one
 * company's secret is never read for another.
 */
export interface SecretStore {
  put(name: string, value: string): Promise<void>;
  get(name: string): Promise<string | null>;
  remove(name: string): Promise<void>;
}

/** Key Vault secret names allow letters, digits and dashes only. */
export const secretName = (tenantId: string, kind: string) => `t-${tenantId}-${kind}`.replace(/[^0-9a-zA-Z-]/g, '-');

/** Azure Key Vault, signed in with the API's managed identity. */
export class KeyVaultSecretStore implements SecretStore {
  private readonly client: SecretClient;

  constructor(vaultUrl: string) {
    this.client = new SecretClient(vaultUrl, new DefaultAzureCredential());
  }

  async put(name: string, value: string) {
    await this.client.setSecret(name, value, { contentType: 'integration-secret' });
  }

  async get(name: string) {
    try {
      return (await this.client.getSecret(name)).value ?? null;
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 404) return null;
      throw e;
    }
  }

  async remove(name: string) {
    try {
      // Soft delete: the vault's own retention keeps it recoverable for a while.
      await this.client.beginDeleteSecret(name);
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode !== 404) throw e;
    }
  }
}

/** Local development: one AES-256-GCM encrypted file. Refused in production. */
export class LocalSecretStore implements SecretStore {
  private readonly key: Buffer;

  constructor(private readonly file: string, key: string) {
    this.key = createHash('sha256').update(key).digest();
  }

  async put(name: string, value: string) {
    const all = await this.read();
    all[name] = value;
    await this.write(all);
  }

  async get(name: string) {
    return (await this.read())[name] ?? null;
  }

  async remove(name: string) {
    const all = await this.read();
    delete all[name];
    await this.write(all);
  }

  private async read(): Promise<Record<string, string>> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch {
      return {};
    }
    const { iv, tag, data } = JSON.parse(raw) as { iv: string; tag: string; data: string };
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8'));
  }

  private async write(all: Record<string, string>) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(all), 'utf8'), cipher.final()]);
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }), { mode: 0o600 });
    await rename(tmp, this.file);
  }
}

/** The configured store; Key Vault without a vault URL answers 503 when used. */
@Injectable()
export class ConfiguredSecretStore implements SecretStore {
  private readonly store: SecretStore | null;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    if (config.SECRET_STORE === 'local') {
      if (process.env.NODE_ENV === 'production') throw new Error('SECRET_STORE=local is for development only');
      this.store = new LocalSecretStore(config.SECRET_STORE_LOCAL_FILE, config.SECRET_STORE_LOCAL_KEY);
    } else {
      this.store = config.AZURE_KEY_VAULT_URL ? new KeyVaultSecretStore(config.AZURE_KEY_VAULT_URL) : null;
    }
  }

  private use() {
    if (!this.store) throw new ServiceUnavailableException({ code: 'SECRET_STORE_NOT_CONFIGURED' });
    return this.store;
  }

  put(name: string, value: string) {
    return this.use().put(name, value);
  }

  get(name: string) {
    return this.use().get(name);
  }

  remove(name: string) {
    return this.use().remove(name);
  }
}
