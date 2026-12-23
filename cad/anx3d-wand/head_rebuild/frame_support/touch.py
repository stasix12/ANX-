import sys; sys.path.insert(0,'lib')
from rnd import *
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch; from matplotlib.path import Path
M=LM(trimesh.load('up2/anaconda2.stl')); TT=np.load('up/T_aseat.npy')@np.load('up/T_face.npy')
parts=sorted(M.decompose(),key=lambda p:-p.volume())
main=parts[0].transform(TT[:3,:]); ring=parts[4].transform(TT[:3,:]); wall=parts[7].transform(TT[:3,:]); strip=parts[8].transform(TT[:3,:])
tm_,tr_,tw_,ts_=TM(main),TM(ring),TM(wall),TM(strip)
print('strip overlaps: main body %.2f mm3, ledge ring %.2f mm3, wall %.3f mm3'%((strip^main).volume(),(strip^ring).volume(),(strip^wall).volume()))
print('wall overlaps: main %.3f, ring %.3f, strip %.3f mm3'%((wall^main).volume(),(wall^ring).volume(),(wall^strip).volume()))
def mind(a,b): return trimesh.proximity.closest_point(a,b.vertices)[1].min()
print('closest distance: wall-strip %.3f | wall-ring %.3f | wall-main %.3f | strip-ring %.3f | strip-main %.3f'%(mind(ts_,tw_),mind(tr_,tw_),mind(tm_,tw_),mind(tr_,ts_),mind(tm_,ts_)))
# where along x is the wall closest to the strip, and how does the wall top look along x
v=tw_.vertices; top=v[v[:,2]>v[:,2].max()-1.0]; d=trimesh.proximity.closest_point(ts_,top)[1]
print('wall top vertices: h %.2f..%.2f ; distance to the strip min %.3f max %.3f ; at x of min: %.1f'%(top[:,2].min(),top[:,2].max(),d.min(),d.max(),top[np.argmin(d)][0]))
# does the wall touch anything at its two ends?
for sgn in (-1,1):
    e=v[(v[:,0]*sgn)>np.abs(v[:,0]).max()-0.6]; print('  end x=%+.1f: distance to main %.3f, ring %.3f, strip %.3f'%(sgn*np.abs(v[:,0]).max(),trimesh.proximity.closest_point(tm_,e)[1].min(),trimesh.proximity.closest_point(tr_,e)[1].min(),trimesh.proximity.closest_point(ts_,e)[1].min()))
def patch(a,cs,c):
    verts=[];codes=[]
    for q in [np.asarray(q) for q in cs.to_polygons()]:
        if len(q)<3: continue
        verts+=list(q)+[q[0]]; codes+=[Path.MOVETO]+[Path.LINETO]*(len(q)-1)+[Path.CLOSEPOLY]
    if verts: a.add_patch(PathPatch(Path(np.array(verts),codes),facecolor=c,edgecolor='k',lw=0.6,alpha=0.9))
fig,ax=plt.subplots(1,4,figsize=(44,12))
for a,x0 in zip(ax[:3],(0.0,-30.0,-37.0)):
    A=np.array([[0,1,0,0],[0,0,1,0],[1,0,0,-x0]],float)
    for obj,c in ((main,'#bbbbbb'),(ring,'#4a7fe0'),(wall,'#f2a11a'),(strip,'#e0503a')): patch(a,obj.transform(A).slice(0.0),c)
    a.set_xlim(35,40); a.set_ylim(-4.2,0.8); a.set_aspect('equal'); a.grid(alpha=.4); a.set_title('Anaconda cut x=%.0f'%x0,fontsize=22)
a=ax[3]; A=np.array([[1,0,0,0],[0,0,1,0],[0,1,0,-36.95]],float)
for obj,c in ((main,'#bbbbbb'),(ring,'#4a7fe0'),(wall,'#f2a11a'),(strip,'#e0503a')): patch(a,obj.transform(A).slice(0.0),c)
a.set_xlim(-41,-31); a.set_ylim(-7,1); a.set_aspect('equal'); a.grid(alpha=.4); a.set_title('Anaconda, cut y=36.95: left end of the wall',fontsize=22)
plt.tight_layout(); plt.savefig('up2/touch.png',dpi=40)
