# Smooth pad around the shutter track (v78)

The pad on the neck (a cylinder patch, R 22.6 about the bore axis) carried engraving added in v43 / v44: "ANX SoftTouch" on both
strips (0.40 deep), frame lines along the track and a bottom bar (0.45 deep) and five arrows per side (0.45 deep).
The user asked to delete all of it.

`fill.py` works on the pad unrolled flat (z, s = R*angle, r):
- recess floors = flat faces parallel to the pad, 0.38-0.47 mm under its surface (152 mm2); the pad's own rounded shoulder
  passes the same depth but its faces are tilted, so it is left alone;
- pad surface + floors are closed by 0.6 mm to take in the slanted recess walls, cut to where there is solid underneath,
  extruded up to exactly R and rolled back onto the cylinder.

Result on both heads: 63 mm3 filled, recess floors 145 -> 0 mm2, pad surface 505 -> 654 mm2, nothing above the pad surface,
shoulder untouched, nothing removed, nothing added outside the pad. Twelve to sixteen hairline pockets (1.9 mm3 in all) that the
fill sealed in are made solid. The stop-screw hole at the end of the track and the track itself are unchanged. `check.py` re-measures.
