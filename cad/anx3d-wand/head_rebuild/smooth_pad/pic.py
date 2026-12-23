import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch; from matplotlib.path import Path
D=pickle.load(open('eng/eng_op.pkl','rb')); cx,cy,R,sg,zr=D['cx'],D['cy'],D['R'],D['sg'],D['zr']
def patch(a,polys,c,ec='k',lw=0.4):
    verts=[];codes=[]
    for q in polys:
        if len(q)<3: continue
        verts+=list(q)+[q[0]]; codes+=[Path.MOVETO]+[Path.LINETO]*(len(q)-1)+[Path.CLOSEPOLY]
    if verts: a.add_patch(PathPatch(Path(np.array(verts),codes),facecolor=c,edgecolor=ec,lw=lw))
fig=plt.figure(figsize=(40,20),facecolor='white'); gs=fig.add_gridspec(2,2,height_ratios=[1,1.5])
C=pickle.load(open('eng/chk_op.pkl','rb')); FILL=[np.asarray(p) for p in (mf.CrossSection(C['Ba'])-mf.CrossSection(C['Bb'])).to_polygons()]
a=fig.add_subplot(gs[0,:]); patch(a,C['Ba'],'#e9a3c9'); patch(a,FILL,'#d62728',ec='none')
a.set_xlim(zr[0]-2,zr[1]+2); a.set_ylim(-19,19); a.set_aspect('equal'); a.set_xticks([]); a.set_yticks([]); a.set_title('the pad around the shutter track, unrolled flat: pink = pad surface, red = what was engraved and is now filled flush (text, lines, arrows)',fontsize=26)
PINK=[1.0,0.62,0.8]
for j,(f,ttl) in enumerate((('sup/HEAD77_op.stl','before (v77)'),('eng/HEAD78_op.stl','after (v78): pad smooth'))):
    M=LM(trimesh.load(f)); box=mf.Manifold.cube([46,26,zr[1]-zr[0]+22]).translate([cx-23,cy+2,zr[0]-11]); t=TM(M^box)
    a=fig.add_subplot(gs[1,j]); Rv=np.array([[0,0,1.0],[1,0,0],[0,1,0]])@np.eye(3); a.imshow(render(t,rot(0,0)@np.array([[0,0,1.0],[1.0,0,0],[0,1.0,0]]),W=1300,fc=np.tile(PINK,(len(t.faces),1)))); a.axis('off'); a.set_title(ttl,fontsize=28)
plt.tight_layout(); plt.savefig('eng/BigMamba_v78_pad-smooth.png',dpi=34,facecolor='white'); print('ok')
