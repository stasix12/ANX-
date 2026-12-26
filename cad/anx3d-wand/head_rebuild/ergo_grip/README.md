# Wave grip, one part, no suction regulation (Big Mamba v82)

The user sent video frames of another printed wand and asked for its shape: first "like it" (v80, v81 - removed, too mild),
then "1:1, delete the suction-regulation mechanism if needed". v82 follows that silhouette as closely as the Big Mamba's
own bore, spray-tube channel and head allow. It is drawn from the frames; it is not a scan of that part.

`ergo3.py IN_ONE-PART.3mf OUT.pkl` works on the whole one-part v79 wand and adds a skin from z 86 (behind the window) to the hose end (z 273.31).
It only adds material. Angles are about the bore axis (175, 190): 0 = top / palm side (+y), +-90 = sides, 180 = the open spray-tube channel.

| Feature | Numbers |
|---|---|
| Knuckle behind the head | over the old neck, z 88 - 150: top r 26.3 - 29.0 (was 21 - 22.6), width 53.5 - 54.3 mm (was 42); its front is the head's own slanted back face carried higher (corner at r 26.7); steep rounded drop to the grip at z 146 - 160 |
| Grip | low and nearly straight: top r 19.0 - 19.5, width 39.9 - 40.8 mm (was 37), waist at z 190 |
| Bell at the hose end | steps up at z 229 - 244 to r 24.6 (width 48.8 mm, was 42), rounded end |
| Finger waves | 3 ridges, 3.5 mm high, 14 mm long, at z 173 / 193 / 213, on both lower flanks down to the channel lips |
| Side pads | 2 oval rings + 2 rounded rectangles on each side, raised 0.5 mm |
| Suction regulation | **removed**: shutter track, rails, stop block and detent notches are buried in the knuckle; the 4 air slots and the stop-screw hole are filled from 0.1 mm off the bore wall outward (solid r 18.15 -> 26+) |

Left as they were: everything forward of z 86 (window pocket, nozzle), bore, hose socket (d36), d17 spray-tube hole and its lug, the open tube channel and its lips,
the neck below +-120 deg (spray-tube housing), the two WESTPAK screw holes.

`check3.py OLD_ONE-PART.3mf NEW.pkl` - results for v82:
- one body; removed from the old wand 0.0000 mm3; added 55.7 cm3 (solid: 225 -> 283 g ABS; less with infill); forward of z 85.95 added 0 / removed 0
- new material inside the bore (z 96 - 232): 0.00000 mm3; in the tube channel 0, straight below it 0; bore / socket / d17 hole area z 150.6 - 273 unchanged
- slots 1 - 4 and stop-screw hole: open before, solid now
- thinnest wall over the bore in the hand zone 1.70 -> 3.50 mm
- `../frame_support/overhang.py` on the grip-down print file, print layers 1.8 - 190 mm at 0.45 mm: 9 spots, all older features -
  the ceilings of the two WESTPAK screw holes (8 spots, 0.3 - 3.5 mm2) and the pit left inside where the stop-screw hole was (0.8 mm2).
  v79 has 23 in the same range (slot ceilings up to 30.8 mm2, rail ends, notches) - those are gone. Nothing of the new shape prints in the air.

Not checked: how it feels in a hand; print time. The knuckle and bell are thick; real weight depends on infill.
