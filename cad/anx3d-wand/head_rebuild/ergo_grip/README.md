# Ergonomic grip, one part (Big Mamba v81)

The user sent video frames of another printed wand with a sculpted grip and asked for the Big Mamba grip to be shaped like it.
v80 (first attempt, removed) kept the step where the head meets the grip and was shown in two colours; the user answered:
one part only, stop making two parts, and it needs curves like the picture. v81 is built in that style from the frames - not a 1:1 copy.

`ergo2.py IN_ONE-PART.3mf OUT.pkl` works on the whole one-part wand and adds a skin from z 146 (on the head collar) to the hose end (z 273.31).
It only adds material. Angles are about the bore axis (175, 190): 0 = palm side (+y), +-90 = sides, 180 = the open spray-tube channel.

| Feature | Numbers |
|---|---|
| Collar | the 2.5 mm step / chamfer between neck (r 21) and grip (r 18.5) is filled: the neck runs into the grip |
| Front knuckle (sides) | r 22.2 at z 155.5 (width 44.4 mm) |
| Waist | r 19.5 at z 176 - 196 (width 39.4 mm; was 37) |
| Top | lane r 19.2 from the track end to z 178, then rising: 21.7 at z 205, 24.2 at z 232 |
| Rear bulb | r 26.0 at z 246 (width 52 mm; was 42), back to r 23.2 at the hose end |
| Finger ridges | 3 ridges, 3.2 mm high, 14 mm long, at z 172 / 192.5 / 212.5, on both lower flanks down to the channel lips |
| Side pads | 2 oval rings 21 x 14 mm + 2 rounded rectangles 13 x 9 mm on each side, raised 0.5 mm |
| Old engraved pattern | covered (it was cut 1.3 mm into the 3 mm wall) |

Left as they were: the head below z 146, bore, hose socket (d36), d17 spray-tube hole and its lug, the open tube channel and its lips,
the shutter track with its stop-screw hole (nothing is added on top before z 148.65).
The shutter rides at r 20.3 and is put on from behind the track, so the top stays at r 19.2 for 33.5 mm there (`RUN`, `RUN_END`).

`check2.py OLD_ONE-PART.3mf NEW.pkl` - results for v81:
- one body; removed from the old wand 0.0000 mm3; added 40.2 cm3 (225 -> 267 g ABS); below z 145.95 added 0 / removed 0
- 255 cuts z 146 - 273: bore / socket / d17 hole area change 0.0000 mm2
- new material inside the tube channel 0.0000 mm2, straight below it between the lip tips 0.0000 mm2; at the track end / stop-screw hole 0.0000 mm3
- top lane: highest point r 19.20 up to z 178 (1.10 mm under the shutter)
- thinnest wall over the bore in the hand zone 1.70 -> 3.70 mm
- `../frame_support/overhang.py` on the grip-down print file, print layers 1.8 - 127.2 mm (the whole new skin): 0 spots at 0.45 mm; at 0.30 mm only the 0.3 mm2 spot v79 already has.
  Print layers 128.0 - 128.2 mm (ends of the shutter rails and the stop-screw hole, in the head): 5 small spots, 0.2 - 1.5 mm2, identical in v79 - not from this change.

The base disc is made by `../base_disc/base_disc.py`; it wants two pieces only to place the disc, so the body is cut at z 149.31 for that step and joined again
(the shipped files hold one object, one shell).

Not checked: how it feels in a hand. Finger spacing is a general 20 - 21 mm per finger, not measured on the user's hand.
