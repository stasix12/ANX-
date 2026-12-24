# Frame v12 = test frame No. 4 (v10: wide end free, no catch at the two slanted-side bumps next to the narrow end) with a wider border.
# Outer shape, height and catch edges are those of No. 4; only the inner edge moves in. Three widths on one plate, each with a snap-off number tag.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.textpath import TextPath
from matplotlib.font_manager import FontProperties
from shapely.geometry import Polygon
def tmesh(M): k=M.to_mesh(); t=trimesh.Trimesh(np.asarray(k.vert_properties)[:,:3].astype(float),np.asarray(k.tri_verts),process=False); assert t.is_watertight; return t
def digit(ch,size,cx,cy):
    tp=TextPath((0,0),ch,size=size,prop=FontProperties(family='DejaVu Sans',weight='bold')); polys=[np.asarray(p) for p in tp.to_polygons() if len(p)>3]
    ar=lambda q:0.5*np.sum(q[:,0]*np.roll(q[:,1],-1)-np.roll(q[:,0],-1)*q[:,1]); cs=mf.CrossSection([(q[:-1] if ar(q[:-1])>0 else q[:-1][::-1]) for q in polys]); b=np.array(cs.bounds()); return cs.translate([cx-(b[0]+b[2])/2,cy-(b[1]+b[3])/2])
D=pickle.load(open('bm/pocket_op.pkl','rb')); ACR=pickle.load(open('bm/acr70.pkl','rb')); A=mf.CrossSection([ACR]).extrude(2.0).translate([0,0,D['RAISE']])
F4=LM(trimesh.load('bm/frame10a.stl')); H=LM(trimesh.load('nb/head_seat_op.stl')); H70=LM(trimesh.load('bm/head70_seat_op.stl'))
R0=LM(trimesh.load('bm/frame12_2.55.stl')); print('rebuild of No. 4 with the 2.5 border vs the delivered No. 4: +%.3f / -%.3f mm3'%((R0-F4).volume(),(F4-R0).volume()))
LIST=((6,'3.05',3.0),(7,'3.55',3.5),(8,'4.05',4.0)); out=[]
for k,tagw,bw in LIST:
    F=LM(trimesh.load('bm/frame12_%s.stl'%tagw)); b=np.array(F.bounding_box()); Z0,Z1,yo=b[2],b[5],b[4]
    polys=sorted([np.asarray(q) for q in F.slice(4.0).to_polygons()],key=lambda q:-abs(Polygon(q).area)); ob=np.array(Polygon(polys[0]).bounds); ib=np.array(Polygon(polys[1]).bounds)
    # the border must be the same everywhere outside its inner edge: nothing of No. 4 lost, added only inside
    print('No. %d: border %.2f mm (sides %.2f, wide end %.2f, narrow end %.2f) | opening %.2f x %.2f | vs No. 4: added %.0f mm3, removed %.3f mm3 | outer size %.2f x %.2f (No. 4: %.2f x %.2f)'%(k,bw,(ob[2]-ob[0]-ib[2]+ib[0])/2,ob[3]-ib[3],ib[1]-ob[1],ib[2]-ib[0],ib[3]-ib[1],(F-F4).volume(),(F4-F).volume(),b[3]-b[0],b[4]-b[1],*(np.array(F4.bounding_box())[3:5]-np.array(F4.bounding_box())[:2])))
    print('      seated on v79: overlap with the head %.2f mm3 (No. 4: %.2f) | on v70-v78: %.2f (No. 4: %.2f) | with the window %.3f mm3 | lies on the window over %.0f mm2'%((F^H).volume(),(F4^H).volume(),(F^H70).volume(),(F4^H70).volume(),(F^A).volume(),(mf.CrossSection([np.asarray(q) for q in F.slice(Z0+0.02).to_polygons()])^mf.CrossSection([ACR])).area()))
    yi=yo-bw; tw,tl=16.0,20.0; ty1=yi-1.6; ty0=ty1-tl
    tag=mf.CrossSection.square([tw-4,tl-4]).translate([-(tw-4)/2,ty0+2]).offset(2.0,mf.JoinType.Round)
    tag=(tag-digit(str(k),15.0,0.0,(ty0+ty1)/2)).extrude(1.0).translate([0,0,Z0]); neck=mf.Manifold.cube([3.0,2.2,0.6]).translate([-1.5,ty1-0.2,Z0])
    M=F+tag+neck; assert len(M.decompose())==1; out.append((M,'ANX3D_BigMamba_window_FRAME_v12_No-%d_border-%.1fmm'%(k,bw),k,bw)); TM(F).export('bm/frame12_No%d.stl'%k)
bb=[np.array(m.bounding_box()) for m,_,_,_ in out]; w=max(q[3]-q[0] for q in bb); h=max(q[4]-q[1] for q in bb); sc=trimesh.Scene()
fig,ax=plt.subplots(1,4,figsize=(40,12),facecolor='white')
t4=tmesh(F4); ax[0].imshow(render(t4,rot(0,0),W=900,fc=np.tile([0.55,0.55,0.58],(len(t4.faces),1)))); ax[0].axis('off'); ax[0].set_title('frame 4 as it is\nborder 2.5 mm',fontsize=30)
for i,((M,n,k,bw),q) in enumerate(zip(out,bb)):
    r,c=divmod(i,2); x=175.0+(c-0.5)*(w+8) if r==0 else 175.0; y=160.0+(0.5-r)*(h+10)
    t=tmesh(M.translate([x-(q[0]+q[3])/2,y-(q[1]+q[4])/2,-q[2]])); sc.add_geometry(t,node_name=n,geom_name=n); print(n,t.bounds.round(1).tolist(),'vol %.0f'%t.volume)
    tm=tmesh(M); ax[i+1].imshow(render(tm,rot(0,0),W=900,fc=np.tile([0.25,0.25,0.28],(len(tm.faces),1)))); ax[i+1].axis('off'); ax[i+1].set_title('frame %d\nborder %.1f mm'%(k,bw),fontsize=30)
sc.export('bm/out/ANX3D_BigMamba_window_FRAME_v12_No4-wider_3-widths.3mf'); plt.tight_layout(); plt.savefig('bm/out/window_frame_v12_wider.png',dpi=40,facecolor='white'); print('ok')
