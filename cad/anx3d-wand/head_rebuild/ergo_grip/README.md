# Ergonomic grip (Big Mamba v80)

The user sent two frames of another printed wand with a sculpted grip and asked for the Big Mamba grip to be shaped like it
(comfortable in the palm, same curves). Built in that style from the two frames - not a 1:1 copy of that part.

`ergo.py IN_2-colours.3mf OUT.stl` adds a skin over the old grip (colour-2 part, z 149.31 - 273.31 in the one-piece file). It only adds material.
Angles are about the bore axis (175, 190): 0 = palm side (+y), +-90 = sides, 180 = the open spray-tube channel.

| Feature | Numbers |
|---|---|
| Front flare (sides) | r 18.5 -> 20.9 just behind the head collar (neck is r 21) |
| Waist | r 19.6 (width 39 - 40 mm; was 37) |
| Top | r 19.5 lane for 35 mm behind the shutter track, then rising to 22.3 at the pinky and 24.5 at the hose end |
| Rear flare | r 21 -> 24.5 over the hose socket (width 49 mm at the end; was 42) |
| Finger ridges | 3 ridges between the four fingers, 3.0 mm high, 14 mm long, 21 / 42 / 62.5 mm behind the collar, on both lower flanks down to the channel lips |
| Side pads | 2 oval rings 21 x 14 mm + 2 rounded rectangles 13 x 9 mm on each side, raised 0.5 mm |
| Old engraved pattern | covered (it was cut 1.3 mm into the 3 mm wall) |

Left as they were: bore (d31), hose socket (d36), d17 spray-tube hole and its lug, the open tube channel and its lips, the head, the shutter track.
The shutter rides at r 20.3 and is put on from behind the track, so the top stays at r 19.5 for 35 mm there (`RUN`).

`check.py OLD_2-colours.3mf NEW.stl` (reads `NEW.pkl`) - results for v80:
- removed from the old grip 0.0000 mm3; added 32.4 cm3 (34 g ABS); one body; grip / head overlap 0
- 247 cuts along the grip: bore / socket / d17 hole area change <= 0.0001 mm2
- new material inside the tube channel 0.0000 mm2, straight below it between the lip tips 0.0000 mm2
- top lane: highest point r 19.50 up to z 180 (0.80 mm under the shutter)
- thinnest wall over the bore in the hand zone 1.70 -> 3.80 mm
- `../frame_support/overhang.py` on the grip-down print file, layers 1.8 - 126 mm: 0 spots at 0.45 mm (v79: 0); at 0.30 mm the one 0.3 mm2 spot v79 already has

Not checked: how it feels in a hand. Sizes follow general finger spacing (about 21 mm per finger), not the user's hand.
