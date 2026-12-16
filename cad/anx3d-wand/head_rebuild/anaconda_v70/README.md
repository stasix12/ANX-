# Big Mamba v70 - window pocket copied from the Anaconda (v62)

Measured on the user's `Anaconda - model without hose tail ANX3D_v62_1.3mf` (head + 11 separate bump bodies), relative to its window seat plane (fit residual 0.000 mm):

- seat -> top of rim: **5.10 mm**; seat ledge 5.0 mm wide; wall straight.
- **11 click bumps** on the inner wall, 12.3 mm long, **0.80 mm** deep, profile (height above seat -> depth): 2.62 -> 0, 3.42 -> 0.80, 3.62 -> 0.80, 4.67 -> 0 (45 deg catch underneath, 37 deg ramp on top).
- positions: 2 on the wide (mouth) end, 2 on each straight side, 2 on each slanted side, 1 in the middle of the narrow end - see `anaconda_click_spec.json`.

Applied to Big Mamba v69 (one-piece and screw-on head, `anaconda_pocket.py`): old snap groove filled, seat raised 0.51 mm (5.61 -> 5.10 deep, ledge width stays 2.5 mm), 11 bumps at the same places. Nothing removed, nothing added outside the window zone. Frame: `build_frame7.py`; window outline + cut files: `export70.py`; 3MF: `export3mf.py`. Analysis scripts: `hmap.py`, `ana_*.py`, `cmp.py`, `seat.py` (need trimesh + manifold3d + shapely; `rnd.py` = helpers).
