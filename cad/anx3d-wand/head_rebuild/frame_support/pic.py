import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch; from matplotlib.path import Path
H=LM(trimesh.load('sn/head_seat_op.stl')); Wl=LM(trimesh.load('sup/wall_op.stl')); S=pickle.load(open('sup/sup_op.pkl','rb')); A2=LM(trimesh.load('up2/ana2_seat.stl')) if False else None
def patch(a,cs,c,lw=0.7):
    verts=[];codes=[]
    for q in [np.asarray(q) for q in cs.to_polygons()]:
        if len(q)<3: continue
        verts+=list(q)+[q[0]]; codes+=[Path.MOVETO]+[Path.LINETO]*(len(q)-1)+[Path.CLOSEPOLY]
    if verts: a.add_patch(PathPatch(Path(np.array(verts),codes),facecolor=c,edgecolor='k',lw=lw))
fig=plt.figure(figsize=(44,17),facecolor='white'); gs=fig.add_gridspec(1,3,width_ratios=[1,1.25,1.25])
a=fig.add_subplot(gs[0]); x0=1.55; Ax=np.array([[0,1,0,0],[0,0,1,0],[1,0,0,-x0]],float)
patch(a,H.transform(Ax).slice(0.0),'#e9a3c9'); patch(a,Wl.transform(Ax).slice(0.0),'#f2a11a')
a.set_xlim(29,51); a.set_ylim(-14.5,7); a.set_aspect('equal'); a.grid(alpha=.3); a.set_xticks([]); a.set_yticks([])
AR=dict(arrowstyle='->',lw=2.5); C=S['C']; d=S['d']
a.annotate('',(31+0.656*5,-13+0.755*5),(31,-13),arrowprops=dict(arrowstyle='->',lw=4,color='b')); a.text(31.3,-13.9,'up when printing',color='b',fontsize=22)
a.annotate('upper wall of the\nwindow frame',(43.5,2.5),(44.5,-5.5),fontsize=22,arrowprops=AR)
a.annotate('support wall 0.6 mm\n(orange), break-away',(37.6,-3.8),(29.4,1.5),fontsize=22,arrowprops=AR)
a.annotate('0.2 mm gap',(39.5,-1.65),(30.5,-1.2),fontsize=22,arrowprops=AR)
a.annotate('pegs on the tip of\nthe nozzle floor',(35.7,-6.2),(40.5,-11.5),fontsize=22,arrowprops=AR)
a.set_title('cut through the wide end of the window',fontsize=28)
# front view of the wall in its own plane
a=fig.add_subplot(gs[1]); e1=np.array([1.0,0,0]); w=S['w']; M=np.c_[np.vstack([e1,d,w]),-np.vstack([e1,d,w])@C]
patch(a,H.transform(M).slice(0.0),'#e9a3c9'); patch(a,Wl.transform(M).slice(0.0),'#f2a11a')
a.set_xlim(-48,48); a.set_ylim(-9,3.5); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title('the support wall seen face-on: 26 pegs 0.8 x 0.6 mm with a straight neck, 81 mm wide',fontsize=28)
# 3D
a=fig.add_subplot(gs[2]); crop=mf.Manifold.cube([112,60,34]).translate([-56,8,-24]); th=TM((H^crop)); tw=TM(Wl)
m=trimesh.util.concatenate([th,tw]); fc=np.vstack([np.tile([1.0,0.62,0.8],(len(th.faces),1)),np.tile([0.95,0.6,0.1],(len(tw.faces),1))])
a.imshow(render(m,rot(180,-62),W=1200,fc=fc)); a.axis('off'); a.set_title('looking into the window from the handle side:\nsupport wall under the upper frame edge',fontsize=28)
plt.tight_layout(rect=[0,0,1,0.93]); plt.savefig('sup/BigMamba_v75_frame-support.png',dpi=34,facecolor='white'); print('ok')
