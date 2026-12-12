import { can } from "@/lib/roles/can";
import type { SourceRow, SourceView, Viewer } from "./types";

/**
 * Who may do what with sources:
 * - read and search: every member of the agency
 * - add: owner and manager (write_brain). Tenant-wide sources: owner only.
 * - approve or reject: owner and manager, but a manager cannot approve their own source, and tenant-wide sources are owner only
 * - delete: same as add
 */
export function viewerFor(role: string): Viewer {
  return { role, can_write: can(role, "write_brain"), can_create_tenant_wide: can(role, "write_brain") && can(role, "approve"), can_review: can(role, "write_brain") };
}

export function mayManage(role: string, s: Pick<SourceRow, "client_id">): boolean {
  return can(role, "write_brain") && (s.client_id !== null || can(role, "approve"));
}

export function mayReview(role: string, userId: string, s: Pick<SourceRow, "client_id" | "created_by">): boolean {
  return mayManage(role, s) && (s.created_by !== userId || can(role, "approve"));
}

export function toView(s: SourceRow, userId: string): SourceView {
  return {
    id: s.id, title: s.title, kind: s.kind, collection: s.collection, scope: s.client_id === null ? "tenant" : "client",
    original_url: s.original_url, author: s.author, published_at: s.published_at, retrieved_at: s.retrieved_at, version: s.version,
    rights: s.rights, review_status: s.review_status, status: s.status, error: s.error, chunk_count: s.chunk_count,
    created_at: s.created_at, created_by_me: s.created_by !== null && s.created_by === userId,
  };
}
