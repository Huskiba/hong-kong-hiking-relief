/* Hong Kong 1980 Grid paths, rendered in the same model space as the terrain. */
'use strict';
// Regional colours describe the map legend, not official trail membership.
window.hkTrailStyles=(()=>{
  const palette={
    lantau:{label:'凤凰径',color:'#eb722c',main:true},
    maclehose:{label:'麦理浩径',color:'#23bfd7',main:true},
    wilson:{label:'卫奕信径',color:'#a18aff',main:true},
    hongkong:{label:'港岛径',color:'#f477b0',main:true},
    lantauLocal:{label:'大屿山其他步道',color:'#ffbe53'},
    rescue:{label:'昂坪救援径',color:'#f4876b'},
    other:{label:'其他远足路线',color:'#d2e589'}
  };
  function classInfo(r){
    if(r.family && palette[r.family])return palette[r.family];
    if(r.id==='supplemental-np360')return palette.rescue;
    if(/大[嶼屿]山/.test(r.region || '') || ['lcsd-a10','lcsd-d11'].includes(r.id))return palette.lantauLocal;
    return palette.other;
  }
  function displayName(r){
    if(r.family && r.section && palette[r.family])return palette[r.family].label+' 第 '+r.section+' 段';
    return Array.from(String(r.name||r.en||r.id),c=>window.HK?.trailChars?.[c]||c).join('');
  }
  return {classInfo,displayName,palette};
})();
window.createHKTrailLayer = function createHKTrailLayer({
  THREE,scene,camera,renderer,viewport,groundAt,surfaceLevel,modelX,modelZ,
  terrainState,gridOrigin,invalidate,fit,onEndpoint,onAdd
}){
  const group=new THREE.Group();
  group.name='远足路线';scene.add(group);
  const routePaths=new WeakMap();
  let selected=[],endpoints=[],preview=null;
  let focusedRoute=null, locationPins=[];
  const pinLayer=document.createElement('div');
  pinLayer.className='trail-location-layer';viewport.parentElement.append(pinLayer);
  let surfaceDirty=true,projectionDirty=true,cleanMode=false;
  let screenEndpoints=[],screenPreview=[],worldEndpoints=[],worldPreview=[],worldSelected=[];
  const hitBins=new Map(),hitBinSize=48;
  const visibilityCache=new Map();
  let markerFlags=null;
  const tooltip=document.createElement('div');
  tooltip.id='trail-name-tooltip';tooltip.hidden=true;tooltip.setAttribute('role','status');viewport.parentElement.append(tooltip);
  let tooltipKey='';
  let hoverTimer,hovered=null,press=null,pressedPointers=new Set();
  const origin=gridOrigin || [0,0];
  const resolution=new THREE.Vector2(1,1);
  const cursorPoint=new THREE.Vector3();
  const styles=window.hkTrailStyles;
  const grey={label:'邻段',color:'#afb2b3'};
  const materialCache=new Map();
  // Every segment is a screen-space capsule. A separate casing pass prevents
  // one segment's outline from cutting across the next at switchbacks.
  function strokeMaterial(style,outline){
    const key=style.color+outline;
    if(materialCache.has(key))return materialCache.get(key);
    const coreWidth=style.main?2.05:1.63;
    const material=new THREE.ShaderMaterial({
      uniforms:{resolution:{value:resolution},radius:{value:coreWidth+(outline ? .70 : 0)},
        colour:{value:new THREE.Color(outline?0x36433c:style.color)}},
      vertexShader:`
        attribute vec3 otherEnd;
        attribute vec2 corner;
        uniform vec2 resolution;
        uniform float radius;
        varying vec2 strokeUV;
        varying float segmentLength;
        void main(){
          vec4 p=projectionMatrix*modelViewMatrix*vec4(position,1.);
          vec4 q=projectionMatrix*modelViewMatrix*vec4(otherEnd,1.);
          vec2 delta=(p.xy/p.w-q.xy/q.w)*resolution*.5*corner.x;
          float len=length(delta);vec2 dir=len>.0001?delta/len:vec2(1.,0.);
          vec2 perp=vec2(-dir.y,dir.x);
          vec2 offset=(dir*corner.x+perp*corner.y)*radius;
          p.xy+=offset*2.*p.w/resolution;
          p.z-=.000085*p.w;
          strokeUV=vec2((corner.x>0.?len:0.)+corner.x*radius,corner.y*radius);
          segmentLength=len;gl_Position=p;
        }`,
      fragmentShader:`
        uniform float radius;uniform vec3 colour;
        varying vec2 strokeUV;varying float segmentLength;
        void main(){
          float beyond=max(max(-strokeUV.x,strokeUV.x-segmentLength),0.);
          float dist=length(vec2(beyond,strokeUV.y));
          float aa=clamp(fwidth(dist),.25,1.);
          float a=1.-smoothstep(radius-aa,radius,dist);
          if(a<.015)discard;
          gl_FragColor=vec4(colour,a);
          #include <colorspace_fragment>
        }`,
      extensions:{derivatives:true},side:THREE.DoubleSide,depthTest:true,depthWrite:false,transparent:true
    });
    materialCache.set(key,material);return material;
  }
  const markerMaterial=new THREE.ShaderMaterial({
    uniforms:{dpr:{value:1}},
    vertexShader:`uniform float dpr;attribute vec3 pinColour;attribute float pinVisible;varying vec3 tint;void main(){
      tint=pinColour;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      gl_Position.z-=.00014*gl_Position.w;gl_PointSize=13.*dpr;
      if(pinVisible<.5)gl_Position=vec4(3.,3.,3.,1.);
    }`,
    fragmentShader:`varying vec3 tint;void main(){
      float r=length(gl_PointCoord*2.-1.);
      float a=1.-smoothstep(.84,1.,r);if(a<.02)discard;
      vec3 colour=r<.45?tint:(r<.68?vec3(.23,.10,.05):vec3(.98,.95,.86));
      gl_FragColor=vec4(colour,a);
      #include <colorspace_fragment>
    }`,transparent:true,depthTest:false,depthWrite:false
  });
  function clearMeshes(){
    const geometries=new Set(group.children.map(c=>c.geometry));
    group.clear();for(const geometry of geometries)geometry.dispose();
  }
  function latticeCrossings(a,b,offset,cell,list){
    if(Math.abs(b-a)<1e-9)return;
    const lo=Math.min(a,b),hi=Math.max(a,b);
    for(let k=Math.floor((lo-offset)/cell)+1;k*cell+offset<hi-1e-8;k++){
      const t=(k*cell+offset-a)/(b-a);
      if(t>1e-8 && t<1-1e-8)list.push(t);
    }
  }
  // Split at the east/west, north/south and diagonal edges of the active grid.
  function pathsFor(route,cell=25){
    if(!routePaths.has(route))routePaths.set(route,new Map());
    const bySpacing=routePaths.get(route);
    if(bySpacing.has(cell))return bySpacing.get(cell);
    const paths=[];
    for(const path of route.paths || []){
      if(path.length<2)continue;
      const points=[[modelX(path[0][0]),modelZ(path[0][1])]];
      for(let i=1;i<path.length;i++){
        const [x0,y0]=path[i-1],[x1,y1]=path[i];
        if(x0===x1 && y0===y1)continue;
        const cuts=[1];
        latticeCrossings(x0,x1,origin[0],cell,cuts);
        latticeCrossings(y0,y1,origin[1],cell,cuts);
        latticeCrossings(x0+y0,x1+y1,origin[0]+origin[1],cell,cuts);
        cuts.sort((a,b)=>a-b);
        let last=-1;
        for(const t of cuts){
          if(t-last<1e-8)continue;
          points.push([modelX(x0+(x1-x0)*t),modelZ(y0+(y1-y0)*t)]);last=t;
        }
      }
      if(points.length>1)paths.push(points);
    }
    bySpacing.set(cell,paths);
    return paths;
  }
  const lift=.045;
  function drape(path,step,mult){
    const points=[];
    let previous=null;
    function append(x,y,z){
      const last=points[points.length-1];
      if(!last || Math.abs(last[0]-x)+Math.abs(last[1]-y-lift)+Math.abs(last[2]-z)>1e-8)
        points.push([x,y+lift,z]);
    }
    for(const [x,z] of path){
      const raw=groundAt(x,-z),actual=raw*mult,level=step?surfaceLevel(raw):actual;
      if(previous && step){
        const [px,pz,prevRaw,prevLevel]=previous,from=Math.round(prevLevel/step),to=Math.round(level/step);
        const dir=Math.sign(to-from);
        for(let band=from;band!==to;band+=dir){
          // Each original triangle is linear. The vertical part of the stroke
          // is placed at the same contour crossing as the displayed step wall.
          const crossing=(dir>0?band+1:band)*step;
          const t=Math.min(1,Math.max(0,(crossing-prevRaw)/(actual-prevRaw)));
          const xx=px+(x-px)*t,zz=pz+(z-pz)*t;
          append(xx,band*step,zz);append(xx,(band+dir)*step,zz);
        }
      }
      append(x,level,z);
      previous=[x,z,actual,level];
    }
    return points;
  }
  function stroke(paths,style,active){
    const links=paths.reduce((sum,path)=>sum+Math.max(0,path.length-1),0);
    if(!links)return;
    const pos=new Float32Array(links*12),other=new Float32Array(links*12);
    const corner=new Int8Array(links*8);
    const Index=links*4>65535?Uint32Array:Uint16Array,index=new Index(links*6);
    let link=0;
    for(const path of paths)for(let i=1;i<path.length;i++,link++){
      const a=path[i-1],b=path[i],v=link*4;
      pos.set(a,3*v);pos.set(a,3*v+3);pos.set(b,3*v+6);pos.set(b,3*v+9);
      other.set(b,3*v);other.set(b,3*v+3);other.set(a,3*v+6);other.set(a,3*v+9);
      corner.set([-1,-1,-1,1,1,-1,1,1],link*8);
      index.set([v,v+1,v+2,v+2,v+1,v+3],link*6);
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
    geo.setAttribute('otherEnd',new THREE.BufferAttribute(other,3));
    geo.setAttribute('corner',new THREE.BufferAttribute(corner,2));
    geo.setIndex(new THREE.BufferAttribute(index,1));
    for(const outline of [true,false]){
      const mesh=new THREE.Mesh(geo,strokeMaterial(style,outline));
      mesh.userData.selectedTrail=active;
      mesh.userData.role=active?12:11;
      mesh.renderOrder=(active?12:11)+(outline?-.3:style.main?0:.01);
      group.add(mesh);
    }
  }
  function presentation(selectedOnly){
    for(const child of group.children)child.visible=child.userData.selectedTrail || !selectedOnly;
  }
  function updateSurface(){
    surfaceDirty=false;projectionDirty=true;
    clearMeshes();worldEndpoints=[];worldPreview=[];worldSelected=[];markerFlags=null;
    const {step,mult,spacing}=terrainState();
    const cell=step?50:Math.min(25,spacing||25);
    const byStyle=new Map();
    for(const route of selected){
      const style=styles.classInfo(route),paths=pathsFor(route,cell).map(p=>drape(p,step,mult));
      worldSelected.push({route,paths});
      if(!byStyle.has(style))byStyle.set(style,[]);
      for(const path of paths)byStyle.get(style).push(path);
    }
    for(const [style,paths] of byStyle)stroke(paths,style,true);
    if(preview){
      for(const path of pathsFor(preview,cell))worldPreview.push(drape(path,step,mult));
      stroke(worldPreview,grey,false);
    }
    const positions=[],pinColours=[];
    for(const endpoint of endpoints){
      if(!Array.isArray(endpoint.point))continue;
      const [e,n]=endpoint.point,x=modelX(e),z=modelZ(n),raw=groundAt(x,-z);
      const world=[x,(step?surfaceLevel(raw):raw*mult)+lift,z];
      worldEndpoints.push({endpoint,world});positions.push(...world);
      const route=selected.find(r=>r.id===endpoint.routeId);
      pinColours.push(...new THREE.Color(route?styles.classInfo(route).color:grey.color).toArray());
    }
    if(positions.length){
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
      geo.setAttribute('pinColour',new THREE.Float32BufferAttribute(pinColours,3));
      markerFlags=new THREE.Float32BufferAttribute(new Float32Array(worldEndpoints.length),1);
      geo.setAttribute('pinVisible',markerFlags);
      const dots=new THREE.Points(geo,markerMaterial);dots.renderOrder=13;group.add(dots);
    }
    presentation(cleanMode);
  }
  let lastPose='';
  function visible(x,y,z){
    const test=window.hkPhotoMap?.isWorldVisible;
    if(!test)return true;
    // Cache to .005 model mm, less than half a metre on this map.
    const key=[x,y,z].map(v=>Math.round(v*200)).join('/');
    if(visibilityCache.has(key))return visibilityCache.get(key);
    const result=test(x,y,z,.18);
    if(visibilityCache.size>2048)visibilityCache.clear();
    visibilityCache.set(key,result);return result;
  }
  function setLocationPins(route){
    if(route===focusedRoute)return;
    focusedRoute=route;locationPins=[];pinLayer.replaceChildren();
    if(!route?.endLocations)return;
    const places=[route.start,route.end].map(s=>Array.from((s||'').trim(),c=>HK.trailChars[c]||c).join(''));
    const [a,b]=route.endLocations;
    const together=a && b && places[0]===places[1] && Math.hypot(a[0]-b[0],a[1]-b[1])<20;
    route.endLocations.forEach((point,i)=>{
      if(!point || !places[i] || (together && i===1))return;
      const pin=document.createElement('div'), badge=document.createElement('b'), label=document.createElement('span');
      pin.className='trail-location-pin';pin.dataset.end=i?'B':'A';pin.hidden=true;
      badge.textContent=together?'A/B':pin.dataset.end;label.textContent=places[i];
      pin.append(badge,label);pinLayer.append(pin);
      locationPins.push({pin,x:modelX(point[0]),z:modelZ(point[1])});
    });
  }
  function positionLocationPins(){
    const {step,mult}=terrainState();
    for(const {pin,x,z} of locationPins){
      const raw=groundAt(x,-z),y=(step?surfaceLevel(raw):raw*mult)+lift;
      const [sx,sy]=project([x,y,z]);
      pin.hidden=sx<0 || sy<0 || sx>resolution.x || sy>resolution.y;
      if(pin.hidden)continue;
      const below=sy<36 || (pin.dataset.end==='B' && sy<resolution.y-36);
      pin.classList.toggle('below',below);
      pin.classList.toggle('occluded',!visible(x,y,z));
      const left=Math.max(2,Math.min(sx-pin.offsetWidth/2,resolution.x-pin.offsetWidth-2));
      pin.style.left=Math.round(left)+'px';
      pin.style.top=Math.round(below?sy+9:sy-9-pin.offsetHeight)+'px';
      pin.style.setProperty('--anchor',Math.round(sx-left)+'px');
    }
  }
  function updateMarkerVisibility(){
    if(!markerFlags)return;
    camera.updateMatrixWorld();
    worldEndpoints.forEach((entry,i)=>{
      const [x,y]=project(entry.world);
      entry.visible=x>=-7 && y>=-7 && x<=resolution.x+7 && y<=resolution.y+7 && visible(...entry.world);
      markerFlags.setX(i,Number(entry.visible));
    });
    markerFlags.needsUpdate=true;
  }
  function frame(){
    if(!selected.length && !preview && !surfaceDirty)return;
    resolution.set(Math.max(1,viewport.clientWidth),Math.max(1,viewport.clientHeight));
    markerMaterial.uniforms.dpr.value=renderer.getPixelRatio();
    const rebuilt=surfaceDirty;
    if(rebuilt)updateSurface();
    const pose=[camera.position.x,camera.position.y,camera.position.z,camera.quaternion.x,camera.quaternion.y,camera.quaternion.z,
      camera.top,camera.right,resolution.x,resolution.y].join('/');
    if(rebuilt || pose!==lastPose){
      projectionDirty=true;lastPose=pose;hideNames();
      visibilityCache.clear();updateMarkerVisibility();positionLocationPins();
    }
    if(!cleanMode)positionCallout();
  }
  function positionCallout(){
    const button=document.getElementById('trail-callout');
    if(!preview || !button || button.hidden)return;
    const anchor=worldEndpoints.find(p=>p.visible && p.endpoint.neighborId===preview.id && sameEndpoint(p.endpoint,hovered)) ||
      worldEndpoints.find(p=>p.visible && p.endpoint.neighborId===preview.id);
    button.style.visibility=anchor?'':'hidden';
    if(!anchor)return;
    camera.updateMatrixWorld();
    const [x,y]=project(anchor.world);
    // Put the button opposite the direction in which the neighbouring trail
    // departs, leaving that line available as an independent click target.
    let leading=null,leadingNear=Infinity;
    for(const path of worldPreview){
      for(const sign of [1,-1]){
        const i=sign>0?0:path.length-1;
        const p=project(path[i]),dist=Math.hypot(p[0]-x,p[1]-y);
        if(dist<leadingNear){leadingNear=dist;leading={path,i,sign};}
      }
    }
    let vx=1,vy=1;
    if(leading){
      for(let i=leading.i;i>=0 && i<leading.path.length;i+=leading.sign){
        const q=project(leading.path[i]);
        if(Math.hypot(q[0]-x,q[1]-y)>20){vx=q[0]-x;vy=q[1]-y;break;}
      }
    }
    const bw=button.offsetWidth,bh=button.offsetHeight,pad=8;
    let left=vx>0?x-bw-12:x+12, top=vy>0?y-bh-6:y+6;
    if(left<pad)left=x+12;
    if(left+bw>resolution.x-pad)left=x-bw-12;
    if(top<pad)top=y+8;
    if(top+bh>resolution.y-pad)top=y-bh-8;
    button.style.left=Math.round(Math.max(pad,Math.min(resolution.x-bw-pad,left)))+'px';
    button.style.top=Math.round(Math.max(pad,Math.min(resolution.y-bh-pad,top)))+'px';
  }
  function project(point){
    cursorPoint.set(...point).project(camera);
    return [(1+cursorPoint.x)*resolution.x/2,(1-cursorPoint.y)*resolution.y/2];
  }
  function projectForPicking(){
    if(!projectionDirty)return;
    camera.updateMatrixWorld();
    screenEndpoints=worldEndpoints.filter(p=>p.visible).map(({endpoint,world})=>({endpoint,point:project(world)}));
    screenPreview=worldPreview.map(path=>path.map(project));
    hitBins.clear();
    const maxX=Math.ceil(resolution.x/hitBinSize),maxY=Math.ceil(resolution.y/hitBinSize);
    const all=preview?[...worldSelected,{route:preview,paths:worldPreview}]:worldSelected;
    for(const {route,paths} of all)for(const path of paths){
      let worldA=path[0],a=project(worldA);
      for(let i=1;i<path.length;i++){
        const b=project(path[i]);
        if(i+1<path.length && Math.hypot(b[0]-a[0],b[1]-a[1])<.6)continue;
        const x0=Math.max(0,Math.floor((Math.min(a[0],b[0])-15)/hitBinSize));
        const x1=Math.min(maxX,Math.floor((Math.max(a[0],b[0])+15)/hitBinSize));
        const y0=Math.max(0,Math.floor((Math.min(a[1],b[1])-15)/hitBinSize));
        const y1=Math.min(maxY,Math.floor((Math.max(a[1],b[1])+15)/hitBinSize));
        const entry={route,a,b,worldA,worldB:path[i]};
        for(let j=y0;j<=y1;j++)for(let k=x0;k<=x1;k++){
          const key=j*(maxX+1)+k;
          if(!hitBins.has(key))hitBins.set(key,[]);
          hitBins.get(key).push(entry);
        }
        a=b;worldA=path[i];
      }
    }
    projectionDirty=false;
  }
  function nearestOnSegment(x,y,a,b){
    const dx=b[0]-a[0],dy=b[1]-a[1],len=dx*dx+dy*dy;
    const t=len?Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/len)):0;
    return {d:(x-a[0]-dx*t)**2+(y-a[1]-dy*t)**2,t};
  }
  function pick(event){
    if(!selected.length)return {};
    projectForPicking();
    const rect=viewport.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
    const touch=event.pointerType==='touch',radius=touch?18:9.5;
    let near=radius*radius, endpoint=null;
    for(const entry of screenEndpoints){
      if(!entry.endpoint.neighborId)continue;
      const dist=(x-entry.point[0])**2+(y-entry.point[1])**2;
      if(dist<near){near=dist;endpoint=entry.endpoint;}
    }
    const key=Math.floor(y/hitBinSize)*(Math.ceil(resolution.x/hitBinSize)+1)+Math.floor(x/hitBinSize);
    const nearRoutes=new Map(),limit=touch?14:6.5;
    for(const entry of hitBins.get(key)||[]){
      const {route,a,b}=entry,hit=nearestOnSegment(x,y,a,b);
      const range=route===preview?radius:limit;
      if(hit.d>range*range)continue;
      if(!nearRoutes.has(route))nearRoutes.set(route,[]);
      nearRoutes.get(route).push({...hit,entry});
    }
    const sorted=[];let previewHit=false;
    for(const [route,candidates] of nearRoutes){
      candidates.sort((a,b)=>a.d-b.d);
      for(const {d,t,entry:{worldA:a,worldB:b}} of candidates){
        if(!visible(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t))continue;
        if(route===preview)previewHit=true;else sorted.push([route,d]);
        break;
      }
    }
    sorted.sort((a,b)=>a[1]-b[1]);
    const names=sorted.filter(v=>Math.sqrt(v[1])-Math.sqrt(sorted[0][1])<=(touch?4:3)).map(v=>v[0]);
    if(endpoint)return {endpoint,names,x,y};
    return {route:previewHit?preview:null,names,x,y};
  }
  function hideNames(){tooltip.hidden=true;tooltipKey='';}
  function showNames(hit){
    const rows=[...(hit.names||[])];
    if(hit.route && !rows.includes(hit.route))rows.push(hit.route);
    if(!rows.length || hit.endpoint || cleanMode || window.hkPhotoPicking){hideNames();return;}
    const key=rows.map(r=>r.id).join('|');
    if(key!==tooltipKey){
      tooltip.replaceChildren();
      for(const r of rows){
        const row=document.createElement('div');row.className='trail-key-row';row.dataset.route=r.id;
        row.style.setProperty('--route-colour',r===hit.route?grey.color:styles.classInfo(r).color);
        row.textContent=styles.displayName(r);tooltip.appendChild(row);
      }
      tooltipKey=key;
    }
    tooltip.hidden=false;
    const maxX=resolution.x-tooltip.offsetWidth-5,maxY=resolution.y-tooltip.offsetHeight-5;
    const x=hit.x+13<=maxX?hit.x+13:hit.x-tooltip.offsetWidth-13;
    const y=hit.y+16<=maxY?hit.y+16:hit.y-tooltip.offsetHeight-12;
    tooltip.style.left=Math.max(4,x)+'px';tooltip.style.top=Math.max(4,y)+'px';
  }
  function sameEndpoint(a,b){
    return a?.routeId===b?.routeId && a?.neighborId===b?.neighborId &&
      a?.point?.[0]===b?.point?.[0] && a?.point?.[1]===b?.point?.[1];
  }
  function clearLater(){
    clearTimeout(hoverTimer);
    if(!hovered)return;
    hoverTimer=setTimeout(()=>{hovered=null;onEndpoint(null);},550);
  }
  function hover(hit){
    if(hit.endpoint){
      clearTimeout(hoverTimer);
      if(!sameEndpoint(hovered,hit.endpoint)){hovered=hit.endpoint;onEndpoint(hovered);invalidate();}
    }else if(hit.route)clearTimeout(hoverTimer);
    else clearLater();
    showNames(hit);viewport.style.cursor=hit.endpoint||hit.route||hit.names?.length?'pointer':'';
  }
  viewport.addEventListener('pointermove',e=>{
    if(cleanMode||window.hkPhotoPicking){hideNames();return;}
    if(press && e.pointerId===press.id && Math.hypot(e.clientX-press.x,e.clientY-press.y)>6)press.moved=true;
    if(e.buttons || e.pointerType==='touch')return;
    hover(pick(e));
  });
  viewport.addEventListener('pointerleave',e=>{
    if(cleanMode)return;
    if(e.pointerType!=='touch')hideNames();viewport.style.cursor='';
    // A touch pointer leaves as soon as the finger lifts. Keep its preview
    // available for the next tap. Also allow moving to the companion panel.
    if(e.pointerType==='touch' || e.relatedTarget?.closest?.('#controls, #trail-callout'))clearTimeout(hoverTimer);
    else clearLater();
  });
  viewport.addEventListener('pointerdown',e=>{
    if(cleanMode||window.hkPhotoPicking){hideNames();return;}
    pressedPointers.add(e.pointerId);
    if(e.button!==0 || e.shiftKey || pressedPointers.size!==1){press=null;return;}
    press={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
  });
  viewport.addEventListener('pointerup',e=>{
    if(cleanMode||window.hkPhotoPicking){hideNames();return;}
    pressedPointers.delete(e.pointerId);
    if(!press || press.id!==e.pointerId)return;
    const tap=!press.moved && Math.hypot(e.clientX-press.x,e.clientY-press.y)<=6;
    press=null;if(!tap)return;
    const hit=pick(e);showNames(hit);
    if(hit.endpoint){clearTimeout(hoverTimer);hovered=hit.endpoint;onEndpoint(hit.endpoint);invalidate();}
    else if(hit.route){clearTimeout(hoverTimer);hovered=null;onAdd(hit.route.id);}
    else if(hovered){clearTimeout(hoverTimer);hovered=null;onEndpoint(null);}
  });
  viewport.addEventListener('pointercancel',e=>{pressedPointers.delete(e.pointerId);press=null;});
  return {
    setSelection(routes,ends,focus){
      setLocationPins(focus || null);
      selected=[...routes];endpoints=selected.length && Array.isArray(ends)?ends:[];
      if(!selected.length || (preview && selected.some(r=>r.id===preview.id)))preview=null;
      if(hovered && !endpoints.some(e=>sameEndpoint(e,hovered))){hovered=null;clearTimeout(hoverTimer);}
      hideNames();surfaceDirty=true;invalidate();
      window.dispatchEvent(new CustomEvent('hk-trails-change',{detail:{routes:[...selected]}}));
    },
    getSelection(){return [...selected];},
    setPreview(route){
      const next=route && !selected.some(r=>r.id===route.id)?route:null;
      if(next?.id===preview?.id)return;
      preview=next;
      if(!next){hovered=null;clearTimeout(hoverTimer);}
      surfaceDirty=true;invalidate();
    },
    fit(routes){
      const bounds=new THREE.Box3();
      for(const r of routes)for(const path of pathsFor(r))for(const [x,z] of path){
        const raw=groundAt(x,-z);
        bounds.expandByPoint(cursorPoint.set(x,surfaceLevel(raw),z));
      }
      if(!bounds.isEmpty())fit(bounds);
    },
    surfaceChanged(){if(selected.length || preview)surfaceDirty=true;},
    clean(on){
      hideNames();cleanMode=on;clearTimeout(hoverTimer);pressedPointers.clear();press=null;
      viewport.style.cursor='';presentation(on);invalidate();
    },
    withSelectedOnly(draw){
      presentation(true);
      try{draw();}finally{presentation(cleanMode);invalidate();}
    },
    frame,
    diagnostics(){
      projectForPicking();
      const rect=viewport.getBoundingClientRect();
      const absolute=p=>[p[0]+rect.left,p[1]+rect.top];
      const probe=[];
      for(const path of screenPreview)for(let j=0;j<path.length;j+=Math.max(1,Math.floor(path.length/45))){
        const p=path[j];
        if(p[0]>12 && p[0]<rect.width-12 && p[1]>12 && p[1]<rect.height-12)probe.push(absolute(p));
      }
      return {selected:selected.map(r=>r.id),preview:preview?.id||null,endpointPixels:screenEndpoints.map(e=>({...e.endpoint,screen:absolute(e.point)})),
        previewPixels:probe,drawObjects:group.children.length,visibleOrders:[...new Set(group.children.filter(c=>c.visible).map(c=>c.userData.role||c.renderOrder))],routeStyles:selected.map(r=>({id:r.id,...styles.classInfo(r)})),shownNames:tooltip.hidden?[]:[...tooltip.children].map(el=>el.dataset.route)};
    }
  };
};
