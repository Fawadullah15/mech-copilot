# Quantum MechAI — Manufacturing Cost Intelligence

**Governing Modules:** [costIntelligenceService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/costIntelligenceService.ts), [manufacturingResourceService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/manufacturingResourceService.ts), [migration019.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration019.ts)

---

## 1. Cost Database & Non-Fabrication Guarantee
Uses `pricing_rates`, `pricing_rate_history`, `country_pricing_profiles`, and `currency_exchange_rates` with workspace & country scoping (`PK`, `US`, `DE`, `CN`, `AE`), quotation expiry checks (`expiryDate`), and persisted `cost_estimates` snapshots.

If required pricing rates (`material`, `machine_*`, `labor_operator`) or cycle/setup/mass inputs are missing or unconfigured:
- `isComplete = false`
- `verificationStatus = 'INPUT_INCOMPLETE'`
- `totals.perUnitCost = null` and `totals.totalBatchCost = null`
- Exact `missingRates` and `expiredRates` arrays are returned. **Zero arbitrary fallback prices are invented.**

---

## 2. Fixed vs Variable Cost Breakdown (`POST /api/resources/cost/estimate`)
- **Fixed Costs:** `setupCost` (amortized across batch quantity).
- **Variable Costs Per Unit:** `rawMaterialCost`, `materialWasteCost`, `machineOperatingCost`, `cuttingToolCost`, `laborCost`, `inspectionCost`, `otherConfiguredCosts` (e.g., configured electricity rate).
- **Totals:** `perUnitCost = setupCost / quantity + totalVariableCostPerUnit` and `totalBatchCost`.

---

## 3. Alternative Cost Comparison (`POST /api/resources/cost/compare`)
Compares unit and batch economics across batch quantities (e.g., `1`, `25`, `100`), candidate materials, and regional rate profiles via `compare_cost_alternatives`.
