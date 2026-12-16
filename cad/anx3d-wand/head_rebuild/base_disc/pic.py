import sys; sys.path.insert(0,'lib')
from rnd import *
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch; from matplotlib.path import Path
G=LM(trimesh.load('disc/grip_disc.stl')); H=LM(trimesh.load('disc/head_flip.stl')); D=LM(trimesh.load('disc/disc_only.stl'))
Gonly=G-D
tg=TM(Gonly.simplify(0.05)); th=TM(H.simplify(0.05)); td=TM(D)
PINK=[1.0,0.62,0.8]; DARK=[0.25,0.25,0.28]; ORG=[0.95,0.6,0.1]
m=trimesh.util.concatenate([th,tg,td]); fc=np.vstack([np.tile(PINK,(len(th.faces),1)),np.tile(DARK,(len(tg.faces),1)),np.tile(ORG,(len(td.faces),1))])
fig=plt.figure(figsize=(40,17),facecolor='white'); gs=fig.add_gridspec(1,4,width_ratios=[1,1,1.1,1.5])
for j,(az,el) in enumerate(((35,-65),(125,-65))):
    a=fig.add_subplot(gs[j]); a.imshow(render(m,rot(az,el),W=1000,fc=fc)); a.axis('off')
    a.set_title(('standing on the grip end, head up' if j==0 else 'other side')+'\n(orange = base disc on the bed)',fontsize=24)
crop=mf.Manifold.cube([140,140,7]).translate([105,90,0]); tc=TM(Gonly^crop); t2=trimesh.util.concatenate([tc,td]); f2=np.vstack([np.tile(DARK,(len(tc.faces),1)),np.tile(ORG,(len(td.faces),1))])
a=fig.add_subplot(gs[2]); a.imshow(render(t2,rot(20,-45),W=1000,fc=f2)); a.axis('off'); a.set_title('grip end on the disc: groove all round,\nholes stay open',fontsize=24)
a=fig.add_subplot(gs[3])
def patch(M,col,y0):
    C=M.translate([0,-y0,0]).transform(np.array([[1,0,0,0],[0,0,1,0],[0,1,0,0]],float)).slice(0.0); verts=[];codes=[]
    for p in [np.asarray(p) for p in C.to_polygons()]:
        verts+=list(p)+[p[0]]; codes+=[Path.MOVETO]+[Path.LINETO]*(len(p)-1)+[Path.CLOSEPOLY]
    a.add_patch(PathPatch(Path(np.array(verts),codes),facecolor=col,edgecolor='k',lw=0.8))
ar=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])
bore=min([np.asarray(p) for p in Gonly.slice(3.0).to_polygons()],key=ar); y0=float(bore[:,1].mean()); xw=float(bore[:,0].max())
patch(Gonly,'#555555',y0); patch(D-Gonly,'#f2a11a',y0)
a.set_xlim(xw-1.5,xw+9.5); a.set_ylim(-0.8,4.5); a.set_aspect('equal'); a.grid(alpha=.3)
A=dict(arrowstyle='->',lw=2)
a.annotate('grip wall',(xw+1.2,3.4),(xw-1.2,4.05),fontsize=20,arrowprops=A)
a.annotate('joined to the grip only here:\nfirst 0.5 mm, 0.5 mm under the rim',(xw+2.3,0.25),(xw+4.2,3.3),fontsize=20,arrowprops=A)
a.annotate('1 mm gap = cut line',(xw+3.2,1.0),(xw+5.6,2.3),fontsize=20,arrowprops=A)
a.text(xw+6.0,0.6,'disc 1.6 mm, d124',fontsize=20)
a.set_title('cut through the grip wall and the disc (bed at 0)',fontsize=24); a.set_xlabel('mm',fontsize=16)
plt.tight_layout(); plt.savefig('disc/BigMamba_v72_base-disc.png',dpi=38,facecolor='white'); print('ok')
