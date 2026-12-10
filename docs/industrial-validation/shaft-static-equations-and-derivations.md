# Shaft Static Equations and Independent Derivations

**Solver:** `solid-circular-shaft-static` (`v3.0.0-mvp`)  
**Internal Calculation Units:** Length = `mm`, Force = `N`, Torque/Moment = `N·mm`, Stress = `MPa` (`N/mm²`), Power = `W`, Speed = `RPM`.

## 1. Cross-Sectional Geometry (Solid Circle, Diameter `d`)
- Cross-sectional area: `A = π d² / 4` [mm²]
- Second moment of area: `I = π d⁴ / 64` [mm⁴]
- Polar second moment of area: `J = π d⁴ / 32` [mm⁴]
- Bending section modulus: `Z = I / (d/2) = π d³ / 32` [mm³]
- Polar section modulus: `Zp = J / (d/2) = π d³ / 16` [mm³]

## 2. Power–Torque–Speed Relationship
- Angular velocity: `ω = 2π n / 60` [rad/s] for `n` in RPM.
- Mechanical power: `P = T_Nm · ω = (2π n T_Nm) / 60` [W], where `T_Nm = T_Nmm / 1000`.
- Equivalent kW form: `T(N·m) = 9549.2965855... × P(kW) / n(RPM)`.
- Consistency check: If `T`, `n`, and `P` are all supplied, relative difference `|P_supplied - P_calc| / max(|P_supplied|, |P_calc|, 1e-9)` must be `<= 0.01` (1%), else `ERROR` (`INCONSISTENT_POWER_TORQUE`).

## 3. Nominal Outer-Fiber Stresses
- Bending normal stress: `σ_b = M · c / I = M / Z = 32 M / (π d³)` [MPa] for `M` in N·mm, `d` in mm.
- Torsional shear stress: `τ_max = T · c / J = T / Zp = 16 T / (π d³)` [MPa] for `T` in N·mm, `d` in mm.

## 4. Plane-Stress von Mises Equivalent Stress
At the critical outer-surface point under pure bending normal stress `σ_x = σ_b`, `σ_y = 0`, and torsional shear `τ_xy = τ_max`:
- Principal stresses: `σ_1,2 = σ_b / 2 ± sqrt((σ_b / 2)² + τ_max²)`, `σ_3 = 0`.
- Plane-stress von Mises: `σ_vm = sqrt(σ_1² - σ_1·σ_2 + σ_2²) = sqrt(σ_b² + 3 τ_max²)` [MPa].
- Numerical implementation uses `Math.hypot(σ_b, sqrt(3) * τ_max)` to prevent intermediate squaring overflow/underflow.

## 5. Static Factor of Safety
- `n_actual = Sy / σ_vm` (for `σ_vm > 0`).
- Zero loading (`σ_vm = 0`): returns `{ unbounded: true, reason: 'ZERO_APPLIED_STRESS' }` (never `Infinity` or `NaN`).
- Pass condition: `n_actual >= n_required` AND material provenance is verified (otherwise `UNVERIFIED` or `FAILED`).

## 6. Theoretical Minimum Diameter Derivation
Substituting `σ_b = 32M / (πd³)` and `τ_max = 16T / (πd³)` into `σ_vm = sqrt(σ_b² + 3τ_max²)`:
`σ_vm = (16 / (π d³)) · sqrt((2M)² + 3T²) = (16 / (π d³)) · sqrt(4M² + 3T²)`.
Setting `σ_vm = Sy / n_required` and solving for `d`:
`d³ = (16 · n_required / (π · Sy)) · sqrt(4M² + 3T²)`
`d_min = [ (16 · n_required / (π · Sy)) · sqrt(4M² + 3T²) ]^(1/3)` [mm].
Dimensional check: `(N·mm / (N/mm²))^(1/3) = (mm³)^(1/3) = mm`.
When `T = 0` and `M = 0`, `d_min = 0` mm. Never rounded down.
