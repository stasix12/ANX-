# Window + frame for Big Mamba v70 - v73 (Anaconda-style pocket)

| File | What |
|---|---|
| `ANX3D_BigMamba_window_FRAME_v11_final.3mf` | **Frame v11 (final).** Print as placed; install with the smooth bed side UP. It is test frame No. 3 of v9 used upside down - the way it sat well on the user's printed handle - cleaned up: no tag, grooves or dots, 0.4 mm chamfer on the visible inner edge. |
| `ANX3D_BigMamba_window+frame_PRINT.3mf` | The 2 mm window (clear filament) + frame v11 on one plate. |
| `ANX3D_window_wide-113mm_v70_perspex-2mm.dxf` / `.svg` / `_TEMPLATE_A4_1to1.pdf` | Perspex 2 mm, 87.4 x 98.6 mm (0.95 mm in from the wall = 0.15 mm clear of the bumps). |
| `ANX3D_BigMamba_window_FRAME_click-v9_3-fits.3mf`, `window_frame_v9_marked.png` | The v9 test set (No. 1-3) the final came from. |
| `BigMamba_v70_anaconda-window.png` | v69 vs v70 pocket and the original click idea (frame v7). |

## How v11 holds
Turned over, the frame's 45 deg edge sits on top of the upper ramps of nine bumps (not under them): a press fit. In CAD it is free 0.3 mm above its seat and overlaps the bumps by 14.9 mm3 when fully down (1.5-1.9 mm3 per bump); at the two wide-end bumps it has full clearance. No overlap with the window.

## What did not work (frames v7, v8, v10 - removed)
The click-under design never seated on the printed handle: the frame is a stiff closed ring and cannot bow in 0.75 mm to pass the bumps, least of all at the short narrow end; and printed grip-down the catch faces of the two wide-end bumps are flat ceilings that sag. v8 (more preload at the wide end) lifted more. v9 No. 3 (wide end free) still did not seat the right way up, but sat well turned over.

Scripts: `head_rebuild/anaconda_v70/` (`build_frame8.py`, `final11.py`, `perbump.py`, `hook.py`, `mark_frames.py`, `export70.py`).
