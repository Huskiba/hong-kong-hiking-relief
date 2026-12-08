'use strict';
window.createHKPhotoMap = function ({THREE, camera, viewport, groundAt, displayedHeight,
                                     modelX, modelZ, metres, frame, projection, focus}) {
  const ray = new THREE.Raycaster(), point = new THREE.Vector3(), towardCamera = new THREE.Vector3();
  const centerE=(frame[0]+frame[2])/2, centerN=(frame[1]+frame[3])/2;
  const volume=new THREE.Box3(new THREE.Vector3(modelX(frame[0]),-.01,modelZ(frame[3])),
    new THREE.Vector3(modelX(frame[2]),45,modelZ(frame[1])));
  function inside(e,n) { return e>=frame[0] && e<=frame[2] && n>=frame[1] && n<=frame[3]; }
  function localHeight(x,z){return displayedHeight(groundAt(x,-z));}
  // The orthographic camera's sight lines are parallel. Sample only the stretch
  // from the candidate toward the eye that can still intersect the model.
  function isWorldVisible(x,y,z,depthBiasMm=.18){
    camera.getWorldDirection(towardCamera).negate();
    const {x:dx,y:dy,z:dz}=towardCamera;
    if(dy<=0)return true;
    const step=Math.min(.4,2.5*metres/Math.max(.01,Math.hypot(dx,dz)));
    const reach=(volume.max.y-y)/dy;
    for(let t=Math.max(0,depthBiasMm);t<reach;t+=step){
      const sx=x+t*dx,sz=z+t*dz;
      if(sx<volume.min.x || sx>volume.max.x || sz<volume.min.z || sz>volume.max.z)break;
      if(localHeight(sx,sz)>y+t*dy+.0001)return false;
    }
    return true;
  }
  return {
    isWorldVisible,
    grid(lon,lat){
      const [w,s,e,n]=projection.bounds;
      if(!Number.isFinite(lon)||!Number.isFinite(lat)||lon<w||lon>e||lat<s||lat>n)return null;
      const x=lon-projection.origin[0],y=lat-projection.origin[1];
      let east=0,north=0;
      projection.powers.forEach(([p,q],i)=>{
        const t=x**p*y**q;
        east+=t*projection.coefficients[i][0];north+=t*projection.coefficients[i][1];
      });
      return [east,north];
    },
    project(e,n){
      if(!inside(e,n))return {x:0,y:0,visible:false};
      const x=modelX(e),z=modelZ(n);
      const y=localHeight(x,z)+.04;
      point.set(x,y,z).project(camera);
      return {x:(point.x+1)*viewport.clientWidth/2,y:(1-point.y)*viewport.clientHeight/2,
        visible:Math.abs(point.x)<=1 && Math.abs(point.y)<=1 && Math.abs(point.z)<=1 && isWorldVisible(x,y,z)};
    },
    unproject(clientX,clientY){
      // Walk the camera ray through the actual displayed surface, including the terraced case.
      const rect=viewport.getBoundingClientRect();
      if(clientX<rect.left||clientX>rect.right||clientY<rect.top||clientY>rect.bottom)return null;
      const ndc=new THREE.Vector2(2*(clientX-rect.left)/rect.width-1,1-2*(clientY-rect.top)/rect.height);
      camera.updateMatrixWorld();
      ray.setFromCamera(ndc,camera);
      const start=ray.ray.intersectBox(volume,new THREE.Vector3());
      if(!start)return null;
      const dir=ray.ray.direction;
      const dxz=Math.hypot(dir.x,dir.z);
      const stride=Math.min(.3,5*metres/Math.max(.01,dxz));
      const gap=t=>start.y+t*dir.y-localHeight(start.x+t*dir.x,start.z+t*dir.z);
      const reach=(start.y+.03)/Math.max(.01,-dir.y);
      for(let t=0;t<=reach+stride;t+=stride){
        const e=centerE+(start.x+t*dir.x)/metres,n=centerN-(start.z+t*dir.z)/metres;
        if(e<frame[0]-.01 || e>frame[2]+.01 || n<frame[1]-.01 || n>frame[3]+.01)return null;
        if(gap(t)>0)continue;
        let lo=Math.max(0,t-stride),hi=t;
        for(let j=0;j<14;j++){const mid=(lo+hi)/2;if(gap(mid)>0)lo=mid;else hi=mid;}
        return [centerE+(start.x+hi*dir.x)/metres,centerN-(start.z+hi*dir.z)/metres];
      }
      return null;
    },
    height(e,n){return inside(e,n)?groundAt(modelX(e),-modelZ(n))/metres:null;},
    focus(e,n){
      if(!inside(e,n))return;
      const x=modelX(e),z=modelZ(n);
      focus(e,n,!isWorldVisible(x,localHeight(x,z)+.04,z));
    }
  };
};
