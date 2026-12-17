# Snake relief from the Anaconda on the Big Mamba floor (v73)

Source: the user's Anaconda v62 file. Under its window the pocket floor (a plane 8.6 mm under the seat, tilted 3.6 deg) carries
- a raised snake head, 29 x 60 mm, up to 2.24 mm high (`R_ana.stl`, 1153 mm3), and
- a sunken outline around it plus the forked tongue, up to 2.1 mm deep (`S_ana.stl`, 542 mm3),
both saved here in the Anaconda's seat frame (`design.py` cuts them out; floor h = 0.06252*y - 8.6196).

`transplant.py` puts them on the Big Mamba floor 1:1, heights kept relative to the floor (which has a crease 68 mm from the
narrow end of the window), starting at the narrow (handle) end of the window like on the Anaconda. Sunken parts are held back
where needed so at least 1.6 mm of wall stays over the spray-tube track and the thin floor near the mouth (floor wall there was 2.99 mm).
Checked: one shell, nothing changed outside the 40 x 90 mm design zone, bounds unchanged.
