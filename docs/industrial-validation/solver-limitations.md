# Solver Limitations — `solid-circular-shaft-static` (`v3.0.0-mvp`)

This solver evaluates **static nominal yielding only** for a uniform solid circular shaft. The following physical phenomena are **explicitly excluded** and cause `UNSUPPORTED` rejection when requested, or require separate engineering analysis outside this MVP:

1. **Fatigue & Cyclic Loading:** Rotating shafts under transverse bending experience reversed cyclic stress (`±σ_b`) every revolution; S-N / Goodman / Gerber endurance assessment is NOT performed.
2. **Stress Concentrations:** Keyways, keyseats, snap-ring grooves, splines, press fits, and stepped shaft shoulders/fillets (`Kt`, `Kts`, `Kf`, `Kfs`) are NOT included.
3. **Combined Axial & Transverse Shear Loads:** Axial thrust (`F_a / A`) and transverse shear (`VQ / It`) are excluded.
4. **Deflection, Slope & Twist:** Lateral bending deflection, bearing slope limits, and torsional angle of twist (`θ = TL / GJ`) are NOT calculated.
5. **Rotor Dynamics & Buckling:** Critical speeds, Campbell diagrams, whirling, and Euler/torsional buckling are NOT assessed.
6. **Non-Circular / Hollow Geometries & Composites:** Hollow shafts, rectangular/splined sections, and anisotropic/composite materials are rejected as `UNSUPPORTED`.
7. **Thermal, Shock/Impact & Plasticity:** Elevated temperature strength derating, shock factors, and post-yield plasticity are excluded.
8. **Support Reactions & Bearing Sizing:** Support reactions and bearing life (`ISO 281`) must be supplied/calculated separately; this solver takes an already-resolved resultant bending moment `M`.

## Future Phase 7 Fatigue Requirements (Not Implemented in Phase 6)
A future fatigue module will require: alternating/mean torque and bending moments, surface finish factor `ka`, size factor `kb`, load/reliability/temperature factors, notch sensitivity `q` and geometric `Kt`/`Kts`, Marin-modified endurance limit `Se`, and Goodman/Soderberg/ASME-Elliptic evaluation.
