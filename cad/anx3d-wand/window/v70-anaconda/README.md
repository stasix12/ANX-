# Window + frame for Big Mamba v70 - v79 (Anaconda-style pocket)

| File | What |
|---|---|
| `ANX3D_BigMamba_window_FRAME_v12_No4-wider_3-widths.3mf`, `window_frame_v12_wider.png` | **Frame v12 (current test).** After printing, the user reported that test frame **No. 4** (v10 set) fits best, and asked for it a bit wider. Read as: a wider border (the outer size cannot grow - it is 0.05 mm from the pocket wall). One plate, three frames = No. 4 with the border 3.0 / 3.5 / 4.0 mm instead of 2.5 (snap-off tags **6 / 7 / 8**). Outer shape, height, catch edges and pry notch are exactly No. 4's; only the inner edge moves in, over the window. Installed the normal way up (bed side down on the window). |
| `ANX3D_BigMamba_window_FRAME_v11_final.3mf` | **Frame v11 (final).** Print as placed; install with the smooth bed side UP. It is test frame No. 3 of v9 used upside down - the way it sat well on the user's printed handle - cleaned up: no tag, grooves or dots, 0.4 mm chamfer on the visible inner edge. |
| `ANX3D_BigMamba_window+frame_PRINT.3mf` | The 2 mm window (clear filament) + frame v11 on one plate. |
| `ANX3D_window_wide-113mm_v70_perspex-2mm.dxf` / `.svg` / `_TEMPLATE_A4_1to1.pdf` | Perspex 2 mm, 87.4 x 98.6 mm (0.95 mm in from the wall = 0.15 mm clear of the bumps). |
| `ANX3D_BigMamba_window_FRAME_click-v9_3-fits.3mf`, `window_frame_v9_marked.png` | The v9 test set (No. 1-3) the final came from. |
| `BigMamba_v70_anaconda-window.png` | v69 vs v70 pocket and the original click idea (frame v7). |

## How v11 holds
Turned over, the frame's 45 deg edge sits on top of the upper ramps of nine bumps (not under them): a press fit. In CAD it is free 0.3 mm above its seat and overlaps the bumps by 14.9 mm3 when fully down (1.5-1.9 mm3 per bump); at the two wide-end bumps it has full clearance. No overlap with the window.

## Frame v12 = No. 4, wider border
No. 4 (v10, commit 4991008): wide end free, no catch at the two slanted-side bumps next to the narrow end; the narrow end hooks under its bump first, then the sides snap. Built with `FREE=5,7 build_frame8.py op OUT 0.10 0 -0.62`; v12 adds `BWI=3.05 / 3.55 / 4.05` (border + 0.05). `wide12.py` checks and exports: rebuild with the 2.5 border equals the delivered No. 4 (0.000 mm3 difference); the wider frames contain all of No. 4 (0 removed); seated overlap with the head 6.38 mm3, the same as No. 4, on v70-v78 and on v79; 0 overlap with the window.

## Earlier frames (v7, v8, v10 files removed; in git history)
Note: v10 was withdrawn when the user said No. 3 sat well turned over (-> v11); later the user reported No. 4 of v10 as the best fit (-> v12). What was understood at the time: the click-under design did not seat on the printed handle: the frame is a stiff closed ring and cannot bow in 0.75 mm to pass the bumps, least of all at the short narrow end; and printed grip-down the catch faces of the two wide-end bumps are flat ceilings that sag. v8 (more preload at the wide end) lifted more. v9 No. 3 (wide end free) still did not seat the right way up, but sat well turned over.

Scripts: `head_rebuild/anaconda_v70/` (`build_frame8.py`, `final11.py`, `perbump.py`, `hook.py`, `mark_frames.py`, `export70.py`).
