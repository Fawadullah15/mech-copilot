# Reference Benchmark Results — Independent First-Principles Comparison

**Test Suites:**
- `src/engineering/__tests__/shaft_static_mvp.test.ts` (8 tests)
- `src/engineering/__tests__/shaft_static_benchmark_p6.test.ts` (8 tests, independent first-principles reference solver)

## Benchmark Comparison Table (Selected Cases)

| Benchmark Case | Inputs | Independent Reference | Production Solver | Max Rel. Error | Status |
|---|---|---|---|---|---|
| **Case A: Combined Loading** | `T=500 Nm, M=300 Nm, d=40 mm, Sy=250 MPa, n=2` | `σ_b=47.74648 MPa, τ=39.78874 MPa, σ_vm=83.84007 MPa, n=2.98187, d_min=35.01390 mm` | Exact match within `1e-12` | `< 1e-12` | `PASSED` |
| **Case B: Power Relationship** | `T=500 Nm, n=1450 RPM` | `P = 75.92182 kW` | `75.92182 kW` | `< 1e-12` | `PASSED` |
| **Pure Torsion** | `T=500 Nm, M=0, d=20..120 mm` | `σ_b=0, σ_vm=√3·τ` | Exact match | `< 1e-12` | `PASSED` |
| **Pure Bending** | `T=0, M=300 Nm, d=20..120 mm` | `τ=0, σ_vm=σ_b` | Exact match | `< 1e-12` | `PASSED` |
| **Mixed Imperial Units** | `lb-ft, inch, psi, hp, rad/s` (equiv. Case A+B) | `σ_vm=83.84007 MPa, d_min=35.01390 mm` | Match within `< 1e-2` (input rounding) | `< 1e-4` | `PASSED` |
| **Boundary FoS** | `d = d_min * (1 ± 1e-6)` | `+1e-6` passes, `-1e-6` fails | `+1e-6: PASSED`, `-1e-6: FAILED` | Exact | `PASSED` / `FAILED` |
| **Zero Loading** | `T=0, M=0` | `d_min=0`, unbounded FoS | `d_min=0`, `{ unbounded: true }` | Exact | `PASSED` |
| **Extremes & Validation** | `0.001..500,000 Nm`, `d=0.1 mm`, `NaN`, `0`, bad units, >1% power mismatch | Finite outputs; `ERROR` on invalid | Finite outputs; `ERROR` on invalid | Exact | `ERROR` / Finite |
