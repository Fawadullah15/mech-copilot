import type { DatabaseSync } from 'node:sqlite';

/**
 * Migration 027: Phase 6 Material Provenance Audit Downgrade.
 *
 * The Phase 6 independent material audit established that the 10 seeded
 * `resource_origin = 'system'` handbook records (including `aisi-4140` at 655 MPa)
 * carry typical handbook values without guaranteed section-size / product-form
 * minimum-specified design basis.
 *
 * This migration downgrades `resource_origin = 'system'` catalog entries to
 * `verification_status = 'unverified'` while preserving all historical
 * `analysis_runs` and `analysis_results` snapshots completely untouched.
 */
export function migration027_phase6_material_provenance_audit(database: DatabaseSync): void {
  database
    .prepare(
      `UPDATE materials_catalog
       SET verification_status = 'unverified',
           updated_at = ?
       WHERE resource_origin = 'system'
         AND verification_status = 'verified';`
    )
    .run(new Date().toISOString());
}
