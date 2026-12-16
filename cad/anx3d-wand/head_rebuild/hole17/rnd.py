import numpy as np,trimesh,manifold3d as mf
def rot(az,el):
    a,e=np.radians(az),np.radians(el)
    Rz=np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]]); Rx=np.array([[1,0,0],[0,np.cos(e),-np.sin(e)],[0,np.sin(e),np.cos(e)]]); return Rx@Rz
def render(m,R,W=900,fc=None,col=(0.75,0.75,0.78)):
    if fc is None: fc=np.tile(col,(len(m.faces),1))
    v=m.vertices@R.T; f=m.faces; lo,hi=v[:,:2].min(0),v[:,:2].max(0); s=0.9*W/max(hi-lo); off=(W-s*(hi-lo))/2
    P=np.c_[(v[:,0]-lo[0])*s+off[0], W-((v[:,1]-lo[1])*s+off[1]), v[:,2]]
    n=np.cross(v[f[:,1]]-v[f[:,0]],v[f[:,2]]-v[f[:,0]]); n/=np.linalg.norm(n,axis=1,keepdims=True)+1e-12
    L=np.array([-0.4,0.6,0.7]); L/=np.linalg.norm(L); sh=0.25+0.7*np.clip(n@L,0,1)
    Z=np.full((W,W),-1e9); C=np.ones((W,W,3))
    for k in np.where(n[:,2]>0)[0]:
        t=P[f[k]]; x0,y0=np.floor(t[:,:2].min(0)).astype(int); x1,y1=np.ceil(t[:,:2].max(0)).astype(int)
        x0,y0=max(x0,0),max(y0,0); x1,y1=min(x1,W-1),min(y1,W-1)
        if x1<x0 or y1<y0: continue
        xs,ys=np.meshgrid(np.arange(x0,x1+1)+.5,np.arange(y0,y1+1)+.5)
        d=(t[1,0]-t[0,0])*(t[2,1]-t[0,1])-(t[2,0]-t[0,0])*(t[1,1]-t[0,1])
        if abs(d)<1e-12: continue
        w1=((xs-t[0,0])*(t[2,1]-t[0,1])-(t[2,0]-t[0,0])*(ys-t[0,1]))/d; w2=((t[1,0]-t[0,0])*(ys-t[0,1])-(xs-t[0,0])*(t[1,1]-t[0,1]))/d
        w0=1-w1-w2; ins=(w0>=-1e-6)&(w1>=-1e-6)&(w2>=-1e-6); z=w0*t[0,2]+w1*t[1,2]+w2*t[2,2]
        sub=Z[y0:y1+1,x0:x1+1]; upd=ins&(z>sub); sub[upd]=z[upd]; C[y0:y1+1,x0:x1+1][upd]=fc[k]*sh[k]
    return C
def LM(f):
    t=trimesh.load(f,process=False) if not isinstance(f,trimesh.Trimesh) else f
    if isinstance(t,trimesh.Scene): t=t.to_geometry()
    return mf.Manifold(mf.Mesh(vert_properties=np.asarray(t.vertices,np.float32),tri_verts=np.asarray(t.faces,np.uint32)))
def TM(M):
    k=M.to_mesh(); return trimesh.Trimesh(np.asarray(k.vert_properties)[:,:3].astype(float),np.asarray(k.tri_verts),process=False)
