import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from shapely.geometry import Polygon, Point, LineString
O=pickle.load(open('up/ana_outlines.pkl','rb')); SM=LM(trimesh.load('up/ana_seat.stl'))
W=O[1.0]; Wcs=mf.CrossSection([W if 0.5*np.sum(W[:,0]*np.roll(W[:,1],-1)-np.roll(W[:,0],-1)*W[:,1])>0 else W[::-1]])
ring=LineString(np.vstack([W,W[:1]])); per=ring.length
def bumps(z):
    ps=[np.asarray(p) for p in SM.slice(z).to_polygons()]
    b=(mf.CrossSection(ps)^Wcs.offset(-0.01,mf.JoinType.Miter)); return [q for q in b.decompose() if q.area()>0.5]
res=[]
for q in bumps(3.5):
    p=np.vstack([np.asarray(pp) for pp in q.to_polygons()])
    s=np.array([ring.project(Point(pp)) for pp in p]); 
    if s.max()-s.min()>per/2: s=np.where(s<per/2,s+per,s)
    d=np.array([ring.distance(Point(pp)) for pp in p])
    res.append((s.min()%per,(s.max()-s.min()),d.max(),p.mean(0)))
res=sorted(res,key=lambda r:r[0])
for r in res: print('arc start %6.1f len %5.2f protr %.2f centre (%.1f,%.1f)'%(r[0],r[1],r[2],r[3][0],r[3][1]))
print('perimeter %.1f'%per)
# profile at the first bump centre: protrusion vs h
r=res[0]; sc=r[0]+r[1]/2; c=np.array(ring.interpolate(sc).coords[0])
for z in np.arange(2.5,5.0,0.1):
    best=0
    for q in bumps(z):
        p=np.vstack([np.asarray(pp) for pp in q.to_polygons()])
        if np.linalg.norm(p.mean(0)-c)<8: best=max(ring.distance(Point(pp)) for pp in p)
    print('  h %.1f protr %.2f'%(z,best))
# ends of the bump: length at several heights
for z in (2.9,3.2,3.5,4.0,4.5):
    for q in bumps(z):
        p=np.vstack([np.asarray(pp) for pp in q.to_polygons()])
        if np.linalg.norm(p.mean(0)-c)<8:
            s=np.array([ring.project(Point(pp)) for pp in p]); print('  h %.1f length %.2f'%(z,s.max()-s.min()))
pickle.dump(dict(W=W,per=per,res=res),open('up/ana_bumps.pkl','wb'))
