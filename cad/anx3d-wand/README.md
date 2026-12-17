# ANX3D sofa / curtain cleaning wand - print files

Saved here so the CAD files survive cloud-session resets.

| File | What it is |
|---|---|
| `ANX3D_v53B_FLUSH_SHORT_HANDLE_smooth.3mf` | Older handle v53B (ring flush with the head), backup of the user's copy. |
| `ANX3D_v58_SHORT_HANDLE.3mf` | Grip handle v58 (threaded ring, smooth flare to the grip, stop 12 deg earlier). Fits head v48. |
| `ANX3D_v60_SHORT_HANDLE.3mf` | v58 with the flare cut flush with the two ring-end faces beside the spray-tube slot (radial planes at +-30 deg). No shelf or spike over the gap: the ring-end face runs straight up and its outline is the flare's arc into the grip. Ring, thread, ring ends, channel lips, front half and grip are untouched (checked: every vertex outside the cut is identical to v58 within 0.00002 mm). Stop face loses 2.6 % of its area, only inside the gap. |
| `slot_trim.py` | Script that makes v60 from v58 (trimesh + manifold3d): `python slot_trim.py v58.3mf v60.3mf`. |
| `v60_preview.png` | Close-up cut-away of one ring end: v59 attempt (top) vs v60 (bottom). |
| `v60_changes_vs_v58.png` | v60 with the only material removed from v58 shown in red. |
| `ANX3D_v63_HEAD_WIDE-113mm.3mf` | Suction head v63: nozzle 88 -> 113 mm (12.5 mm per side), suction slot 75.9 -> 100.9 mm (gap 4.2 mm unchanged). Widening follows the nozzle axis; the window frame, its seat ledges, corners and bevels move out rigidly so the frame keeps the original width all round (only the plain middle of the window is stretched). Neck, thread, shutter track, ANX3D logo, back spray channel and its panel untouched. Same thread as v48: screws into v60 and stops at the same angle. Print upside down (spigot on the bed). |
| `ANX3D_v63_HEAD+v60_SHORT_HANDLE_print.3mf` | Print plate (Bambu H2D 350x320): head v63 upside down on its thread end + handle v60 on its ring end, separate objects (one colour each). |
| `ANX3D_v64_ONE-PIECE_WIDE-113mm.3mf` | One-piece wand: head v63 (113 mm) + handle v60 fused in the screwed-home position, thread zone filled solid (no thread). Outside identical to the screwed pair; air bore (514 mm2) and spray-tube slot unchanged. 296.4 mm tall, printed nozzle down like the original white v34. |
| `ANX3D_v64_ONE-PIECE_WIDE-113mm_2-colours.3mf` | Same, split at the ring bottom into HEAD_colour-1 + HANDLE_colour-2 (Assemble in Bambu Studio; one filament change). Preview `v64_one-piece.png`. |
| `ANX3D_v65_SHORT_one-piece_WIDE-113mm_2-colours.3mf` | One-piece wand v55 (no ring, like the original white wand, WESTPAK screw holes kept) with the head widened to 113 mm exactly like v63 (window frame proportional). Two touching parts for two colours: HEAD (pink) / GRIP (black), split at the collar top as in v55. Same print placement as the user's v55 file. Preview `v65_one-piece.png`. |
| `source/ANX3D_v55_SHORT_one-piece_2-colours.3mf` | User's v55 one-piece two-colour file (source of v65). |
| `ANX3D_BigMamba_v69_one-piece_2-colours.3mf` | **Big Mamba** v69: v65 one-piece + glide lips (R 2 mm, `round_face.py`) + uniform mouth (`uniform_ends.py`) + window seat ledge narrowed 5 -> 2.5 mm (`slim_ledge.py`): the opening grows 2.5 mm all round and lines up with the slim snap frame v4; perspex still rests on 2.2 mm of ledge. Previews `BigMamba_v66_glide-lips.png`, `BigMamba_v67_uniform-mouth.png`, `v69_slim_ledge.png`. |
| `ANX3D_BigMamba_v69_HEAD_screw-on.3mf` | Same head as screw-on (v63 base), for handle v60. Print upside down on the thread end. |
| `ANX3D_BigMamba_v73_one-piece_2-colours.3mf` | **Big Mamba v73** (current): v72 + the Anaconda's snake on the floor under the window, 1:1 and starting at the handle end of the window: raised head 29 x 60 mm up to 2.24 mm, sunken outline and forked tongue up to 2.1 mm (at least 1.6 mm of wall left everywhere). Nothing else changed. Picture `BigMamba_v73_snake.png`, scripts + the design solids in `head_rebuild/snake/`. |
| `ANX3D_BigMamba_v73_HEAD_screw-on.3mf` | Screw-on head with the same snake (v70 pocket), for handle v62. |
| `ANX3D_BigMamba_v73_one-piece_2-colours_grip-down_base-disc.3mf` | v73 turned over to stand on the grip end, with the d124 anti-fall base disc (same disc as the v72 file below). |
| `ANX3D_BigMamba_v73_ONE-PART.3mf` | v73 as one single body (head + grip fused, one colour). Same geometry as the 2-colours file; no wall at the old colour border. |
| `ANX3D_BigMamba_v73_ONE-PART_grip-down_base-disc.3mf` | The same single body, turned over to stand on the grip end, with the d124 anti-fall base disc. |
| `ANX3D_BigMamba_v72_one-piece_2-colours.3mf` | **Big Mamba v72**: v70 with the small spray-tube hole at the grip end made a straight round 17.0 mm cylinder for its whole length (was 16.2 wide and only 15.2-15.8 in the tilt direction, measured square to its axis). Anchored at the hole edge facing the big bore; the wall around it is x 17/16.2 (2.71 -> 2.83 mm), the lobe is 0.5 mm wider per side and 1.2-2 mm longer, the open channel below follows. Big bore 36.0, the web between the holes, the end face and everything more than 50 mm from the end are unchanged. Head = v70. Picture `BigMamba_v72_hole-17mm-round.png`, scripts `head_rebuild/hole17/` (`widen_hole.py`, check `roundchk.py`). (v71 = 17.0 wide but still tapered, in git history.) |
| `ANX3D_v62_SHORT_HANDLE.3mf` | Screw-on handle v60 with the same round 17.0 mm hole (for the screw-on heads). |
| `ANX3D_BigMamba_v72_one-piece_2-colours_grip-down_base-disc.3mf` | v72 turned over to print standing on the grip end (head up), with an anti-fall base disc like on the user's Anaconda file: d124 x 1.6 mm on the bed, fused to the grip part only in the first 0.5 mm (0.5 mm under the rim), 1 mm gap above = cut line; both holes stay open. Bed contact 671 -> 10826 mm2; centre of mass 163 mm high, 54 mm inside the disc edge. Geometry of the wand = v72. Picture `BigMamba_v72_base-disc.png`, script `head_rebuild/base_disc/base_disc.py`. |
| `ANX3D_BigMamba_v70_one-piece_2-colours.3mf` | **Big Mamba v70**: v69 with the window pocket made like the Anaconda (v62): seat -> rim top 5.10 mm (seat ledge raised 0.51 mm, width stays 2.5), old snap groove filled, 11 click bumps (12.3 x 0.8 mm, 45 deg catch) at the Anaconda's places. Nothing else changed. Needs the v70 window (87.4 x 98.6) + frame v7: `window/v70-anaconda/`. Picture `BigMamba_v70_anaconda-window.png`, scripts `head_rebuild/anaconda_v70/`. |
| `ANX3D_BigMamba_v70_HEAD_screw-on.3mf` | Same v70 pocket on the screw-on head (handle v60). Print upside down on the thread end. |
| `ANX3D_narrow-88mm_v69_one-piece_2-colours.3mf` | Narrow 88 mm one-piece (user's v55) with the same 2.5 mm window ledge; nothing else changed. |
| `ANX3D_narrow-88mm_v69_HEAD_screw-on.3mf` | Narrow screw-on head (v48) with the same 2.5 mm window ledge. Print upside down on the thread end. |
| `window/` | Perspex 2 mm window (DXF / SVG / 1:1 PDF / stencil) + snap-in frame for the wide head (fits v63 and v65). `window/narrow-88mm/`: the same for the narrow 88 mm head (v55 / v48). |
| `ANX3D_v48_HEAD_rebuilt.3mf` | Head v48 rebuilt from the v34 source (volume 149755 mm3 = original). Backup. |
| `v63_vs_v48_head.png`, `v63_window_frame.png` | Old vs new head (front / back / side) and the window frame: original / v62 (stretched) / v63 (proportional). |
| `source/ANX3D_handle_SHORT_v34_WIDE_print.stl` | One-piece v34 wand (user's file) - source of the head. |
| `head_rebuild/` | Scripts + font to rebuild head v48 from v34 and widen it (`bash run.sh <python>`). |

Print: ABS, 100% infill, 6 walls, fan max 20%, ring end on the bed.
