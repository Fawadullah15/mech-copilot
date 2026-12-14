# Phase 1: Engineering & Mathematical Specification (Solid Circular Shaft MVP)

**Solver Name:** `solid-circular-shaft-static`  
**Target Solver Version:** `3.0.0-mvp`  
**Model Scope:** Homogeneous, isotropic, linear-elastic solid circular shaft under static torque and resultant bending moment (ductile yielding).

---

## 1. Governing Mathematical Model

### 1.1 Cross-Sectional Geometry (Solid Circular Shaft)
For shaft diameter $d$ (mm):
- Second moment of area:
  $$I = \frac{\pi d^4}{64} \quad [\text{mm}^4]$$
- Polar second moment of area:
  $$J = \frac{\pi d^4}{32} \quad [\text{mm}^4]$$

### 1.2 Power, Torque, and Rotational Speed Relationship
For torque $T$ ($\text{N}\cdot\text{m}$), rotational speed $n$ ($\text{RPM}$), and power $P$ ($\text{W}$):
- Angular velocity:
  $$\omega = \frac{2\pi n}{60} \quad [\text{rad/s}]$$
- Mechanical power:
  $$P = T \omega = \frac{2\pi n T}{60} \quad [\text{W}]$$
- Kilowatt/RPM engineering form:
  $$T\,[\text{N}\cdot\text{m}] = \frac{9549.2965855 \times P\,[\text{kW}]}{n\,[\text{RPM}]} \approx \frac{9550 \times P\,[\text{kW}]}{n\,[\text{RPM}]}$$
  *(Internal calculations use exact $2\pi / 60$ without rounding $9549.2966$ to $9550$.)*

**Consistency Check:**
- If $T$ and $n$ are supplied (and $P$ is omitted): $P$ is derived.
- If $P$ and $n$ are supplied ($n > 0$, $T$ omitted): $T = \frac{60 P}{2\pi n}$ is derived.
- If $T$, $n$, and $P$ are **all** supplied: validate $|P_{\text{supplied}} - T \cdot \frac{2\pi n}{60}| / \max(P_{\text{supplied}}, 10^{-9}) \le 0.01$ (1% tolerance). If exceeded, return `ERROR` (`INCONSISTENT_POWER_TORQUE`) rather than silently overwriting either value.

### 1.3 Torsional Shear Stress
$$\tau_{\max} = \frac{T c}{J} = \frac{16 T}{\pi d^3}$$
With $T$ in $\text{N}\cdot\text{mm}$ and $d$ in $\text{mm}$, $\tau_{\max}$ is directly in $\text{MPa}$ ($\text{N}/\text{mm}^2$).

### 1.4 Bending Normal Stress
$$\sigma_b = \frac{M c}{I} = \frac{32 M}{\pi d^3}$$
With resultant bending moment $M$ in $\text{N}\cdot\text{mm}$ and $d$ in $\text{mm}$, $\sigma_b$ is directly in $\text{MPa}$.  
*Note:* $M$ must be explicitly supplied by the user for this MVP. Do not infer $M$ from unverified support assumptions.

### 1.5 Combined Stress (Plane-Stress von Mises Criterion)
At the outer fiber surface under combined bending ($\sigma_x = \sigma_b$, $\sigma_y = 0$) and torsion ($\tau_{xy} = \tau_{\max}$):
$$\sigma_{\text{vm}} = \sqrt{\sigma_b^2 + 3\tau_{\max}^2} \quad [\text{MPa}]$$

### 1.6 Actual Factor of Safety & Pass/Fail Condition
$$n_{\text{actual}} = \begin{cases} \dfrac{S_y}{\sigma_{\text{vm}}} & \text{if } \sigma_{\text{vm}} > 0 \\ +\infty \text{ (reported as } \text{null / Unloaded)} & \text{if } \sigma_{\text{vm}} = 0 \end{cases}$$
**Pass condition:** $n_{\text{actual}} \ge n_{\text{required}}$ (strictly evaluated; $n_{\text{required}}$ must be explicitly supplied $> 0$).

### 1.7 Theoretical Minimum Shaft Diameter
Setting $\sigma_{\text{vm}}(d) = \frac{S_y}{n_{\text{required}}}$:
$$\sqrt{\left(\frac{32M}{\pi d^3}\right)^2 + 3\left(\frac{16T}{\pi d^3}\right)^2} = \frac{S_y}{n_{\text{required}}}$$
$$\frac{16}{\pi d^3}\sqrt{4M^2 + 3T^2} = \frac{S_y}{n_{\text{required}}}$$
$$d_{\min} = \left[ \frac{16\, n_{\text{required}}}{\pi S_y} \sqrt{4M^2 + 3T^2} \right]^{1/3}$$
With $M, T$ in $\text{N}\cdot\text{mm}$ and $S_y$ in $\text{MPa}$, $d_{\min}$ is directly in $\text{mm}$.  
**Distinction Rule:** Outputs must separately report:
1. `theoreticalMinDiameterMm` ($d_{\min}$, unrounded or presentation-rounded only, never rounded down).
2. `selectedDiameterMm` (user-supplied diameter under verification, if any).
3. `verifiedDiameterMm` (`selectedDiameterMm` only when verification `status === 'PASSED'`; otherwise `null`).
4. `nominalCatalogSizeMm` (only if an explicitly sourced standard shaft size table is queried; never invented).

---

## 2. Explicit Model Limitations & Unsupported Requests
The solver **explicitly excludes** and must flag as `UNSUPPORTED` if requested:
- Fatigue failure, variable/cyclic loading, endurance limits.
- Shock/impact loading factors.
- Stress concentration factors ($K_t$, $K_f$), keyways, keyseats, shoulders, fillets, grooves.
- Axial combined loading, transverse shear stress ($VQ/It$).
- Shaft deflection, slope, angle of twist, critical speed, rotor dynamics, buckling.
- Thermal stresses, nonlinear/plastic material behavior, composites, hollow shafts.

---

## 3. Unit System Design (Internal Calculation Standard)
Inspecting `src/engineering/units.ts`, the codebase currently normalizes to SI (`m`, `N·m`, `Pa`, `N`, `W`) while exposing `mm` and `MPa` in results. For Phase 2, standardize the shaft engine's **internal calculation unit system** to consistent **mm–N–MPa** (or strictly enforce `units.ts` conversion before equations) with zero intermediate rounding:

| Quantity | Internal Unit | Supported Input Units | Exact Conversion to Internal |
| :--- | :--- | :--- | :--- |
| Length / Diameter | `mm` | `mm`, `m`, `inch` | `m × 1000`, `inch × 25.4` |
| Force | `N` | `N`, `kN`, `lbf` | `kN × 1000`, `lbf × 4.4482216152605` |
| Torque / Moment | `N·mm` | `N·mm`, `N·m`, `lb-ft` | `N·m × 1000`, `lb-ft × 1355.8179483314004` |
| Stress / Strength | `MPa` | `MPa`, `Pa`, `GPa`, `psi` | `Pa × 1e-6`, `GPa × 1000`, `psi × 0.006894757293168361` |
| Power | `W` | `W`, `kW`, `hp` | `kW × 1000`, `hp × 745.6998715822702` |
| Rotational Speed | `RPM` | `RPM`, `rad/s` | `rad/s × 60 / (2π)` |

**Rules:** Every input carries `{ value, unit }`; reject `NaN`, `±Infinity`, incompatible dimensions, and non-physical signs; round only in UI/report formatting; store both `originalInputs` and `normalizedInputs`.

---

## 4. Formal Input Specification
Separate inputs into five explicit provenance buckets:
1. **Required User Inputs (Sizing):** `torque` ($\ge 0$), `bendingMoment` ($\ge 0$, with `torque + bendingMoment > 0` for non-zero sizing), `materialId` (or explicit `yieldStrength` with source), `requiredSafetyFactor` ($> 0$), `loadingCondition` (`"static"`).
2. **Required User Inputs (Verification):** All Sizing inputs **plus** `diameter` ($> 0$).
3. **Optional User Inputs:** `rotationalSpeed` ($\ge 0$), `power` ($\ge 0$), `applicationDescription`, `operatingTemperatureC`.
4. **Material Database Values:** `yieldStrengthMPa`, `tensileStrengthMPa`, `elasticModulusGPa`, `condition`, `sourceOrganization`, `sourceDocument`.
5. **Derived Values:** `powerW` (from $T, n$), `I_mm4`, `J_mm4`, `tauMaxMPa`, `sigmaBMpa`, `vonMisesMPa`, `actualSafetyFactor`, `theoreticalMinDiameterMm`.

---

## 5. Material Database Specification
Existing sources (`src/data/materials.ts` and `materials_catalog` in `server/db/migrations.ts`) must be unified so `materials_catalog` is the single runtime source of truth. Each record must carry:
- Identification: `id`, `name`, `category`, `standardDesignation` (e.g., UNS), `grade`, `condition` (heat treatment).
- Mechanical properties: `yieldStrengthMPa`, `tensileStrengthMPa`, `elasticModulusGPa`, `shearModulusGPa`, `densityKgM3`, `temperatureApplicabilityC`, `propertyBasis` (`"minimum_specified"` vs `"typical"`).
- Traceability: `sourceOrganization`, `sourceDocument`, `sourceIdentifier` (URL/standard ref), `revisionDate`, `dataQualityStatus` (`"verified"` | `"unverified"` | `"user_supplied"`), `lastVerifiedAt`.
- **Policy:** Never use `"typical"` or `"unverified"` values as guaranteed design minimums without an explicit warning and user confirmation. Trustworthy public/standard references include ASTM standards (e.g., ASTM A29, A108, B221), ASM Handbook Vol. 1/2, MMPDS, and MatWeb (with explicit citation of property basis and licensing).

---

## 6. Engineering Result Contract
Replace the current `{ status: 'pass' | 'warning' | 'fail' }` in `src/engineering/types/engineering.ts` with a strict MVP contract:
- `calculationId`, `projectId`, `solverName`, `solverVersion`
- `status`: `'PASSED' | 'FAILED' | 'NEEDS_INPUT' | 'UNSUPPORTED' | 'UNVERIFIED' | 'ERROR'`
- `inputSnapshot` (original user values + units), `normalizedInputs` (internal units)
- `materialSnapshot` + `materialSource`
- `geometry` (`I_mm4`, `J_mm4`, `selectedDiameterMm`, `theoreticalMinDiameterMm`, `verifiedDiameterMm`)
- `loads` (`torqueNmm`, `bendingMomentNmm`, `rotationalSpeedRpm`, `powerW`)
- `equationsUsed` (symbolic + substituted strings)
- `results` (`torsionalShearStressMPa`, `bendingStressMPa`, `vonMisesStressMPa`, `actualSafetyFactor`, `requiredSafetyFactor`, `safetyMarginPercent`)
- `missingInputs`, `warnings`, `assumptions`, `limitations`, `disclaimer`, `timestamp`
