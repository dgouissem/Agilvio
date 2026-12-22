import { ClientSecretCredential } from '@azure/identity';
import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../../config.js';
import { APP_CONFIG } from '../../tokens.js';
import type { AdoWorkItemType } from './model.js';

/** Azure DevOps Services resource (scope) for Microsoft Entra tokens. */
export const ADO_SCOPE = '499b84ac-1321-427f-aa17-267ca6975798/.default';
const API_VERSION = '7.1';

/** How the platform signs in to one company's organisation (US-601). */
export type AdoAuth =
  | { method: 'service_principal'; entraTenantId: string; clientId: string; secret: string }
  | { method: 'pat'; secret: string };

export interface AdoTarget {
  organizationUrl: string;
  auth: AdoAuth;
}

export interface AdoProject {
  id: string;
  name: string;
}

export interface AdoProcess {
  /** The process type id and, for an inherited process, its parent's. */
  typeId: string;
  parentTypeId: string | null;
  name: string;
}

/** Why a call failed, in words a person can act on (shown on the screen). */
export class AdoError extends Error {
  constructor(
    readonly code: 'ADO_SIGN_IN_FAILED' | 'ADO_NO_ACCESS' | 'ADO_NOT_FOUND' | 'ADO_UNREACHABLE' | 'ADO_ERROR',
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** The Azure DevOps calls F6.1 needs; F6.2 to F6.4 add work item calls. */
export interface AdoClient {
  listProjects(target: AdoTarget): Promise<AdoProject[]>;
  projectProcess(target: AdoTarget, projectId: string): Promise<AdoProcess>;
  areaPaths(target: AdoTarget, projectId: string): Promise<string[]>;
  workItemTypes(target: AdoTarget, projectId: string): Promise<AdoWorkItemType[]>;
}

/** REST calls to Azure DevOps Services (dev.azure.com), api-version 7.1. */
@Injectable()
export class HttpAdoClient implements AdoClient {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async listProjects(target: AdoTarget) {
    const projects: AdoProject[] = [];
    let token: string | null = null;
    do {
      const query: string = `$top=500${token ? `&continuationToken=${encodeURIComponent(token)}` : ''}`;
      const page: { body: { value: AdoProject[] }; continuation: string | null } = await this.call<{ value: AdoProject[] }>(target, `/_apis/projects?${query}`);
      projects.push(...page.body.value.map((p) => ({ id: p.id, name: p.name })));
      token = page.continuation;
    } while (token && projects.length < 5000);
    return projects.sort((a, b) => a.name.localeCompare(b.name));
  }

  async projectProcess(target: AdoTarget, projectId: string): Promise<AdoProcess> {
    const props = await this.call<{ value: { name: string; value: string }[] }>(
      target,
      `/_apis/projects/${encodeURIComponent(projectId)}/properties?keys=System.ProcessTemplateType`,
      '7.1-preview.1',
    );
    const typeId = props.body.value.find((p) => p.name === 'System.ProcessTemplateType')?.value;
    if (!typeId) throw new AdoError('ADO_NOT_FOUND', 'The project has no process.');
    const process = await this.call<{ typeId: string; parentProcessTypeId?: string; name: string }>(target, `/_apis/work/processes/${encodeURIComponent(typeId)}`);
    const parent = process.body.parentProcessTypeId;
    return { typeId, parentTypeId: parent && parent !== '00000000-0000-0000-0000-000000000000' ? parent : null, name: process.body.name };
  }

  async areaPaths(target: AdoTarget, projectId: string) {
    type Node = { name: string; children?: Node[] };
    const { body } = await this.call<Node>(target, `/${encodeURIComponent(projectId)}/_apis/wit/classificationnodes/areas?$depth=10`);
    const paths: string[] = [];
    const walk = (node: Node, prefix: string) => {
      const path = prefix ? `${prefix}\\${node.name}` : node.name;
      paths.push(path);
      for (const child of node.children ?? []) walk(child, path);
    };
    walk(body, '');
    return paths;
  }

  async workItemTypes(target: AdoTarget, projectId: string) {
    const { body } = await this.call<{ value: { name: string; referenceName: string; isDisabled?: boolean; fields?: { referenceName: string; name: string }[] }[] }>(
      target,
      `/${encodeURIComponent(projectId)}/_apis/wit/workitemtypes`,
    );
    return body.value
      .filter((t) => !t.isDisabled)
      .map((t) => ({ name: t.name, referenceName: t.referenceName, fields: (t.fields ?? []).map((f) => ({ referenceName: f.referenceName, name: f.name })) }));
  }

  private async authorization(auth: AdoAuth) {
    if (auth.method === 'pat') return `Basic ${Buffer.from(`:${auth.secret}`).toString('base64')}`;
    try {
      const credential = new ClientSecretCredential(auth.entraTenantId, auth.clientId, auth.secret);
      const token = await credential.getToken(ADO_SCOPE);
      return `Bearer ${token.token}`;
    } catch (e) {
      throw new AdoError('ADO_SIGN_IN_FAILED', e instanceof Error ? e.message.split('\n')[0]! : 'Sign-in failed.');
    }
  }

  private async call<T>(target: AdoTarget, path: string, version = API_VERSION): Promise<{ body: T; continuation: string | null }> {
    const url = `${target.organizationUrl}${path}${path.includes('?') ? '&' : '?'}api-version=${version}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: await this.authorization(target.auth), Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(this.config.ADO_TIMEOUT_SECONDS * 1000),
      });
    } catch (e) {
      if (e instanceof AdoError) throw e;
      throw new AdoError('ADO_UNREACHABLE', 'Azure DevOps could not be reached.');
    }
    // A sign-in page instead of data means the credentials were not accepted.
    if (res.status === 401 || res.status === 203 || (res.status >= 300 && res.status < 400)) {
      throw new AdoError('ADO_SIGN_IN_FAILED', 'Azure DevOps did not accept the credentials.', res.status);
    }
    if (res.status === 403) throw new AdoError('ADO_NO_ACCESS', 'The account has no access to this.', res.status);
    if (res.status === 404) throw new AdoError('ADO_NOT_FOUND', 'Not found in Azure DevOps.', res.status);
    if (!res.ok) throw new AdoError('ADO_ERROR', `Azure DevOps answered ${res.status}.`, res.status);
    return { body: (await res.json()) as T, continuation: res.headers.get('x-ms-continuationtoken') };
  }
}
