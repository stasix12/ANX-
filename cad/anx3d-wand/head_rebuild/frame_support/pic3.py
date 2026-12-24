import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch; from matplotlib.path import Path
N=LM(trimesh.load('sup/head_seat_op.stl')); Wl=LM(trimesh.load('sup/wall_op.stl')); Bd=LM(trimesh.load('sup/bead_op.stl')); S=pickle.load(open('sup/sup_op.pkl','rb')); H=N-Wl
V78=LM(trimesh.load('eng/HEAD78_op.stl')).transform(pickle.load(open('bm/pocket_op.pkl','rb'))['T'][:3,:])
def patch(a,cs,c,lw=0.7,ec='k'):
    verts=[];codes=[]
    for q in [np.asarray(q) for q in cs.to_polygons()]:
        if len(q)<3: continue
        verts+=list(q)+[q[0]]; codes+=[Path.MOVETO]+[Path.LINETO]*(len(q)-1)+[Path.CLOSEPOLY]
    if verts: a.add_patch(PathPatch(Path(np.array(verts),codes),facecolor=c,edgecolor=ec,lw=lw))
C=S['C']; d=S['d']; AR=dict(arrowstyle='->',lw=2.5)
fig=plt.figure(figsize=(46,17),facecolor='white'); gs=fig.add_gridspec(1,4,width_ratios=[1,1,1,1.5])
Ax=np.array([[0,1,0,0],[0,0,1,0],[1,0,0,0.0]],float)
for j,(xl,yl,ttl) in enumerate((((29,51),(-14.5,7),'Big Mamba v79: cut through the wide end'),((C[1]-2.2,C[1]+2.2),(C[2]-2.6,C[2]+1.8),'zoom: the support now touches the frame'))):
    a=fig.add_subplot(gs[j]); patch(a,H.transform(Ax).slice(0.0),'#e9a3c9'); patch(a,Bd.transform(Ax).slice(0.0),'#e0503a'); patch(a,Wl.transform(Ax).slice(0.0),'#f2a11a')
    a.set_xlim(*xl); a.set_ylim(*yl); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title(ttl,fontsize=26)
    if j==0:
        a.annotate('',(31+0.656*5,-13+0.755*5),(31,-13),arrowprops=dict(arrowstyle='->',lw=4,color='b')); a.text(31.3,-13.9,'up when printing',color='b',fontsize=22)
        a.annotate('upper wall of the\nwindow frame',(43.5,2.5),(44.5,-5.5),fontsize=22,arrowprops=AR); a.annotate('support wall\n(orange)',(37.6,-3.8),(30,1.5),fontsize=22,arrowprops=AR)
    else:
        a.annotate('bead on the frame edge (red)',(C[1]+0.25,C[2]+0.2),(C[1]-2.1,C[2]+1.3),fontsize=22,arrowprops=AR)
        a.annotate('ridge 0.45 mm wide touches\nthe bead along 83 mm, no gap\n(this is the tear line)',(C[1]-0.2,C[2]-0.22),(C[1]-0.3,C[2]-2.3),fontsize=22,arrowprops=AR)
# the wide-end wall where a bump was: v78 vs v79
bx=pickle.load(open('bm/pocket_op.pkl','rb'))['bump_xy']; xb=[p for p in bx if p[1]>41][0][0]
a=fig.add_subplot(gs[2]); Ab=np.array([[0,1,0,0],[0,0,1,0],[1,0,0,-xb]],float)
patch(a,H.transform(Ab).slice(0.0),'#e9a3c9'); patch(a,V78.transform(Ab).slice(0.0),'none',lw=2.5,ec='#555555')
a.set_xlim(39,46); a.set_ylim(-0.5,6.5); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title('upper wall of the frame, cut at a bump:\ngrey line = before (bump + small step), pink = now',fontsize=26)
a.annotate('bump removed\n(its underside printed in the air)',(41.3,3.95),(39.1,5.3),fontsize=22,arrowprops=AR)
a=fig.add_subplot(gs[3]); e1=np.array([1.0,0,0]); w=S['w']; Mm=np.c_[np.vstack([e1,d,w]),-np.vstack([e1,d,w])@C]
patch(a,H.transform(Mm).slice(0.0),'#e9a3c9'); patch(a,Bd.transform(Mm).slice(0.0),'#e0503a'); patch(a,Wl.transform(Mm).slice(0.0),'#f2a11a')
a.set_xlim(-48,48); a.set_ylim(-9,3.5); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title('face-on: the wall reaches the bead (red) along its whole length',fontsize=26)
plt.tight_layout(); plt.savefig('nb/BigMamba_v79_support-touching.png',dpi=34,facecolor='white'); print('ok')
