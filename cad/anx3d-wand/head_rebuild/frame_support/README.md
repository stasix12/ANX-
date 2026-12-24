# Break-away print support under the upper wall of the window frame (v77)

Printed head-up (grip end or thread end on the bed), the wide-end ledge of the window frame starts as an 84 mm bridge in mid-air
and prints with strings. The user's second Anaconda file solves this with a thin wall under that ledge, standing on small pegs.

`support.py` adds the same to Big Mamba: a 0.6 mm wall, 81 mm wide, exactly vertical in the print orientation, from the tip of the
nozzle floor up to 0.2 mm under the lowest edge of the ledge (5.9 mm tall); 26 pegs 0.8 x 0.6 mm every 3.1 mm with a 0.6 mm straight neck and saw-tooth
cut-outs above it. Only the pegs touch the head (4.4 mm3). The wall closes the air slot between the nozzle floor and the frame:
it must be broken out (through the window opening) before the window goes in.

## Checked against the Anaconda's support (`compare.py`)

| | Anaconda | Big Mamba v77 |
|---|---|---|
| wall thickness | 0.6 mm | 0.60 mm |
| pegs | 24 x (0.80 x 0.62 mm) | 26 x (0.80 x 0.60 mm) |
| section holding the wall at the floor | 11.6 mm2 (0.155 mm2 per mm of width) | 12.5 mm2 (0.154) |
| ... 1.0 / 1.6 mm higher | 25.1 / 37.3 mm2 | 22.8 / 38.3 mm2 |
| bead on the frame edge: width / face below the edge / fused into the ledge | 0.84 / 0.09 mm / yes (35 mm3) | 0.84 / 0.09 mm / yes (45 mm3) |
| bead sticks into the window opening / below the ledge | 0.35 / 0.37 mm | 0.38 / 0.34 mm |
| wall top (flat, facing up) | 0.84 mm wide | 0.84 mm wide |
| gap between the two | 0.20 mm | 0.20 mm |
| lean of the wall when printed | about 45 deg | 0 (vertical) |

v74 (first version, removed) had teeth that widened right from the floor: 20.7 mm2 at the base, 1.8x the Anaconda's.
Layer check: the wall ends 0.2 mm under the ledge edge; the first ledge layers are 0.26 mm wide and lie inside the wall's 0.6 mm; the ledge edge is 84 mm long, the wall 81 mm.

v75 (removed) ended 0.2 mm under the sharp lower edge of the ledge: nothing flat for the first frame layers to sit on - the user spotted it in the slicer. v76 cuts the lowest 0.5 mm of that edge square to print-up (22 mm3) to make the landing, widens the wall top to 0.8 mm, and puts both on 0.2 mm layer boundaries (`support.py TAG in out [ZTOP]`; ZTOP = 273.308 for the one-piece printed grip-down).

v76 (removed) made the landing by cutting 0.5 mm into the ledge edge; the user still saw the wall not reaching the frame. Looking at the Anaconda file again (`touch.py`): its landing is a bead ADDED on the frame edge (body overlapping the ledge ring by 35 mm3), sticking 0.09 mm below it. v77 does the same; the ledge itself is no longer cut.

## v79: touching, and nothing in the air

With the 0.2 mm gap (v75-v78, as on the Anaconda) the first frame layer over the wall still prints one layer up in the air, and the user still got strings.
`overhang.py FILE Z0 Z1 [GROW]` slices the print file every 0.2 mm and lists everything lying more than GROW (0.45) mm outside the layer below.
v78: 3 spots (bead over the gap 70 mm2; two bump undersides 10 mm2 each). v79: 0 spots.

- `support.py`: the 0.6 mm wall ends 0.4 mm under the bead; a 0.45 mm ridge continues up and is fused to the bead face over the whole length (83.2 mm). Remove the wall by snapping the pegs, then tearing along the ridge.
- `remove_bumps.py`: removes the two click bumps on the wide-end wall (their catch faces are flat ceilings when printed head-up; frame v11 has full clearance there) and blends the 0.14 mm step between the leaning wall and the straight band above h=3.45 into one plane (+14 mm3).
- Order: `remove_bumps.py` -> `support.py` -> `../smooth_pad/fill.py`.
