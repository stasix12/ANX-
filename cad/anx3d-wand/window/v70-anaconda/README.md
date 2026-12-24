# Window + frame for Big Mamba v70 - v79 (Anaconda-style pocket)

| File | What |
|---|---|
| `ANX3D_BigMamba_window_FRAME_v12_final.3mf` | **Frame v12 (final, chosen by the user on the printed handle).** Test frame No. 7 without its number tag: the shape of test frame No. 4 with the border 3.5 mm wide instead of 2.5. Print as placed; install the normal way up (bed side down, on the window). |
| `ANX3D_BigMamba_window+frame_PRINT.3mf` | The 2 mm window (clear filament) + frame v12 on one plate. |
| `ANX3D_BigMamba_WINDOW_2mm.3mf` | The 2 mm window alone (clear filament), the same object as in the set. |
| `ANX3D_window_wide-113mm_v70_perspex-2mm.dxf` / `.svg` / `_TEMPLATE_A4_1to1.pdf` | Perspex 2 mm, 87.4 x 98.6 mm (0.95 mm in from the wall = 0.15 mm clear of the bumps). |
| `ANX3D_BigMamba_window_FRAME_v12_No4-wider_3-widths.3mf`, `window_frame_v12_wider.png` | The test plate the final came from: No. 4 with the border 3.0 / 3.5 / 4.0 mm (tags 6 / 7 / 8). The user picked 7. |
| `BigMamba_v70_anaconda-window.png` | v69 vs v70 pocket and the original click idea (frame v7). |

## Frame v12
- Sits on the 2 mm window, top 0.03 mm under the rim. Outer size 89.21 x 100.36 mm (0.05 mm from the pocket wall), 3.07 mm high, border 3.5 mm, opening 82.21 x 93.36 mm. Pry notch in the middle of the wide end.
- Catch: a notch over each wall bump; the bump's 45 deg underside presses on the frame's 45 deg edge (0.10 mm). No catch at the two wide-end bumps (their undersides print in mid-air; removed from the head in v79) nor at the two slanted-side bumps next to the narrow end, so the narrow end hooks under its bump first and then the sides snap.
- Built with `FREE=5,7 BWI=3.55 build_frame8.py op OUT 0.10 0 -0.62`; checked and exported by `wide12.py` (scripts in `head_rebuild/anaconda_v70/`).
- Checks in CAD: the same build with the 2.5 border equals the delivered No. 4 (0.000 mm3 difference); v12 contains all of No. 4; the final equals printed test frame 7 minus its tag; seated overlap with the head 6.38 mm3 (the catch), identical to No. 4, on v70-v78 and on v79; 0 overlap with the window.

## How it got here (older frame files are in git history)
- v7 / v8: click under all 11 bumps. Lifted at the wide end on the printed handle.
- v9 (No. 1-3): room under the two wide-end bumps. No. 3 (wide end free) sat well only turned over.
- v10 (No. 4-5, commit 4991008): No. 4 also frees the two bumps next to the narrow end. Withdrawn at first, when the user said No. 3 sat well turned over.
- v11: No. 3 turned over, cleaned up. Delivered as final, then superseded: after more test prints the user reported No. 4 as the best fit and asked for it a bit wider -> v12.
