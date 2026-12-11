import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IsoMaterialGroup, Material } from '../../../types';
import {
  archiveMaterialApi,
  createMaterialApi,
  fetchMaterialDetailsApi,
  fetchMaterialRevisionsApi,
  fetchMaterialsApi,
} from '../services/materialsApi';
import type {
  MaterialFilterState,
  MaterialRevisionDTO,
  NewCustomMaterialForm,
} from '../types/materials.types';

export function filterMaterialsList(
  materials: Material[],
  filters: MaterialFilterState
): Material[] {
  const q = filters.searchQuery.trim().toLowerCase();
  return materials.filter((mat) => {
    const matchesSearch =
      !q ||
      mat.name.toLowerCase().includes(q) ||
      (mat.category || '').toLowerCase().includes(q) ||
      (mat.grade || '').toLowerCase().includes(q) ||
      (mat.designation || '').toLowerCase().includes(q) ||
      (mat.standardDesignation || '').toLowerCase().includes(q) ||
      (mat.specification || '').toLowerCase().includes(q);

    const matchesCategory =
      filters.category === 'All' ||
      (mat.category || '').toLowerCase() === filters.category.toLowerCase();

    const matchesIso =
      filters.isoGroup === 'All' || mat.isoMaterialGroup === filters.isoGroup;

    const isVerified = mat.verificationStatus === 'verified';
    const matchesVerification =
      filters.verificationFilter === 'all' ||
      (filters.verificationFilter === 'verified' ? isVerified : !isVerified);

    return matchesSearch && matchesCategory && matchesIso && matchesVerification;
  });
}

export function useMaterialsCatalog(initialMaterials: Material[], onCatalogRefresh?: () => Promise<void>) {
  const [materials, setMaterials] = useState<Material[]>(initialMaterials);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<MaterialFilterState>({
    searchQuery: '',
    category: 'All',
    isoGroup: 'All',
    verificationFilter: 'all',
  });
  const [inspectedMaterialId, setInspectedMaterialId] = useState<string>(
    initialMaterials[0]?.id || ''
  );
  const [inspectedDetails, setInspectedDetails] = useState<Material | null>(null);
  const [revisions, setRevisions] = useState<MaterialRevisionDTO[]>([]);
  const [loadingDetails, setLoadingDetails] = useState(false);

  const detailSeqRef = useRef(0);

  useEffect(() => {
    setMaterials(initialMaterials);
    if (!inspectedMaterialId && initialMaterials[0]?.id) {
      setInspectedMaterialId(initialMaterials[0].id);
    }
  }, [initialMaterials, inspectedMaterialId]);

  const reloadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const live = await fetchMaterialsApi();
      setMaterials(live);
      if (onCatalogRefresh) await onCatalogRefresh();
    } catch (err: any) {
      setError(err?.message || 'Failed to load materials catalog.');
    } finally {
      setLoading(false);
    }
  }, [onCatalogRefresh]);

  useEffect(() => {
    if (!inspectedMaterialId) {
      setInspectedDetails(null);
      setRevisions([]);
      return;
    }
    const seq = ++detailSeqRef.current;
    setLoadingDetails(true);
    Promise.all([
      fetchMaterialDetailsApi(inspectedMaterialId).catch(() => null),
      fetchMaterialRevisionsApi(inspectedMaterialId).catch(() => []),
    ])
      .then(([detail, revs]) => {
        if (seq !== detailSeqRef.current) return;
        setInspectedDetails(detail);
        setRevisions(revs);
      })
      .finally(() => {
        if (seq === detailSeqRef.current) setLoadingDetails(false);
      });
  }, [inspectedMaterialId]);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    materials.forEach((m) => {
      if (m.category) set.add(m.category);
    });
    return Array.from(set);
  }, [materials]);

  const filteredMaterials = useMemo(
    () => filterMaterialsList(materials, filters),
    [materials, filters]
  );

  const inspectedMaterial = useMemo(
    () =>
      inspectedDetails ||
      materials.find((m) => m.id === inspectedMaterialId) ||
      filteredMaterials[0] ||
      null,
    [inspectedDetails, materials, inspectedMaterialId, filteredMaterials]
  );

  const createCustomMaterial = useCallback(
    async (form: NewCustomMaterialForm) => {
      const yieldStrength = Number(form.yieldStrength);
      const tensileStrength = Number(form.tensileStrength);
      const elasticModulus = Number(form.elasticModulus);
      const density = Number(form.density);
      if (
        !form.name.trim() ||
        !Number.isFinite(yieldStrength) ||
        yieldStrength <= 0 ||
        !Number.isFinite(tensileStrength) ||
        tensileStrength <= 0 ||
        !Number.isFinite(elasticModulus) ||
        elasticModulus <= 0 ||
        !Number.isFinite(density) ||
        density <= 0
      ) {
        throw new Error(
          'Name, positive yield strength, tensile strength, elastic modulus, and density are required.'
        );
      }

      const created = await createMaterialApi({
        name: form.name.trim(),
        category: form.category.trim() || 'Alloy Steel',
        standardDesignation: form.standardDesignation.trim() || null,
        specification: form.standardDesignation.trim() || 'User-Supplied Material',
        isoMaterialGroup: form.isoMaterialGroup as IsoMaterialGroup,
        yieldStrength,
        tensileStrength,
        elasticModulus,
        density,
        poissonsRatio: form.poissonsRatio.trim() ? Number(form.poissonsRatio) : null,
        hardnessHB: form.hardnessHB.trim() ? Number(form.hardnessHB) : null,
        thermalConductivityWmK: form.thermalConductivityWmK.trim()
          ? Number(form.thermalConductivityWmK)
          : null,
        machinabilityRating: form.machinabilityRating.trim()
          ? Number(form.machinabilityRating)
          : null,
        description:
          form.description.trim() || 'User-entered engineering material (unverified).',
      });
      await reloadCatalog();
      setInspectedMaterialId(created.id);
      return created;
    },
    [reloadCatalog]
  );

  const toggleArchiveMaterial = useCallback(
    async (materialId: string, archived: boolean) => {
      await archiveMaterialApi(materialId, archived);
      await reloadCatalog();
    },
    [reloadCatalog]
  );

  return {
    materials,
    filteredMaterials,
    categories,
    filters,
    setFilters,
    loading,
    error,
    reloadCatalog,
    inspectedMaterial,
    inspectedMaterialId,
    setInspectedMaterialId,
    revisions,
    loadingDetails,
    createCustomMaterial,
    toggleArchiveMaterial,
  };
}
