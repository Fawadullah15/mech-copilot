# Engineering Model and Assumptions — Solid Circular Shaft Static Solver

**Solver:** `solid-circular-shaft-static`  
**Version:** `3.0.0-mvp`  
**Status:** Uncertified software aid; requires independent licensed engineer review.

## 1. Supported Physical Model
- **Geometry:** Solid circular shaft cross-section of uniform diameter `d` (mm).
- **Material:** Homogeneous, isotropic, linear-elastic ductile material characterized by static yield strength `Sy` (MPa).
- **Loading:**
  - Static torque `T` (normalized to N·mm; `1 N·m = 1000 N·mm`).
  - Explicitly supplied static resultant bending moment `M` (normalized to N·mm).
  - Optional rotational speed `n` (RPM) and power `P` (W) for `P = 2πnT / 60` consistency checking (1% relative tolerance).
- **Failure Criterion:** Plane-stress von Mises distortion-energy yielding criterion at the outer surface fiber (`σ_vm <= Sy / n_required`).

## 2. Explicit Assumptions
1. Cross-sections remain plane and circular during torsion and bending (Euler–Bernoulli bending + Saint-Venant circular torsion).
2. Material behaves linearly elastically up to `Sy` and is isotropic and homogeneous.
3. Stresses are nominal outer-fiber stresses without geometric stress concentration factors (`Kt = 1.0`, `Kts = 1.0`).
4. Bending moment `M` is an already-resolved resultant static bending moment; support reactions and shear/moment diagrams are outside this solver.
5. Required factor of safety `n_required` is explicitly supplied by the engineer (never silently defaulted).

## 3. Rotating Shaft & Fatigue Disclaimer
When rotational speed `n > 0` and bending moment `M > 0` are supplied, outer surface fibers experience **fully reversed cyclic bending stress** once per revolution even under a spatially constant external bending moment. This solver emits an explicit warning and **does NOT assess fatigue life, endurance limit, or notch sensitivity**.
