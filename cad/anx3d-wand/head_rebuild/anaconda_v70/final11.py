# Final frame v11 = test frame No. 3 used upside down (the way it sat well for the user), cleaned up:
# no tag / grooves / dots, and a small chamfer on the inner edge of the visible (bed-side) face. Functional outer profile unchanged.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
def tmesh(M): k=M.to_mesh(); t=trimesh.Trimesh(np.asarray(k.vert_properties)[:,:3].astype(float),np.asarray(k.tri_verts),process=False); assert t.is_watertight; return t
D=pickle.load(open('bm/pocket_op.pkl','rb')); CSl=lambda ps: mf.CrossSection([np.asarray(p) for p in ps])
W_fr=CSl(D['WL'])^CSl(D['WU']); INNER=W_fr.offset(-2.55,mf.JoinType.Round)
F=LM(trimesh.load('bm/frame11_raw.stl')); T3=LM(trimesh.load('bm/frame9c.stl')); b=np.array(F.bounding_box()); Z0,Z1=b[2],b[5]
for i in range(4):
    F=F-INNER.offset(0.1*(4-i),mf.JoinType.Round).extrude(0.101).translate([0,0,Z0-0.001+0.1*i])
F=max(F.decompose(),key=lambda q:q.volume())
flip=lambda M: M.transform(np.array([[-1,0,0,0],[0,1,0,0],[0,0,-1,Z0+Z1]],float))     # turned over, as installed
Ff,T3f=flip(F),flip(T3)
H=LM(trimesh.load('bm/head70_seat_op.stl')); Hs=LM(trimesh.load('bm/head70_seat_sc.stl')); ACR=pickle.load(open('bm/acr70.pkl','rb')); A=mf.CrossSection([ACR]).extrude(2.0).translate([0,0,D['RAISE']])
print('final v11 vol %.0f mm3 | difference to test frame 3 outside its marks: %.2f mm3 added, %.2f removed (inner-edge chamfer)'%(F.volume(),(F-T3).volume(),(T3-F).volume()))
for nm,M in (('test frame 3 turned over',T3f),('final v11 turned over',Ff)):
    print('  %s: overlap with the head when fully down %.2f mm3, when 0.1 / 0.2 / 0.3 mm higher: %.2f / %.2f / %.2f | with the window %.3f'%(nm,(M^H).volume(),(M.translate([0,0,0.1])^H).volume(),(M.translate([0,0,0.2])^H).volume(),(M.translate([0,0,0.3])^H).volume(),(M^A).volume()))
bxy=np.array(D['bump_xy']); names=['wide end L','wide end R','straight R (near wide)','straight R','slanted R','slanted R (near narrow)','narrow end','slanted L (near narrow)','slanted L','straight L','straight L (near wide)']
print('  per bump (final, turned over, fully down): '+', '.join('%s %.2f'%(n.split(' (')[0] if '(' not in n else n,((Ff^mf.Manifold.cube([18,18,8]).translate([p[0]-9,p[1]-9,0]))^H).volume()) for p,n in zip(bxy,names)))
bb=np.array(F.bounding_box()); t=tmesh(F.translate([175-(bb[0]+bb[3])/2,160-(bb[1]+bb[4])/2,-bb[2]]))
sc=trimesh.Scene(); n='ANX3D_BigMamba_window_FRAME_v11_final_smooth-side-UP'; sc.add_geometry(t,node_name=n,geom_name=n); sc.export('bm/out/ANX3D_BigMamba_window_FRAME_v11_final.3mf'); print('  plate bounds',t.bounds.round(1).tolist())
TM(F).export('bm/frame11.stl')
