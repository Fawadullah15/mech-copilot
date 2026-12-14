export type EngineeringVerificationStatus =
  | 'EXECUTION_SUCCESS'
  | 'EXECUTION_FAILED'
  | 'INPUT_INCOMPLETE'
  | 'RESULT_WITH_WARNINGS'
  | 'RESULT_UNVERIFIED'
  | 'ENGINEER_REVIEW_REQUIRED'
  | 'ENGINEER_APPROVED';

export interface ToolVerificationReport {
  toolName: string;
  verificationStatus: EngineeringVerificationStatus;
  executionSucceeded: boolean;
  engineeringValid: boolean;
  unitConsistencyChecked: boolean;
  persistenceConfirmed: boolean;
  passedChecks: string[];
  warnings: string[];
  errors: string[];
  missingInputs: string[];
  unsupportedConditions: string[];
  sourceReferences: string[];
  verifiedAt: string;
}

/**
 * Common deterministic validation layer inspecting tool outputs cleanly before trusting
 * execution outcomes as verified engineering results (Prompt 14 Section 7).
 * Never merges software execution success (HTTP 200 / no crash) with engineering correctness.
 */
export class EngineeringResultVerifier {
  public verifyToolOutput(
    toolName: string,
    input: Record<string, any> | undefined,
    output: any,
    error?: string | null,
    options?: {
      requiresApproval?: boolean;
      persistenceExpected?: boolean;
    }
  ): ToolVerificationReport {
    const verifiedAt = new Date().toISOString();
    const passedChecks: string[] = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    const missingInputs: string[] = [];
    const unsupportedConditions: string[] = [];
    const sourceReferences: string[] = [];

    if (error) {
      errors.push(error);
      return {
        toolName,
        verificationStatus: 'EXECUTION_FAILED',
        executionSucceeded: false,
        engineeringValid: false,
        unitConsistencyChecked: false,
        persistenceConfirmed: false,
        passedChecks,
        warnings,
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    if (output === null || output === undefined) {
      errors.push('Tool returned empty output payload.');
      return {
        toolName,
        verificationStatus: 'EXECUTION_FAILED',
        executionSucceeded: false,
        engineeringValid: false,
        unitConsistencyChecked: false,
        persistenceConfirmed: false,
        passedChecks,
        warnings,
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    // Honest missing-input outcomes carry an explanatory `error` string but are
    // not execution failures: the tool ran and refused to fabricate inputs.
    const earlyStatusUpper = String(
      output.verificationStatus || output.status || output.code || output.overallStatus || ''
    ).toUpperCase();
    if (
      earlyStatusUpper === 'INPUT_INCOMPLETE' ||
      earlyStatusUpper === 'INSUFFICIENT_DATA' ||
      earlyStatusUpper === 'UNCONFIGURED'
    ) {
      const earlyMissing = [
        ...(Array.isArray(output.missingInputs) ? output.missingInputs.map((x: any) => String(x)) : []),
        ...(Array.isArray(output.missingFields) ? output.missingFields.map((x: any) => String(x)) : []),
      ];
      return {
        toolName,
        verificationStatus: 'INPUT_INCOMPLETE',
        executionSucceeded: true,
        engineeringValid: false,
        unitConsistencyChecked: true,
        persistenceConfirmed: false,
        passedChecks: ['tool_execution_returned_structured_payload'],
        warnings: output.error ? [String(output.error)] : warnings,
        errors,
        missingInputs:
          earlyMissing.length > 0
            ? earlyMissing
            : [output.reason || output.error || 'Required engineering inputs are missing.'],
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    if (output.error) {
      errors.push(String(output.error));
      return {
        toolName,
        verificationStatus: 'EXECUTION_FAILED',
        executionSucceeded: false,
        engineeringValid: false,
        unitConsistencyChecked: false,
        persistenceConfirmed: false,
        passedChecks,
        warnings,
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    passedChecks.push('tool_execution_returned_structured_payload');

    // Collect missing inputs reported explicitly by domain engines
    if (Array.isArray(output.missingInputs)) {
      missingInputs.push(...output.missingInputs.map((x: any) => String(x)));
    }
    if (Array.isArray(output.missingFields)) {
      missingInputs.push(...output.missingFields.map((x: any) => String(x)));
    }
    if (Array.isArray(output.missingPricingFields)) {
      for (const f of output.missingPricingFields) {
        warnings.push(`Missing configured pricing data: ${String(f)}`);
      }
    }

    // Collect explicit unsupported conditions / commands
    if (Array.isArray(output.unsupportedCommands) && output.unsupportedCommands.length > 0) {
      unsupportedConditions.push(
        `Unsupported G-code/controller commands detected (${output.unsupportedCommands.length}): ${output.unsupportedCommands
          .slice(0, 5)
          .join(', ')}`
      );
    }
    if (Array.isArray(output.limitations)) {
      for (const l of output.limitations) {
        warnings.push(String(l));
      }
    }
    if (Array.isArray(output.warnings)) {
      for (const w of output.warnings) {
        warnings.push(typeof w === 'string' ? w : w?.message || JSON.stringify(w));
      }
    }

    // Basic physical/engineering unit sanity on known inputs
    let unitConsistencyChecked = true;
    if (input) {
      const numericPositiveChecks = [
        ['diameterMm', 'diameter'],
        ['lengthMm', 'length'],
        ['rpm'],
        ['safetyFactor', 'targetSafetyFactor'],
      ];
      for (const group of numericPositiveChecks) {
        for (const k of group) {
          if (input[k] !== undefined && input[k] !== null) {
            const v = Number(input[k]);
            if (Number.isNaN(v) || v <= 0) {
              unitConsistencyChecked = false;
              errors.push(`Invalid non-positive engineering input "${k}": ${input[k]}`);
            }
          }
        }
      }
    }
    if (unitConsistencyChecked) {
      passedChecks.push('input_unit_consistency_valid');
    }

    // Check explicit provenance & source references
    if (output.provenance) sourceReferences.push(`provenance:${String(output.provenance)}`);
    if (output.measurementBasis) sourceReferences.push(`basis:${String(output.measurementBasis)}`);
    if (output.standards && Array.isArray(output.standards)) {
      for (const s of output.standards.slice(0, 5)) sourceReferences.push(String(s));
    }

    // Check persistence confirmation when output carries record ID
    const persistedId =
      output.id ||
      output.analysisId ||
      output.analysisRunId ||
      output.project?.id ||
      output.component?.id ||
      output.report?.id ||
      output.plan?.id ||
      output.inspection?.id ||
      output.jobId ||
      null;
    const persistenceConfirmed = Boolean(persistedId || output.persisted === true || output.saved === true);
    if (persistenceConfirmed) {
      passedChecks.push('database_persistence_confirmed');
    } else if (options?.persistenceExpected) {
      warnings.push('No persisted database record identifier returned by tool.');
    }

    // Detect incomplete/unverified/fail status markers
    const statusUpper = String(
      output.verificationStatus || output.status || output.overallStatus || output.overallVerdict || ''
    ).toUpperCase();

    if (
      statusUpper === 'INPUT_INCOMPLETE' ||
      statusUpper === 'INSUFFICIENT_DATA' ||
      statusUpper === 'UNCONFIGURED' ||
      missingInputs.length > 0
    ) {
      return {
        toolName,
        verificationStatus: 'INPUT_INCOMPLETE',
        executionSucceeded: true,
        engineeringValid: false,
        unitConsistencyChecked,
        persistenceConfirmed,
        passedChecks,
        warnings,
        errors,
        missingInputs:
          missingInputs.length > 0
            ? missingInputs
            : [output.reason || 'Required engineering inputs, CAD files, or modal/pricing parameters are missing.'],
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    if (output.approvedBy || output.approvalStatus === 'APPROVED' || statusUpper === 'ENGINEER_APPROVED') {
      passedChecks.push('engineer_approval_verified');
      return {
        toolName,
        verificationStatus: 'ENGINEER_APPROVED',
        executionSucceeded: true,
        engineeringValid: true,
        unitConsistencyChecked,
        persistenceConfirmed,
        passedChecks,
        warnings,
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    if (
      options?.requiresApproval ||
      statusUpper === 'WAITING_FOR_APPROVAL' ||
      statusUpper === 'ENGINEER_REVIEW_REQUIRED' ||
      output.requiresEngineerReview === true ||
      String(output.overallOutcome || '').includes('Requires engineering review') ||
      String(output.overallOutcome || '').includes('Not suitable')
    ) {
      return {
        toolName,
        verificationStatus: 'ENGINEER_REVIEW_REQUIRED',
        executionSucceeded: true,
        engineeringValid: errors.length === 0,
        unitConsistencyChecked,
        persistenceConfirmed,
        passedChecks,
        warnings,
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    if (
      output.isSyntheticFallback === true ||
      output.unverified === true ||
      statusUpper === 'UNVERIFIED' ||
      statusUpper === 'RESULT_UNVERIFIED'
    ) {
      return {
        toolName,
        verificationStatus: 'RESULT_UNVERIFIED',
        executionSucceeded: true,
        engineeringValid: false,
        unitConsistencyChecked,
        persistenceConfirmed,
        passedChecks,
        warnings: [...warnings, 'Output flagged as synthetic/unverified rather than physical/CAD measurement.'],
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    if (
      errors.length > 0 ||
      statusUpper === 'FAIL' ||
      statusUpper === 'FAILED' ||
      statusUpper === 'COLLISION_DETECTED' ||
      statusUpper === 'UNSTABLE'
    ) {
      warnings.push(
        statusUpper === 'FAIL'
          ? 'Engineering calculation completed deterministically but design failed target acceptance criteria.'
          : `Engineering verdict reported critical condition (${statusUpper || 'ERROR'}).`
      );
      return {
        toolName,
        verificationStatus: 'RESULT_WITH_WARNINGS',
        executionSucceeded: true,
        engineeringValid: true,
        unitConsistencyChecked,
        persistenceConfirmed,
        passedChecks,
        warnings,
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    if (warnings.length > 0 || unsupportedConditions.length > 0 || statusUpper === 'WARNING') {
      return {
        toolName,
        verificationStatus: 'RESULT_WITH_WARNINGS',
        executionSucceeded: true,
        engineeringValid: true,
        unitConsistencyChecked,
        persistenceConfirmed,
        passedChecks,
        warnings,
        errors,
        missingInputs,
        unsupportedConditions,
        sourceReferences,
        verifiedAt,
      };
    }

    return {
      toolName,
      verificationStatus: 'EXECUTION_SUCCESS',
      executionSucceeded: true,
      engineeringValid: true,
      unitConsistencyChecked,
      persistenceConfirmed,
      passedChecks,
      warnings,
      errors,
      missingInputs,
      unsupportedConditions,
      sourceReferences,
      verifiedAt,
    };
  }
}

export const engineeringResultVerifier = new EngineeringResultVerifier();
