import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { AppLanguage } from './languages';

/** One Markdown export, kept with the template version it was made with (US-417). */
export interface ExportSummary {
  id: string;
  scope: 'item' | 'stage';
  stage: string;
  itemId: string | null;
  approvedOnly: boolean;
  language: AppLanguage;
  templateVersion: number;
  sources: { itemId: string; code: string; versionNumber: number; status: string }[];
  fileName: string;
  createdByName: string | null;
  createdAt: string;
}

export type ExportFile = ExportSummary & { content: string };

export interface ExportRequest {
  itemId?: string;
  stage?: string;
  /** Left out: the project's language, then the person's, the company's, English. */
  language?: AppLanguage;
  approvedOnly: boolean;
}

@Injectable({ providedIn: 'root' })
export class ExportsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  private url(projectId: string) {
    return `${this.api}/projects/${projectId}/exports`;
  }

  create(projectId: string, body: ExportRequest) {
    return firstValueFrom(this.http.post<ExportFile>(this.url(projectId), body));
  }

  list(projectId: string, itemId?: string) {
    const params: Record<string, string> = itemId ? { itemId } : {};
    return firstValueFrom(this.http.get<ExportSummary[]>(this.url(projectId), { params }));
  }

  get(projectId: string, exportId: string) {
    return firstValueFrom(this.http.get<ExportFile>(`${this.url(projectId)}/${exportId}`));
  }
}

/** Hands the file to the browser as a download. */
export function saveFile(file: { fileName: string; content: string }) {
  const url = URL.createObjectURL(new Blob([file.content], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
