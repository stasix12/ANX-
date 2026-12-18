# Window + click frame for Big Mamba v70 (Anaconda system)

| File | What |
|---|---|
| `ANX3D_BigMamba_window_FRAME_click-v8_2-fits.3mf` | **Frame v8 (current)** - fixes v7 lifting at the wide end. The pocket wall at the wide end leans 0.14 mm between the catch height and the top, so with v7 the two wide-end bumps only touched the frame (seated overlap 0.00 mm3 vs 0.92 at the other nine). In v8 the frame's catch edge follows the same wall each bump sits on: every bump presses. Two frames on the plate: 1 dot = wide end pressed 0.15 mm (1.16 mm3), 2 dots = 0.25 mm (1.93 mm3); the other nine bumps 0.10 mm as before. Head unchanged. Build `build_frame8.py`, per-bump check `perbump.py` (in `head_rebuild/anaconda_v70/`). |
| `ANX3D_BigMamba_window+click-frame_PRINT.3mf` | **Ready set** for Big Mamba v70 / v72: the 2 mm window (clear filament) + one click frame v7, medium fit (P 0.1), no marking dots. Two objects, flat. Picture `BigMamba_window+click-frame.png` (window in, frame on top, cut through a bump). |
| `ANX3D_BigMamba_v70_window_PRINT_3-frames+window.3mf` | One plate: click frame v7 in 3 fits (1 / 2 / 3 dots at the wide end) + the 2 mm window (clear filament). Print flat as placed. |
| `ANX3D_window_wide-113mm_v70_perspex-2mm.dxf` / `.svg` / `_TEMPLATE_A4_1to1.pdf` | Perspex 2 mm, **87.4 x 98.6 mm** (0.95 mm in from the wall = 0.15 mm clear of the bumps). The v69 perspex (0.3 mm in) is too big for v70: it hits the bumps. |
| `BigMamba_v70_anaconda-window.png` | v69 vs v70 pocket, assembly, cut through a bump with the Anaconda outline on top. |

Frame v7: sits on the window (2.0 mm), top 0.03 mm under the rim (flush), border 2.5 mm, notch over each bump; its outer edge turns in at 45 deg under the bump's 45 deg catch, so the bumps press it down onto the window. P = how much: 1 dot 0.0 mm, 2 dots 0.1 mm, 3 dots 0.2 mm. Pry notch in the middle of the wide end.

Checked on both v70 heads (one-piece and screw-on): window drops in past the bumps with no contact and rests on 480 mm2 of ledge; frame / window overlap 0; seated catch overlap 0.8 / 7.8 / 17.3 mm3; pushing in peaks at 58-69 mm3 (needs a firm press, like the v6 test frames).
