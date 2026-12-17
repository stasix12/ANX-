import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch; from matplotlib.path import Path
def tmesh(M): k=M.to_mesh(); t=trimesh.Trimesh(np.asarray(k.vert_properties)[:,:3].astype(float),np.asarray(k.tri_verts),process=False); assert t.is_watertight; return t
D=pickle.load(open('bm/pocket_op.pkl','rb')); RA=D['RAISE']
ACR=pickle.load(open('bm/acr70.pkl','rb')); win=mf.CrossSection([ACR]).extrude(2.0); F=LM(trimesh.load('bm/frame7_clean.stl'))
items=[(win,'ANX3D_BigMamba_WINDOW_2mm_clear'),(F,'ANX3D_BigMamba_window_FRAME_click-v7')]
bb=[np.array(m.bounding_box()) for m,_ in items]; w=max(b[3]-b[0] for b in bb)
sc=trimesh.Scene()
for i,((M,n),b) in enumerate(zip(items,bb)):
    x=175.0+(i-0.5)*(w+10); t=tmesh(M.translate([x-(b[0]+b[3])/2,160.0-(b[1]+b[4])/2,-b[2]])); sc.add_geometry(t,node_name=n,geom_name=n); print(n,t.bounds.round(1).tolist(),'vol %.0f'%t.volume)
sc.export('bm/out/ANX3D_BigMamba_window+click-frame_PRINT.3mf')
# picture: exploded / assembled / cut
H=LM(trimesh.load('bm/head70_seat_op.stl')); A=win.translate([0,0,RA])
crop=mf.Manifold.cube([110,125,30]).translate([-55,-66,-8]); Ht=TM((H^crop).simplify(0.01))
PINK=[1.0,0.62,0.8]; RED=[0.85,0.15,0.1]; BLUE=[0.62,0.85,0.95]; DARK=[0.22,0.22,0.25]
c=Ht.triangles_center; fh=np.tile(PINK,(len(Ht.faces),1)); pth=Path(max(D['WL'],key=len)); hb=np.array(D['prof_h'])+RA
fh[pth.contains_points(c[:,:2])&(c[:,2]>hb[0]-0.02)&(c[:,2]<hb[-1]+0.02)]=RED
fig=plt.figure(figsize=(42,15),facecolor='white'); gs=fig.add_gridspec(1,3,width_ratios=[1,1,1.15]); Rv=rot(0,-48)
for j,(da,df,ttl) in enumerate(((14,30,'1. window drops in between the click bumps (red)\n2. frame goes on top'),(0,0,'pressed in: frame clicks under the bumps,\ntop flush with the handle'))):
    At=TM(A.translate([0,0,da])); Ft=TM(F.translate([0,0,df])); m=trimesh.util.concatenate([Ht,At,Ft])
    fc=np.vstack([fh,np.tile(BLUE,(len(At.faces),1)),np.tile(DARK,(len(Ft.faces),1))])
    a=fig.add_subplot(gs[j]); a.imshow(render(m,Rv,W=1100,fc=fc)); a.axis('off'); a.set_title(ttl,fontsize=28)
a=fig.add_subplot(gs[2]); bxy=np.array(D['bump_xy']); p=bxy[np.argmax(bxy[:,0])]
def patch(M,col):
    Aff=np.array([[1,0,0,-p[0]],[0,0,1,-RA],[0,1,0,-p[1]]],float); verts=[];codes=[]
    for q in [np.asarray(q) for q in M.transform(Aff).slice(0.0).to_polygons()]:
        verts+=list(q)+[q[0]]; codes+=[Path.MOVETO]+[Path.LINETO]*(len(q)-1)+[Path.CLOSEPOLY]
    a.add_patch(PathPatch(Path(np.array(verts),codes),facecolor=col,edgecolor='k',lw=0.8))
patch(H,'#e9a3c9'); patch(A,'#9fd8f0'); patch(F,'#333333')
a.set_xlim(-5,3); a.set_ylim(-2.5,6.3); a.set_aspect('equal'); a.grid(alpha=.3); a.set_xticks([]); a.set_yticks([])
AR=dict(arrowstyle='->',lw=2.5)
a.annotate('window 2 mm',(-3.5,1.0),(-4.8,-1.6),fontsize=24,arrowprops=AR)
a.annotate('click frame',(-1.9,4.2),(-4.8,5.6),fontsize=24,arrowprops=AR)
a.annotate('bump in the handle\nholds the frame down',(-0.45,3.4),(0.35,5.35),fontsize=24,arrowprops=AR)
a.annotate('seat ledge',(-1.5,-0.4),(0.4,-1.9),fontsize=24,arrowprops=AR)
a.set_title('cut through one click bump',fontsize=28)
plt.tight_layout(); plt.savefig('bm/out/BigMamba_window+click-frame.png',dpi=36,facecolor='white'); print('ok')
