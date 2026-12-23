import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch; from matplotlib.path import Path
N=LM(trimesh.load('sup/head_seat_op.stl')); Wl=LM(trimesh.load('sup/wall_op.stl')); Bd=LM(trimesh.load('sup/bead_op.stl')); S=pickle.load(open('sup/sup_op.pkl','rb')); H=N-Wl
def patch(a,cs,c,lw=0.7):
    verts=[];codes=[]
    for q in [np.asarray(q) for q in cs.to_polygons()]:
        if len(q)<3: continue
        verts+=list(q)+[q[0]]; codes+=[Path.MOVETO]+[Path.LINETO]*(len(q)-1)+[Path.CLOSEPOLY]
    if verts: a.add_patch(PathPatch(Path(np.array(verts),codes),facecolor=c,edgecolor='k',lw=lw))
C=S['C']; d=S['d']; AR=dict(arrowstyle='->',lw=2.5)
fig=plt.figure(figsize=(46,17),facecolor='white'); gs=fig.add_gridspec(1,4,width_ratios=[1,1,1,1.5])
x0=0.0; Ax=np.array([[0,1,0,0],[0,0,1,0],[1,0,0,-x0]],float)
for j,(xl,yl,ttl) in enumerate((((29,51),(-14.5,7),'Big Mamba v77: cut through the wide end'),((C[1]-2.2,C[1]+2.2),(C[2]-2.6,C[2]+1.8),'Big Mamba v77, zoom: where the wall meets the frame'))):
    a=fig.add_subplot(gs[j]); patch(a,H.transform(Ax).slice(0.0),'#e9a3c9'); patch(a,Bd.transform(Ax).slice(0.0),'#e0503a'); patch(a,Wl.transform(Ax).slice(0.0),'#f2a11a')
    a.set_xlim(*xl); a.set_ylim(*yl); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title(ttl,fontsize=26)
    if j==0:
        a.annotate('',(31+0.656*5,-13+0.755*5),(31,-13),arrowprops=dict(arrowstyle='->',lw=4,color='b')); a.text(31.3,-13.9,'up when printing',color='b',fontsize=22)
        a.annotate('upper wall of the\nwindow frame',(43.5,2.5),(44.5,-5.5),fontsize=22,arrowprops=AR); a.annotate('support wall\n(orange)',(37.6,-3.8),(30,1.5),fontsize=22,arrowprops=AR)
    else:
        a.annotate('bead on the frame edge (red),\npart of the frame',(C[1]+0.25,C[2]+0.2),(C[1]-2.1,C[2]+1.2),fontsize=22,arrowprops=AR)
        a.annotate('wall top 0.84 mm wide',(C[1]-0.35,C[2]-0.45),(C[1]+0.1,C[2]-2.2),fontsize=22,arrowprops=AR)
        a.annotate('0.20 mm gap\n(one layer)',(C[1]-0.12,C[2]-0.17),(C[1]+0.8,C[2]-1.1),fontsize=22,arrowprops=AR)
# Anaconda zoom at the same scale
M=LM(trimesh.load('up2/anaconda2.stl')); TT=np.load('up/T_aseat.npy')@np.load('up/T_face.npy'); parts=sorted(M.decompose(),key=lambda p:-p.volume())
body=parts[0].transform(TT[:3,:])+parts[4].transform(TT[:3,:]); sa=parts[8].transform(TT[:3,:]); wa=parts[7].transform(TT[:3,:])
a=fig.add_subplot(gs[2]); Aa=np.array([[0,1,0,0],[0,0,1,0],[1,0,0,-1.7]],float); patch(a,body.transform(Aa).slice(0.0),'#bbbbbb'); patch(a,sa.transform(Aa).slice(0.0),'#e0503a'); patch(a,wa.transform(Aa).slice(0.0),'#f2a11a')
a.set_xlim(37.3-2.2,37.3+2.2); a.set_ylim(-1.9-2.6,-1.9+1.8); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title('your Anaconda, same zoom:\nbead on the frame (red), wall top, gap 0.20',fontsize=26)
a=fig.add_subplot(gs[3]); e1=np.array([1.0,0,0]); w=S['w']; Mm=np.c_[np.vstack([e1,d,w]),-np.vstack([e1,d,w])@C]
patch(a,H.transform(Mm).slice(0.0),'#e9a3c9'); patch(a,Wl.transform(Mm).slice(0.0),'#f2a11a')
a.set_xlim(-48,48); a.set_ylim(-9,3.5); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title('the support wall face-on: 82 mm wide, 27 pegs of 0.8 x 0.6 mm',fontsize=26)
plt.tight_layout(); plt.savefig('sup/BigMamba_v77_frame-support.png',dpi=34,facecolor='white'); print('ok')
