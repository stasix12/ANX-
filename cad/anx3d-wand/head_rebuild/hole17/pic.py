import sys; sys.path.insert(0,'lib')
from rnd import *
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
IN,FILT,NEW,OUT,TTL=sys.argv[1:6]
o=trimesh.load(IN,process=False); g=[v for k,v in o.geometry.items() if FILT in k][0]; M=LM(g); N=LM(trimesh.load(NEW)); ZT=g.bounds[1,2]
print('removed %.3f mm3, added %.1f mm3'%((M-N).volume(),(N-M).volume()))
# unchanged checks
lowbox=mf.Manifold.cube([400,400,ZT-52.5]).translate([0,0,0]); print('below the changed zone: diff %.4f mm3'%(((M-N)+(N-M))^lowbox).volume())
fig,ax=plt.subplots(2,5,figsize=(42,19),facecolor='white')
ps0=[np.asarray(p) for p in M.slice(float(ZT-0.3)).to_polygons()]; cyb=min(ps0,key=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])).mean(0)[1]
sm=sorted(ps0,key=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1]))[1].mean(0)[1]
ylim=(sm-16,cyb+24) if sm<cyb else (cyb-24,sm+16)
for a,dz in zip(ax.flat[:9],(0.3,5,12,22,31,34,37,41,47)):
    z=ZT-dz
    for Mm,c,lw in ((M,'#999999',3.0),(N,'#d62728',1.6)):
        for p in [np.asarray(p) for p in Mm.slice(float(z)).to_polygons()]:
            q=np.vstack([p,p[:1]]); a.plot(q[:,0],q[:,1],'-',color=c,lw=lw)
    a.set_aspect('equal'); a.set_title('%.0f mm from the end'%dz,fontsize=22); a.grid(alpha=.3); a.set_xlim(150,200); a.set_ylim(*ylim)
a=ax.flat[9]; a.axis('off')
a.text(0,1,'grey = before\nred = after\n\nsmall hole 16.2 -> round 17.0 mm\nfor its whole length\nwall around it x 1.049\n\nbig bore 36.0: unchanged\nweb between the holes:\nunchanged\nend face: flat, same height',fontsize=24,va='top')
fig.suptitle(TTL,fontsize=30); plt.tight_layout(rect=[0,0,1,0.96]); plt.savefig(OUT,dpi=38,facecolor='white')
