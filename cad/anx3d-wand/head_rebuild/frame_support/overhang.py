# Layer-by-layer check of the print file: which parts of a layer have nothing under them (printed in the air).
# A spot counts as "in the air" if it lies more than GROW mm outside everything printed in the layer below.
import sys; sys.path.insert(0,'lib')
from rnd import *
F=sys.argv[1]; Z0,Z1=float(sys.argv[2]),float(sys.argv[3]); LH=0.2; GROW=float(sys.argv[4]) if len(sys.argv)>4 else 0.45
M=LM(list(trimesh.load(F,process=False).geometry.values())[0])
CS=lambda z: mf.CrossSection([np.asarray(p) for p in M.slice(float(z)).to_polygons()])
prev=CS(Z0-LH/2); rows=[]
for k in range(int(round((Z1-Z0)/LH))):
    z=Z0+k*LH+LH/2; cur=CS(z)
    air=cur-prev.offset(GROW,mf.JoinType.Round)
    for q in air.decompose():
        if q.area()>0.15:
            b=np.array(q.bounds()); rows.append((z-LH/2,q.area(),b))
    prev=cur
print('%s: layers %.1f..%.1f mm, spots printed with nothing under them (more than %.2f mm past the layer below):'%(F.split('/')[-1],Z0,Z1,GROW),len(rows))
for z,a,b in rows: print('  layer z=%.1f: %.1f mm2, x %.1f..%.1f (%.1f long), y %.1f..%.1f'%(z,a,b[0],b[2],b[2]-b[0],b[1],b[3]))
