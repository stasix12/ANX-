# Big marking for the test frames: k wide grooves across the border at the wide end + a snap-off tag with the number cut through.
import sys; sys.path.insert(0,'lib')
from rnd import *
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.textpath import TextPath
from matplotlib.font_manager import FontProperties
def tmesh(M): k=M.to_mesh(); t=trimesh.Trimesh(np.asarray(k.vert_properties)[:,:3].astype(float),np.asarray(k.tri_verts),process=False); assert t.is_watertight; return t
def digit(ch,size,cx,cy):
    tp=TextPath((0,0),ch,size=size,prop=FontProperties(family='DejaVu Sans',weight='bold')); polys=[np.asarray(p) for p in tp.to_polygons() if len(p)>3]
    ar=lambda q:0.5*np.sum(q[:,0]*np.roll(q[:,1],-1)-np.roll(q[:,0],-1)*q[:,1]); cs=mf.CrossSection([(q[:-1] if ar(q[:-1])>0 else q[:-1][::-1]) for q in polys]); b=np.array(cs.bounds()); return cs.translate([cx-(b[0]+b[2])/2,cy-(b[1]+b[3])/2])
out=[]
SETS={'v9':(1,(('bm/frame9a.stl','1_wide-end-room-0.30'),('bm/frame9b.stl','2_wide-end-room-0.45'),('bm/frame9c.stl','3_wide-end-free'))),'v10':(4,(('bm/frame10a.stl','4_hook-at-handle-end'),('bm/frame10b.stl','5_both-ends-free')))}
VER=sys.argv[1] if len(sys.argv)>1 else 'v9'; K0,LIST=SETS[VER]
for k,(src,nm) in enumerate(LIST,start=K0):
    F=LM(trimesh.load(src)); b=np.array(F.bounding_box()); Z0,Z1,yo=b[2],b[5],b[4]; yi=yo-2.5
    for j in range(k):                                  # grooves across the border, right of the pry notch
        F=F-mf.Manifold.cube([1.6,4.5,1.0+1.0]).translate([6.0+3.2*j,yo-3.5,Z1-1.0])
    tw,tl=16.0,20.0; ty1=yi-1.6; ty0=ty1-tl
    tag=mf.CrossSection.square([tw-4,tl-4]).translate([-(tw-4)/2,ty0+2]).offset(2.0,mf.JoinType.Round)
    tag=(tag-digit(str(k),15.0,0.0,(ty0+ty1)/2)).extrude(1.0).translate([0,0,Z0])
    neck=mf.Manifold.cube([3.0,2.2,0.6]).translate([-1.5,ty1-0.2,Z0])
    M=F+tag+neck; M=max(M.decompose(),key=lambda q:q.volume()); out.append((M,'ANX3D_BigMamba_window_FRAME_click-%s_No-'%VER+nm))
bb=[np.array(m.bounding_box()) for m,_ in out]; w=max(q[3]-q[0] for q in bb); h=max(q[4]-q[1] for q in bb); sc=trimesh.Scene()
fig,ax=plt.subplots(1,len(out),figsize=(10*len(out),12),facecolor='white')
for i,((M,n),q) in enumerate(zip(out,bb)):
    r,c=divmod(i,2); x=175.0+(c-0.5)*(w+8) if r==0 else 175.0; y=160.0+(0.5-r)*(h+10)
    t=tmesh(M.translate([x-(q[0]+q[3])/2,y-(q[1]+q[4])/2,-q[2]])); sc.add_geometry(t,node_name=n,geom_name=n); print(n,t.bounds.round(1).tolist(),'vol %.0f'%t.volume)
    ax[i].imshow(render(tmesh(M),rot(0,0),W=900,fc=np.tile([0.25,0.25,0.28],(len(tmesh(M).faces),1)))); ax[i].axis('off'); ax[i].set_title('frame %d'%(i+K0),fontsize=30)
sc.export('bm/out/ANX3D_BigMamba_window_FRAME_click-%s_%d-fits.3mf'%(VER,len(out))); plt.tight_layout(); plt.savefig('bm/out/frames_%s_marked.png'%VER,dpi=40,facecolor='white'); print('ok')
