# Phase 2: Solid Circular Shaft Static Strength Engine (`v3.0.0-mvp`)

**Solver Name:** `solid-circular-shaft-static`  
**Solver Version:** `3.0.0-mvp`  
**Source Modules:** `src/engineering/shaftStatic/{types,units,validation,mechanics,engine,index}.ts`

---

## 1. Implemented Equations
- **Cross-Sectional Geometry:** $I = \frac{\pi d^4}{64}\;[\text{mm}^4]$, $J = \frac{\pi d^4}{32}\;[\text{mm}^4]$
- **Power–Torque–Speed:** $P = \frac{2\pi n T}{60}\;[\text{W}]$ (1% relative consistency check when $T, n, P$ are all supplied)
- **Bending Normal Stress:** $\sigma_b = \frac{32M}{\pi d^3}\;[\text{MPa}]$
- **Torsional Shear Stress:** $\tau_{\max} = \frac{16T}{\pi d^3}\;[\text{MPa}]$
- **Plane-Stress von Mises Stress:** $\sigma_{\text{vm}} = \sqrt{\sigma_b^2 + 3\tau_{\max}^2}\;[\text{MPa}]$
- **Factor of Safety:** $n_{\text{actual}} = \frac{S_y}{\sigma_{\text{vm}}}$ (returns `{ unbounded: true, reason: 'ZERO_APPLIED_STRESS' }` when $\sigma_{\text{vm}} = 0$)
- **Theoretical Minimum Diameter:** $d_{\min} = \left[\frac{16\, n_{\text{required}}}{\pi S_y}\sqrt{4M^2 + 3T^2}\right]^{1/3}\;[\text{mm}]$

## 2. Internal Unit System & Supported Conversions
Internal units: `mm`, `N`, `N·mm`, `MPa`, `W`, `RPM`.  
Supported inputs: `mm`/`m`/`inch`, `N·mm`/`N·m`/`lb-ft`, `MPa`/`Pa`/`GPa`/`psi`, `W`/`kW`/`hp`, `RPM`/`rad/s`. Incompatible dimensions, `NaN`, and `±Infinity` throw `UnitConversionError`.

## 3. Material Provenance & Verification Policy
- Resolves catalog materials from `materials_catalog` (`DATABASE_VERIFIED` / `DATABASE_UNVERIFIED`) or explicit user-provided `yieldStrength` (`USER_PROVIDED_VERIFIED` / `USER_PROVIDED_UNVERIFIED`).
- Unverified material data never returns `PASSED`; it returns `UNVERIFIED` (if $n_{\text{actual}} \ge n_{\text{required}}$) or `FAILED`.

## 4. Supported vs. Unsupported Scope
- **Supported:** Homogeneous, isotropic, linear-elastic solid circular shaft under static torque and explicitly supplied resultant bending moment.
- **Unsupported (`UNSUPPORTED`):** Fatigue/cyclic loading, shock/impact, stress concentrations ($K_t$), keyways, shoulders/fillets, axial loads, transverse shear, deflection, angle of twist, critical speed, buckling, thermal stresses, hollow shafts, and composites.
