import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
R='/home/user/ANX-/cad/anx3d-wand/'; OUTD='bm/out/'
def tmesh(M): k=M.to_mesh(); t=trimesh.Trimesh(np.asarray(k.vert_properties)[:,:3].astype(float),np.asarray(k.tri_verts),process=False); assert t.is_watertight; return t
# heads
o=trimesh.load(R+'ANX3D_BigMamba_v69_one-piece_2-colours.3mf',process=False)
grip=[v for k,v in o.geometry.items() if 'GRIP' in k][0]; h69=[v for k,v in o.geometry.items() if 'HEAD' in k][0]
H=LM(trimesh.load('bm/HEAD70_op.stl')); th=tmesh(H)
print('one-piece head v69 bounds',h69.bounds.round(3).tolist(),'\n            v70 bounds',th.bounds.round(3).tolist(),'vol +%.1f'%(th.volume-h69.volume))
G=LM(grip); print('head/grip overlap %.3f mm3'%(H^G).volume())
sc=trimesh.Scene(); sc.add_geometry(th,node_name='BigMamba_v70_HEAD_colour-1',geom_name='BigMamba_v70_HEAD_colour-1')
sc.add_geometry(grip,node_name='BigMamba_v70_GRIP_colour-2',geom_name='BigMamba_v70_GRIP_colour-2'); sc.export(OUTD+'ANX3D_BigMamba_v70_one-piece_2-colours.3mf')
s69=trimesh.load(R+'ANX3D_BigMamba_v69_HEAD_screw-on.3mf',process=False); g69=list(s69.geometry.values())[0]
t2=tmesh(LM(trimesh.load('bm/HEAD70_sc.stl'))); print('screw-on head v69',g69.bounds.round(3).tolist(),'\n          v70',t2.bounds.round(3).tolist(),'vol +%.1f'%(t2.volume-g69.volume))
sc=trimesh.Scene(); sc.add_geometry(t2,node_name='BigMamba_v70_HEAD_screw-on',geom_name='BigMamba_v70_HEAD_screw-on'); sc.export(OUTD+'ANX3D_BigMamba_v70_HEAD_screw-on.3mf')
# frames + printable window plate
ACR=pickle.load(open('bm/acr70.pkl','rb')); win=mf.CrossSection([ACR]).extrude(2.0)
items=[(LM(trimesh.load('bm/frame7_%d.stl'%k)),'ANX3D_BigMamba_v70_window_FRAME_click-v7-%d_%s'%(k,n)) for k,n in ((1,'1dot_P0.0'),(2,'2dots_P0.1'),(3,'3dots_P0.2'))]
items.append((win,'ANX3D_BigMamba_v70_WINDOW_2mm_clear'))
bb=[np.array(m.bounding_box()) for m,_ in items]; w=max(b[3]-b[0] for b in bb); h=max(b[4]-b[1] for b in bb)
sc=trimesh.Scene(); CX,CY=175.0,160.0
for i,((M,n),b) in enumerate(zip(items,bb)):
    r,c=divmod(i,2); x=CX+(c-0.5)*(w+8); y=CY+(0.5-r)*(h+10)
    t=tmesh(M.translate([x-(b[0]+b[3])/2,y-(b[1]+b[4])/2,-b[2]])); sc.add_geometry(t,node_name=n,geom_name=n); print(n,t.bounds.round(1).tolist())
sc.export(OUTD+'ANX3D_BigMamba_v70_window_PRINT_3-frames+window.3mf')
