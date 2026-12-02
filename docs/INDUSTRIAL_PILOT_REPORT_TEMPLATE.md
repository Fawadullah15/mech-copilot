# Quantum MechAI — Industrial Pilot Component Evaluation Report Template

- **Evaluation ID:** `{{evaluation.id}}`
- **Partner Organization:** `{{organization.name}}` (`{{onboarding.countryCode}} / {{onboarding.currencyCode}}`)
- **Component:** `{{componentName}}` (`{{partNumber}}`) — **{{revisionCode}}**
- **Data Provenance Origin:** `{{sourceOrigin}}` (`GENUINE_PARTNER` | `SYNTHETIC_TEST`)
- **Overall Pilot Status:** `{{overallStatus}}`
- **Engineer Sign-off:** `{{engineerApprovedBy}}` @ `{{engineerApprovedAt}}`

## 1. Software-Generated Calculations & 16-Stage Trace
*(Populate from `evaluation.stages` — clearly labeled as software-generated outputs.)*

## 2. Partner Measurements & Submitted Evidence
*(List all `GENUINE_PARTNER` intake files, SHA-256 checksums, review status, and metadata warnings.)*

## 3. Independent Reference Comparison & Deviations
*(Compare software calculations vs partner CMM/independent calculation sheets with % error and acceptance status.)*

## 4. Isolated Synthetic Test Fixtures
*(Explicitly list any `SYNTHETIC_TEST` records excluded from real industrial pilot accuracy calculations.)*

## 5. Missing Evidence, Estimates & Unverified Assumptions
*(List `missingEvidence` items and any unverified assumptions requiring partner follow-up.)*

## 6. Model Explanations & Warnings
*(Document DFM warnings, CNC simulation clearance notes, and analytical model boundaries.)*

## 7. Engineer-Approved Conclusions & Corrective Actions
*(Final human engineer decision: `VALIDATED`, `VALIDATED_WITH_LIMITATIONS`, or `FAILED`, plus corrective action IDs.)*
