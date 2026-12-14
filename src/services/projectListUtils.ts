import type { Project } from '../types';

export type ProjectListFilter = 'All' | 'Shafts' | 'Gears' | 'In Progress' | 'Review' | 'Archived';
export type ProjectSortBy = 'lastModified' | 'created' | 'name' | 'status' | 'progress';
export type ProjectSortDir = 'asc' | 'desc';

/** Filters real project records by search text and the selected filter. */
export function filterProjects(
  projects: readonly Project[],
  search: string,
  filter: ProjectListFilter
): Project[] {
  const q = search.trim().toLowerCase();
  return projects.filter((p) => {
    const matchesSearch =
      !q ||
      p.name.toLowerCase().includes(q) ||
      (p.projectCode || '').toLowerCase().includes(q) ||
      (p.description || '').toLowerCase().includes(q) ||
      (p.engineeringCategory || '').toLowerCase().includes(q) ||
      (p.requirements?.summary || '').toLowerCase().includes(q) ||
      (p.tags || []).some((tag) => tag.toLowerCase().includes(q));
    if (!matchesSearch) return false;
    if (filter === 'All') return p.status !== 'Archived';
    if (filter === 'Shafts') return p.type.toLowerCase().includes('shaft') && p.status !== 'Archived';
    if (filter === 'Gears') return p.type.toLowerCase().includes('gear') && p.status !== 'Archived';
    if (filter === 'In Progress') return p.status === 'In Progress';
    if (filter === 'Review') return p.status === 'Review';
    if (filter === 'Archived') return p.status === 'Archived';
    return true;
  });
}

/** Sorts project records without mutating the input array. */
export function sortProjects(
  projects: readonly Project[],
  sortBy: ProjectSortBy,
  sortDir: ProjectSortDir
): Project[] {
  const dir = sortDir === 'asc' ? 1 : -1;
  return [...projects].sort((a, b) => {
    if (sortBy === 'progress') return ((Number(a.progress) || 0) - (Number(b.progress) || 0)) * dir;
    const av = String((a as any)[sortBy] || '');
    const bv = String((b as any)[sortBy] || '');
    return av.localeCompare(bv) * dir;
  });
}
