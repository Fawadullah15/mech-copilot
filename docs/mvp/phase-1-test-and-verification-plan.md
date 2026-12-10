# Phase 1: Independent Test & Verification Plan

**Test Runner:** `tsx --test` (Node native test runner)  
**Target Coverage:** Deterministic unit conversions, shaft math, input policy, DB persistence, Gemini tool-calling, API contracts, and E2E workflow.

---

## 1. Independent Reference Fixtures (Hand-Derived)

### Test Case A: Combined Bending and Torsion
**Inputs:**
- $T = 500\text{ N}\cdot\text{m} = 500{,}000\text{ N}\cdot\text{mm}$
- $M = 300\text{ N}\cdot\text{m} = 300{,}000\text{ N}\cdot\text{mm}$
- $d = 40\text{ mm}$
- $S_y = 250\text{ MPa}$
- $n_{\text{required}} = 2.0$

**Independent Analytical Derivation:**
1. $\sigma_b = \dfrac{32 M}{\pi d^3} = \dfrac{32 \times 300{,}000}{\pi \times 40^3} = \dfrac{150}{\pi} = 47.7464829\text{ MPa}$
2. $\tau_{\max} = \dfrac{16 T}{\pi d^3} = \dfrac{16 \times 500{,}000}{\pi \times 40^3} = \dfrac{125}{\pi} = 39.7887358\text{ MPa}$
3. $\sigma_{\text{vm}} = \sqrt{\sigma_b^2 + 3\tau_{\max}^2} = \dfrac{\sqrt{150^2 + 3(125)^2}}{\pi} = \dfrac{\sqrt{69{,}375}}{\pi} = 83.8400721\text{ MPa}$
4. $n_{\text{actual}} = \dfrac{S_y}{\sigma_{\text{vm}}} = \dfrac{250}{83.8400721} = 2.9818677$
5. $d_{\min} = \left[\dfrac{16 \times 2.0}{\pi \times 250}\sqrt{4(300{,}000)^2 + 3(500{,}000)^2}\right]^{1/3} = \left[\dfrac{32{,}000 \times 1053.565375}{250\pi}\right]^{1/3} = 35.0139006\text{ mm}$
6. **Expected Status:** `PASSED` ($2.98187 \ge 2.0$, $40\text{ mm} \ge 35.01390\text{ mm}$).

**Tolerance:** Absolute error $\le 10^{-4}$ for stresses/diameter/FoS.

### Test Case B: Power Calculation
**Inputs:** $T = 500\text{ N}\cdot\text{m}$, $n = 1450\text{ RPM}$  
**Derivation:** $P = \dfrac{2\pi (1450)(500)}{60} = 75{,}921.82246\text{ W} = 75.92182\text{ kW}$.  
**Tolerance:** $\le 10^{-4}\text{ kW}$.

---

## 2. Required Verification Matrix

| Test Category | Cases Required | Expected Outcome |
| :--- | :--- | :--- |
| **Pure Torsion** | $M = 0$, $T = 500\text{ N}\cdot\text{m}$ | $\sigma_b = 0$, $\sigma_{\text{vm}} = \sqrt{3}\tau_{\max}$ |
| **Pure Bending** | $T = 0$, $M = 300\text{ N}\cdot\text{m}$ | $\tau_{\max} = 0$, $\sigma_{\text{vm}} = \sigma_b$ |
| **Zero Loading** | $T = 0, M = 0$ | $\sigma_{\text{vm}} = 0$, $d_{\min} = 0$, explicit unloaded FoS (no `999` magic number) |
| **Invalid Geometry / Material** | $d \le 0$, $S_y \le 0$, `NaN`, `Infinity` | `ERROR` / `INPUT_INCOMPLETE` |
| **Missing Required Inputs** | Missing `materialId`, missing `requiredSafetyFactor` | `NEEDS_INPUT` (`INPUT_INCOMPLETE`); **zero silent defaults** |
| **Unit Conversions** | `lb-ft`, `inch`, `psi`, `kN`, `hp`, `rad/s`, incompatible dimension | Exact SI/internal conversion; incompatible dimensions rejected |
| **Inconsistent Power & Torque** | $T = 500\text{ N}\cdot\text{m}, n = 1450\text{ RPM}, P = 10\text{ kW}$ | `ERROR` (`INCONSISTENT_POWER_TORQUE`) |
| **Unsupported Requests** | Fatigue, keyway, hollow shaft, axial load | `UNSUPPORTED` with explicit limitation message |
| **Extreme Values / Stability** | Very small ($T = 10^{-3}\text{ N}\cdot\text{m}$) and very large ($T = 10^6\text{ N}\cdot\text{m}$) | Finite, accurate without overflow/underflow |
| **Persistence Reproducibility** | Save run -> mutate material catalog -> reload run | Saved `analysis_runs` & `reports` retain original snapshot values |
| **Gemini Agent (SDK Mock + Live Smoke)** | Multi-turn missing-input -> tool execution -> report | Gemini never computes numbers; all outputs match backend engine |
