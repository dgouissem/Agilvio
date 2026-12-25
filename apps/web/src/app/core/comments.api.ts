import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { ProjectTool } from './project-tools.api';

/** A comment on an item or one of its fields (US-215). */
export interface ItemComment {
  id: string;
  versionNumber: number;
  /** Form field key; null for the whole item. */
  field: string | null;
  parentId: string | null;
  body: string;
  authorId: string;
  authorName: string | null;
  mentionIds: string[];
  resolvedAt: string | null;
  resolvedByName: string | null;
  createdAt: string;
}

export interface NewComment {
  body: string;
  field?: string;
  parentId?: string;
  mentionIds: string[];
}

/** Something the person should know about (US-216: a mention). */
export interface AppNotification {
  id: string;
  kind: 'mention' | 'review_requested' | 'review_invited' | 'review_reminder' | 'item_approved' | 'item_changes_requested' | 'item_rejected' | 'ado_edit' | 'requirement_uncovered' | 'criterion_changed' | 'tool_approval_needed';
  /** For ado_edit: the project tool the change was made in. */
  tool: ProjectTool | null;
  actorName: string | null;
  item: { id: string; projectId: string; code: string; title: string } | null;
  commentId: string | null;
  field: string | null;
  excerpt: string | null;
  readAt: string | null;
  createdAt: string;
}

@Injectable({ providedIn: 'root' })
export class CommentsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  list(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemComment[]>(this.url(projectId, itemId)));
  }

  add(projectId: string, itemId: string, body: NewComment) {
    return firstValueFrom(this.http.post<ItemComment>(this.url(projectId, itemId), body));
  }

  setResolved(projectId: string, itemId: string, commentId: string, resolved: boolean) {
    return firstValueFrom(this.http.post<ItemComment>(`${this.url(projectId, itemId)}/${commentId}/${resolved ? 'resolve' : 'reopen'}`, {}));
  }

  notifications() {
    return firstValueFrom(this.http.get<{ unread: number; notifications: AppNotification[] }>(`${this.api}/notifications`));
  }

  markRead(id: string) {
    return firstValueFrom(this.http.post(`${this.api}/notifications/${id}/read`, {}));
  }

  /** US-316: which notifications also come by email, by kind. */
  emailSettings() {
    return firstValueFrom(this.http.get<{ email: Record<string, boolean> }>(`${this.api}/notifications/settings`));
  }

  saveEmailSettings(email: Record<string, boolean>) {
    return firstValueFrom(this.http.put<{ email: Record<string, boolean> }>(`${this.api}/notifications/settings`, { email }));
  }

  markAllRead() {
    return firstValueFrom(this.http.post(`${this.api}/notifications/read-all`, {}));
  }

  private url(projectId: string, itemId: string) {
    return `${this.api}/projects/${projectId}/items/${itemId}/comments`;
  }
}
