import sys; sys.path.insert(0,'lib')
from rnd import *
IN,FILT,NEW=sys.argv[1:4]
o=trimesh.load(IN,process=False); g=[v for k,v in o.geometry.items() if FILT in k][0]; M=LM(g); N=LM(trimesh.load(NEW)); ZT=g.bounds[1,2]
ar=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])
def sl(Mm,z): return [np.asarray(p) for p in Mm.slice(float(z)).to_polygons()]
def small(Mm,z): return sorted([p for p in sl(Mm,z) if ar(p)<0],key=ar)[1]
for nm,Mm in (('old',M),('new',N)):
    a=small(Mm,ZT-3); b=small(Mm,ZT-28); ca=np.array([a[:,0].mean(),0.5*(a[:,1].min()+a[:,1].max()),ZT-3]); cb=np.array([b[:,0].mean(),0.5*(b[:,1].min()+b[:,1].max()),ZT-28])
    d=ca-cb; d/=np.linalg.norm(d); p0=0.5*(ca+cb); e3=d; e1=np.array([1.0,0,0]); e2=np.cross(e3,e1); T=np.eye(4); T[:3,:3]=np.vstack([e1,e2,e3]); T[:3,3]=-T[:3,:3]@p0
    Mp=Mm.transform(T[:3,:]); out=[]
    for dz in (10,5,0,-5,-10,-14):
        best=None
        for p in sl(Mp,dz):
            if ar(p)<0 and np.hypot(p[:,0].mean(),p[:,1].mean())<4: best=p
        if best is not None: out.append('%+d: %.2f x %.2f'%(dz,np.ptp(best[:,0]),np.ptp(best[:,1])))
    print('%s: axis tilt %.2f deg | cuts square to the axis (width x other direction): '%(nm,np.degrees(np.arccos(d[2])))+' | '.join(out))
