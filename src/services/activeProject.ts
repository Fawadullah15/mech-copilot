import type { Project } from '../types';

/**
 * Resolves the persisted active-project pointer against the projects the
 * authenticated user can actually access (the server-scoped list).
 *
 * Returns the matching project only when the pointer still identifies an
 * accessible project. A deleted, archived-away, or foreign project pointer
 * resolves to null: the app must show the no-project state rather than
 * silently substituting a different project or leaking the previous
 * project's context.
 */
export function resolveActiveProjectPointer(
  projects: readonly Project[],
  pointerId: string | null | undefined,
  previousProjectId?: string | null
): Project | null {
  if (pointerId) {
    const match = projects.find((p) => p.id === pointerId);
    if (match) return match;
  }
  if (previousProjectId) {
    const prev = projects.find((p) => p.id === previousProjectId);
    if (prev) return prev;
  }
  return null;
}

/** True when project-specific engineering work may proceed. */
export function hasActiveProject(project: Project | null | undefined): boolean {
  return Boolean(project && typeof project.id === 'string' && project.id.length > 0);
}
