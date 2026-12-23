# Break-away print support under the upper wall of the window frame (v74)

Printed head-up (grip end or thread end on the bed), the wide-end ledge of the window frame starts as an 84 mm bridge in mid-air
and prints with strings. The user's second Anaconda file solves this with a thin wall under that ledge, standing on small pegs.

`support.py` adds the same to Big Mamba: a 0.6 mm wall, 81 mm wide, exactly vertical in the print orientation, from the tip of the
nozzle floor up to 0.2 mm under the lowest edge of the ledge (5.9 mm tall); 26 pegs 0.8 mm wide every 3.1 mm with saw-tooth cut-outs
between them. Only the pegs touch the head (5.9 mm3). The wall closes the air slot between the nozzle floor and the frame:
it must be broken out (through the window opening) before the window goes in.
