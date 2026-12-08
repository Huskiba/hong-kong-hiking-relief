(() => {
  'use strict';
  const D = window.HK;
  const $ = id => document.getElementById(id);
  const viewport = $('viewport');
  const status = $('status');
  function message(text) {
    status.textContent = text;
    status.hidden = !text;
  }
  if (!D || !window.THREE) {
    message('地形数据或渲染库未载入。请重新打开完整的离线文件。');
    return;
  }
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({alpha:true, antialias:true, powerPreference:'high-performance'});
  } catch (error) {
    message('无法启动三维画面。请使用已启用 WebGL 的桌面浏览器。');
    return;
  }
  const {nx, ny, w, h, frame} = D;
  function toBytes(code){
    if(Uint8Array.fromBase64)return Uint8Array.fromBase64(code);
    const raw=atob(code), bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    return bytes;
  }
  const zBytes = toBytes(D.z), read = new DataView(zBytes.buffer);
  const kind = toBytes(D.kind);
  const elevation = new Float32Array(nx * ny);
  if (zBytes.length !== elevation.length * 2 || kind.length !== elevation.length) {
    message('格网尺寸与数据不符，请重新打开完整的离线文件。');
    return;
  }
  const mmPerMetre = w / (frame[2] - frame[0]);
  const dx = w / (nx - 1), dz = h / (ny - 1);
  for (let i=0; i<elevation.length; i++) {
    elevation[i] = kind[i] ? Math.max(0,read.getInt16(i*2,true)) * mmPerMetre : 0;
  }
  const detailSpec=D.continuousDetail;
  const gl=renderer.getContext();
  const maxViewport=gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const maxSurface=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
  let detailHeight=null,detailColour=null,detailNormal=null,detailLoading=!!detailSpec && !D.networkAssets;
  let renderRatio=1, waitingTiles=false, contextGone=false, lowMemoryMode=false;
  const detailNotes=[];
  const state = {definition:detailSpec?2:1,mult:D.defaultExaggeration ?? 2, step:0, city:true, mono:false, view:'all'};
  const scene = new THREE.Scene();
  let detailDeferred=!!detailSpec && !!D.networkAssets;
  let trailLayer=null;
  renderer.setClearColor(0xffffff, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.7));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  viewport.appendChild(renderer.domElement);
  const camera = new THREE.OrthographicCamera(-1,1,1,-1, .5,4200);
  const hemi = new THREE.HemisphereLight(0xfffdf1,0xb9bea9,1.04);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff4df,2.13);
  sun.position.set(-410,390,-420);
  sun.castShadow = true;
  const shadowSize = Math.min(2048,renderer.capabilities.maxTextureSize);
  sun.shadow.mapSize.set(shadowSize,shadowSize);
  Object.assign(sun.shadow.camera,{left:-420,right:420,top:365,bottom:-365,near:100,far:1150});
  sun.shadow.bias = -.00012;
  sun.shadow.normalBias = .10;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xdeebff,.37);
  fill.position.set(290,150,270);
  scene.add(fill);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(5000,5000),new THREE.ShadowMaterial({opacity:.19,depthWrite:false}));
  floor.rotation.x = -Math.PI/2;
  floor.position.y = -4.85;
  floor.receiveShadow = true;
  scene.add(floor);
  const baseMaterial = new THREE.MeshStandardMaterial({color:0xb7bdad,roughness:.9});
  const base = new THREE.Mesh(new THREE.BoxGeometry(w,4.65,h),baseMaterial);
  base.position.y=-2.35;
  base.castShadow = base.receiveShadow = true;
  scene.add(base);

  const material = new THREE.MeshStandardMaterial({color:0xffffff,roughness:.96});
  const terraceMaterial = new THREE.MeshStandardMaterial({color:0xffffff,roughness:.96,flatShading:true,side:THREE.DoubleSide});
  const waterPlane = new THREE.PlaneGeometry(w,h);
  waterPlane.rotateX(-Math.PI/2);
  const sheet = new THREE.Mesh(waterPlane,material);
  sheet.position.y = -.015;
  sheet.receiveShadow = true;
  scene.add(sheet);

  const land=new THREE.Group();
  land.scale.y=state.mult;
  scene.add(land);
  // Tile boundaries coincide with 50 m grid lines. Fine edges use the low mesh's
  // exact edge samples so switching any one tile leaves adjoining surfaces joined.
  const tileCells=64, tileCols=Math.ceil((nx-1)/tileCells);
  const tiles=[],fineTiles=new Set();
  const closeSpec=D.closeDetail, closeActive=new Map(), closePending=new Set(), closeFailed=new Set();
  const closeOrder=new Map(),highPhotoKeys=new Set(closeSpec?.highPhotoKeys||[]);
  const availableNativeTiles=closeSpec?Object.keys(closeSpec.tiles).length:0;
  const aerialInfo=closeSpec?.aerialSource, aerialLogo=new Image();
  const credit=document.createElement('div');credit.hidden=true;
  if(closeSpec?.logo){
    aerialLogo.src=closeSpec.logo; aerialLogo.width=16;aerialLogo.height=16;aerialLogo.alt='地政总署';
    credit.append(aerialLogo,document.createTextNode('© 地政总署航空照片 · CSDI'));
    credit.style.cssText='position:absolute;bottom:2px;left:3px;background:#fffffff2;color:#25352c;font:10px/16px sans-serif;padding:1px 4px;pointer-events:none;z-index:1;';
    aerialLogo.style.verticalAlign='middle';credit.id='aerial-source';viewport.appendChild(credit);
  }
  function syncAerialCredit(){
    const general=closeSpec?.basePhotoSpacingM && (detailColour || D.networkAssets);
    credit.hidden=!closeSpec?.logo || state.mono || !!state.step || (!closePhotos && !general);
  }
  function drawAerialCredit(ctx,ratio,height){
    if(credit.hidden || !aerialLogo.complete || !aerialLogo.naturalWidth)return;
    ctx.save();ctx.scale(ratio,ratio);const y=height/ratio-20;
    ctx.font='11px sans-serif';const label='© 地政总署航空照片 · CSDI';
    ctx.fillStyle='rgba(255,255,255,.94)';ctx.fillRect(3,y,ctx.measureText(label).width+25,18);
    ctx.drawImage(aerialLogo,5,y+1,16,16);ctx.fillStyle='#25352c';ctx.fillText(label,23,y+13);ctx.restore();
  }
  window.hkAerialCredit={draw:drawAerialCredit};

  const closeCells=closeSpec?.tileCells||160, splitCells=closeCells/10;
  const closeMaterial=new THREE.MeshStandardMaterial({color:0xffffff,roughness:.96});
  function nearShader(mat){
    mat.normalMapType=THREE.ObjectSpaceNormalMap;
    mat.onBeforeCompile=shader=>{
      shader.uniforms.uOverviewColour={value:detailColour||texture};
      shader.vertexShader='attribute vec2 lodBlend;varying vec2 vLodBlend;varying vec2 vOverviewUV;\n'+shader.vertexShader;
      shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nvLodBlend=lodBlend;vOverviewUV=vec2(position.x/'+w.toFixed(4)+'+.5,.5-position.z/'+h.toFixed(4)+');');
      shader.fragmentShader='uniform sampler2D uOverviewColour;varying vec2 vLodBlend;varying vec2 vOverviewUV;\n'+shader.fragmentShader;
      shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',
        '#ifdef USE_NORMALMAP_OBJECTSPACE\nvec3 overviewN=normalize(normalMatrix*(texture2D(normalMap,vOverviewUV).xyz*2.0-1.0));'+
        'normal=normalize(mix(overviewN,normal,vLodBlend.x));\n#else\n#include <normal_fragment_maps>\n#endif');
      shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\n#ifdef USE_MAP\ndiffuseColor.rgb=mix(diffuse*texture2D(uOverviewColour,vOverviewUV).rgb,diffuseColor.rgb,vLodBlend.y);\n#endif');
    };
    mat.customProgramCacheKey=()=> 'hk-native-terrain-transition-v2';
  }
  nearShader(closeMaterial);
  let closeSignature='',closeChanged=false, closePhotos=0;
  let tileOrder=[];
  const maxFineTiles=matchMedia('(pointer:coarse)').matches?32:56;
  function rawFineHeight(ix,iy) {
    return detailHeight[iy*detailSpec.nx+ix]*mmPerMetre;
  }
  function fineHeight(tile,ix,iy) {
    if(ix!==2*tile.left && ix!==2*tile.right && iy!==2*tile.top && iy!==2*tile.bottom)
      return rawFineHeight(ix,iy);
    const x0=ix>>1,y0=iy>>1;
    const a=elevation[y0*nx+x0];
    if(ix%2)return (a+elevation[y0*nx+x0+1])*.5;
    if(iy%2)return (a+elevation[(y0+1)*nx+x0])*.5;
    return a;
  }
  function patchMesh(tile,fine) {
    const factor=fine?2:1, columns=(tile.right-tile.left)*factor+1;
    const rows=(tile.bottom-tile.top)*factor+1, count=rows*columns;
    const coord=new Float32Array(count*3), uv=new Float32Array(count*2);
    const IndexType=count>65535?Uint32Array:Uint16Array;
    const index=new IndexType((rows-1)*(columns-1)*6);
    let used=0;
    for(let j=0;j<rows;j++)for(let i=0;i<columns;i++){
      const k=j*columns+i,x=tile.left*factor+i,y=tile.top*factor+j;
      coord[k*3]=x*dx/factor-w/2;
      coord[k*3+1]=fine?fineHeight(tile,x,y):elevation[y*nx+x];
      coord[k*3+2]=y*dz/factor-h/2;
      uv[k*2]=x/((nx-1)*factor);uv[k*2+1]=1-y/((ny-1)*factor);
    }
    const regions=[];
    const block=fine && closeSpec?splitCells*2:Math.max(columns,rows);
    for(let y0=0;y0<rows-1;y0+=block)for(let x0=0;x0<columns-1;x0+=block){
      const start=used;
      for(let j=y0;j<Math.min(rows-1,y0+block);j++)for(let i=x0;i<Math.min(columns-1,x0+block);i++){
        const a=j*columns+i,b=a+1,c=a+columns,d=c+1;
        if(coord[3*a+1]||coord[3*c+1]||coord[3*d+1]){index[used++]=a;index[used++]=c;index[used++]=d;}
        if(coord[3*a+1]||coord[3*d+1]||coord[3*b+1]){index[used++]=a;index[used++]=d;index[used++]=b;}
      }
      if(fine && closeSpec)regions.push({key:(tile.left+x0/2)/splitCells+'_'+(tile.top+y0/2)/splitCells,start,count:used-start});
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(coord,3));
    geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));
    geo.setIndex(new THREE.BufferAttribute(index.slice(0,used),1));
    geo.computeVertexNormals();
    const mesh=new THREE.Mesh(geo,material);
    mesh.castShadow=mesh.receiveShadow=true;
    if(fine && closeSpec){mesh.userData.regions=regions;}
    return mesh;
  }
  const coarseChunk=detailSpec?tileCells:Math.max(nx,ny);
  for(let j=0;j<ny-1;j+=coarseChunk)for(let i=0;i<nx-1;i+=coarseChunk){
    const tile={left:i,top:j,right:Math.min(nx-1,i+coarseChunk),bottom:Math.min(ny-1,j+coarseChunk),fine:null};
    tile.low=patchMesh(tile,false);
    tile.bounds=new THREE.Box3(
      new THREE.Vector3(i*dx-w/2,0,j*dz-h/2),
      new THREE.Vector3(tile.right*dx-w/2,55,tile.bottom*dz-h/2));
    land.add(tile.low); tiles.push(tile);
  }
  function coarseAt(x,north) {
    const fx=Math.max(0,Math.min(nx-1-1e-8,(x+w/2)/dx));
    const fy=Math.max(0,Math.min(ny-1-1e-8,(h/2-north)/dz));
    const ix=Math.floor(fx),iy=Math.floor(fy),u=fx-ix,v=fy-iy,i=iy*nx+ix;
    const a=elevation[i],d=elevation[i+nx+1];
    return u>v?a*(1-u)+elevation[i+1]*(u-v)+d*v:a*(1-v)+elevation[i+nx]*(v-u)+d*u;
  }
  function mediumAt(x,north) {
    if(!detailHeight || !fineTiles.size || state.step)return coarseAt(x,north);
    const fx=Math.max(0,Math.min((nx-1)*2-1e-8,(x+w/2)*2/dx));
    const fy=Math.max(0,Math.min((ny-1)*2-1e-8,(h/2-north)*2/dz));
    const tile=tiles[Math.floor(fy/(tileCells*2))*tileCols+Math.floor(fx/(tileCells*2))];
    if(!tile.fine)return coarseAt(x,north);
    const i=Math.floor(fx),j=Math.floor(fy),u=fx-i,v=fy-j;
    const a=fineHeight(tile,i,j),d=fineHeight(tile,i+1,j+1);
    return u>v?a*(1-u)+fineHeight(tile,i+1,j)*(u-v)+d*v:a*(1-v)+fineHeight(tile,i,j+1)*(v-u)+d*u;
  }
  function closeAt(x,north){
    if(!closeActive.size || state.step)return null;
    const gx=Math.min((nx-1)*10-1e-7,Math.max(0,(x+w/2)*10/dx));
    const gy=Math.min((ny-1)*10-1e-7,Math.max(0,(h/2-north)*10/dz));
    const col=Math.floor(gx/closeCells),row=Math.floor(gy/closeCells);
    const item=closeActive.get(col+'_'+row);
    if(!item)return null;
    return {item,x:gx-col*closeCells,y:gy-row*closeCells};
  }
  function terrainSpacingAt(x,north){
    if(closeAt(x,north))return 5;
    const cx=Math.min(nx-1-1e-7,Math.max(0,(x+w/2)/dx)),cy=Math.min(ny-1-1e-7,Math.max(0,(h/2-north)/dz));
    return !state.step && tiles[Math.floor(cy/tileCells)*tileCols+Math.floor(cx/tileCells)]?.fine?25:50;
  }
  function groundAt(x,north){
    const hit=closeAt(x,north);
    if(!hit)return mediumAt(x,north);
    const {item}=hit, i=Math.floor(hit.x), j=Math.floor(hit.y),u=hit.x-i,v=hit.y-j;
    const n=item.cols,arr=item.elev,k=j*n+i,a=arr[k],d=arr[k+n+1];
    return u>v?a*(1-u)+arr[k+1]*(u-v)+d*v:a*(1-v)+arr[k+n]*(v-u)+d*u;
  }
  function selectClose(){
    closeOrder.clear();
    if(!closeSpec || state.step || !window.DecompressionStream || orbit.span/mmPerMetre>14000)return;
    const requests=[];
    const box=new THREE.Box3(),mid=new THREE.Vector3();
    for(const tile of tileOrder){
      for(let j=tile.top;j<tile.bottom;j+=splitCells)for(let i=tile.left;i<tile.right;i+=splitCells){
        const key=i/splitCells+'_'+j/splitCells;
        if(!closeSpec.tiles[key] || closeFailed.has(key))continue;
        const right=Math.min(tile.right,i+splitCells),bottom=Math.min(tile.bottom,j+splitCells);
        // Use the actual 50m height range locally to reject offscreen ground in oblique close views.
        let min=Infinity,max=0;
        for(let y=j;y<=bottom;y+=2)for(let x=i;x<=right;x+=2){
          const z=elevation[y*nx+x]*state.mult;min=Math.min(min,z);max=Math.max(max,z);
        }
        box.min.set(i*dx-w/2,min-1,j*dz-h/2);box.max.set(right*dx-w/2,max+1,bottom*dz-h/2);
        if(!frustum.intersectsBox(box))continue;
        box.getCenter(mid);mid.project(camera);
        requests.push({key,tile,i,j,right,bottom,distance:mid.x*mid.x+mid.y*mid.y});
      }
    }
    requests.sort((a,b)=>a.distance-b.distance);
    const limit=matchMedia('(pointer:coarse)').matches?20:42;
    for(const r of requests.slice(0,limit))closeOrder.set(r.key,r);
  }
  function syncUnderlay(tile){
    if(!tile.fine)return;
    const mesh=tile.fine,geo=mesh.geometry,regions=mesh.userData.regions;
    if(!regions?.length)return;
    const covered=regions.some(r=>closeActive.has(r.key));
    if(!covered){mesh.material=material;mesh.visible=true;return;}
    geo.clearGroups();
    for(const r of regions)if(!closeActive.has(r.key) && r.count)geo.addGroup(r.start,r.count,0);
    mesh.material=[material];mesh.visible=geo.groups.length>0;
  }
  function smoothWeight(dist,span){
    const a=Math.max(0,Math.min(1,dist/span));return a*a*(3-2*a);
  }
  function blendTile(key){
    const entry=closeActive.get(key);if(!entry)return;
    const [cx,cy]=key.split('_').map(Number);
    const neighbours=[[cx-1,cy],[cx+1,cy],[cx,cy-1],[cx,cy+1]].map(([x,y])=>closeActive.get(x+'_'+y));
    const {cols,rows,mesh,elev,rawElev,mediumEdge}=entry;
    const pos=mesh.geometry.attributes.position,weights=mesh.geometry.attributes.lodBlend;
    const same=n=>n?.texture && n.photoClass===entry.photoClass;
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const k=y*cols+x,dx0=x,dx1=cols-1-x,dy0=y,dy1=rows-1-y;
      const edge=Math.min(neighbours[0]?1000:dx0,neighbours[1]?1000:dx1,neighbours[2]?1000:dy0,neighbours[3]?1000:dy1);
      const photoEdge=Math.min(same(neighbours[0])?1000:dx0,same(neighbours[1])?1000:dx1,
        same(neighbours[2])?1000:dy0,same(neighbours[3])?1000:dy1);
      weights.setXY(k,smoothWeight(edge,28),entry.texture?smoothWeight(photoEdge,20):1);
      const blend=smoothWeight(edge,5);
      const value=blend===1?rawElev[k]:rawElev[k]*blend+mediumEdge[k]*(1-blend);
      elev[k]=value;pos.setY(k,value);
    }
    weights.needsUpdate=true;pos.needsUpdate=true;mesh.geometry.computeBoundingSphere();
  }
  function tileNeighbours(key){
    const [x,y]=key.split('_').map(Number);
    for(const [c,r] of [[x,y],[x-1,y],[x+1,y],[x,y+1],[x,y-1]])blendTile(c+'_'+r);
  }
  function dropClose(key,entry){
    land.remove(entry.mesh);entry.mesh.geometry.dispose();
    if(entry.texture){entry.texture.dispose();entry.mesh.material.dispose();closePhotos--;}
    closeActive.delete(key);syncUnderlay(entry.tile);tileNeighbours(key);
  }
  async function closeMesh(spec){
    const {key,tile,i,j,right,bottom}=spec;
    const cols=(right-i)*10+1,rows=(bottom-j)*10+1,stride=cols+2;
    let compressed;
    if(D.networkAssets){
      const response=await fetch(closeSpec.tiles[key]);
      if(!response.ok)throw Error('近景地形暂时不可用');
      compressed=response.body;
    }else compressed=new Blob([toBytes(closeSpec.tiles[key])]).stream();
    const stream=compressed.pipeThrough(new DecompressionStream('deflate'));
    const raw=new Int16Array(await new Response(stream).arrayBuffer());
    if(raw.length!==stride*(rows+2))throw Error('5米瓦片尺寸不符');
    if(!closeOrder.has(key) || !tile.fine || lowMemoryMode)return;
    for(let row=0;row<rows+2;row++)for(let c=1;c<stride;c++)raw[row*stride+c]+=raw[row*stride+c-1];
    const pos=new Float32Array(cols*rows*3),norm=new Float32Array(cols*rows*3),uv=new Float32Array(cols*rows*2);
    const elev=new Float32Array(cols*rows),indices=new Uint16Array((cols-1)*(rows-1)*6);
    const rawElev=new Float32Array(cols*rows), mediumEdge=new Float32Array(cols*rows);
    const out={tile,cols,rows,elev,rawElev,mediumEdge,mesh:null,texture:null,photoClass:highPhotoKeys.has(key)?2:8};
    const photo=closeSpec.photos?.[key];
    const mm=mmPerMetre,cell=5*mm, x0=i*dx-w/2,z0=j*dz-h/2;
    function heightAt(c,r){
      const ref=raw[(r+1)*stride+c+1];
      return ref===-32768?mediumAt(x0+c*cell,-z0-r*cell):Math.abs(ref<0?ref+1:ref)*mm;
    }
    let n=0;
    for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
      const k=r*cols+c,q=(r+1)*stride+c+1, x=x0+c*cell,z=z0+r*cell;
      const base=heightAt(c,r),edge=Math.min(c,r,cols-1-c,rows-1-r);
      // A five-node collar joins any independently loaded tile to the 25m triangulation.
      // The outer row lies on that exact mesh, making each transition watertight.
      const blend=Math.min(1,edge/5);
      const y=blend===1?base:blend*base+(1-blend)*mediumAt(x,-z);
      rawElev[k]=base;if(edge<5)mediumEdge[k]=mediumAt(x,-z);
      elev[k]=y;pos[k*3]=x;pos[k*3+1]=y;pos[k*3+2]=z;
      uv[k*2]=photo?c/(cols-1):x/w+.5;uv[k*2+1]=photo?1-r/(rows-1):.5-z/h;
      // Horn derivatives reduce integer-elevation banding while retaining measured 5m ridges.
      let sx=0,sz=0,wx=0,wz=0;
      if(raw[q]>=0 || raw[q]===-32768){
        for(let d=-1;d<=1;d++){
          const weight=d===0?2:1;
          const l=q+d*stride-1,rr=q+d*stride+1,nn=q+d-stride,ss=q+d+stride;
          if((raw[l]>=0 && raw[rr]>=0) || (raw[l]===-32768 && raw[rr]===-32768)){
            sx+=weight*(heightAt(c+1,r+d)-heightAt(c-1,r+d));wx+=weight;
          }
          if((raw[nn]>=0 && raw[ss]>=0) || (raw[nn]===-32768 && raw[ss]===-32768)){
            sz+=weight*(heightAt(c+d,r+1)-heightAt(c+d,r-1));wz+=weight;
          }
        }
      }
      sx=wx?-sx/(2*cell*wx):0;sz=wz?-sz/(2*cell*wz):0;
      const inv=1/Math.hypot(sx,1,sz);norm[k*3]=sx*inv;norm[k*3+1]=inv;norm[k*3+2]=sz*inv;
      if(c && r){
        const a=k-cols-1,b=k-cols,d=k,cc=k-1;
        if(elev[a]||elev[cc]||y){indices[n++]=a;indices[n++]=cc;indices[n++]=d;}
        if(elev[a]||elev[b]||y){indices[n++]=a;indices[n++]=d;indices[n++]=b;}
      }
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
    geo.setAttribute('normal',new THREE.BufferAttribute(norm,3));
    geo.setAttribute('lodBlend',new THREE.BufferAttribute(new Float32Array(cols*rows*2),2));
    geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));geo.setIndex(new THREE.BufferAttribute(indices.subarray(0,n),1));
    let mat=closeMaterial;
    if(photo){
      let tex=null;
      try{tex=await detailTexture(photo,true);}catch{
        if(!detailNotes.includes('部分近景航摄未能载入，已采用基础地表配色'))detailNotes.push('部分近景航摄未能载入，已采用基础地表配色');
      }
      if(!closeOrder.has(key) || !tile.fine || lowMemoryMode){tex?.dispose();geo.dispose();return;}
      if(tex){
        out.texture=tex;mat=closeMaterial.clone();nearShader(mat);mat.map=state.mono?null:tex;closePhotos++;
      }else{
        for(let k=0;k<elev.length;k++){uv[2*k]=pos[3*k]/w+.5;uv[2*k+1]=.5-pos[3*k+2]/h;}
      }
    }
    const mesh=out.mesh=new THREE.Mesh(geo,mat);
    mesh.castShadow=mesh.receiveShadow=true;closeActive.set(key,out);land.add(mesh);
    syncUnderlay(tile);tileNeighbours(key);closeChanged=true;
  }
  function updateClose(selection){
    if(!closeSpec)return;
    if(selection!==closeSignature){closeSignature=selection;selectClose();}
    for(const [key,entry] of closeActive)if(!closeOrder.has(key) || !entry.tile.fine){
      dropClose(key,entry);closeChanged=true;
    }
    for(const [key,req] of closeOrder){
      if(closePending.size>=2)break;
      if(closeActive.has(key) || closePending.has(key) || closeFailed.has(key) || !req.tile.fine)continue;
      closePending.add(key);
      closeMesh(req).catch(()=>{closeFailed.add(key);closeOrder.delete(key);if(!detailNotes.includes('部分5米瓦片未能载入'))detailNotes.push('部分5米瓦片未能载入');})
        .finally(()=>{closePending.delete(key);invalidate();});
    }
    // The general colour map can include full-frame LandsD imagery even before local meshes are visible.
    syncAerialCredit();
    if(closePending.size || closeActive.size<closeOrder.size)waitingTiles=true;
  }
  const frustum=new THREE.Frustum(), viewProjection=new THREE.Matrix4();
  const nearest=new THREE.Vector3();
  let lastSelection='';
  function updateTiles() {
    if(!detailHeight || lowMemoryMode)return;
    const selection=[orbit.x,orbit.y,orbit.z,orbit.yaw,orbit.pitch,orbit.span,width,height,state.step,state.mult,camera.zoom].join('/');
    if(selection!==lastSelection){
      lastSelection=selection;
      tileOrder=[];
      if(!state.step && orbit.span/fullSpan()<.64){
        camera.updateMatrixWorld();
        frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
        for(const tile of tiles)if(frustum.intersectsBox(tile.bounds)){
          tile.bounds.getCenter(nearest);
          tile.distance=Math.hypot(orbit.x-nearest.x,orbit.z-nearest.z);
          tileOrder.push(tile);
        }
        tileOrder.sort((a,b)=>a.distance-b.distance);
        tileOrder.length=Math.min(tileOrder.length,maxFineTiles);
      }
    }
    const wanted=new Set(tileOrder);
    let changed=false;
    for(const tile of fineTiles)if(!wanted.has(tile)){
      land.remove(tile.fine);tile.fine.geometry.dispose();tile.fine=null;tile.low.visible=true;
      fineTiles.delete(tile);changed=true;
    }
    const deadline=performance.now()+7;
    for(const tile of tileOrder)if(!tile.fine){
      tile.fine=patchMesh(tile,true);tile.low.visible=false;land.add(tile.fine);fineTiles.add(tile);changed=true;
      if(performance.now()>=deadline)break;
    }
    waitingTiles=fineTiles.size<tileOrder.length;
    updateClose(selection);
    if(changed || closeChanged){updateCity();trailLayer?.surfaceChanged();renderer.shadowMap.needsUpdate=true;closeChanged=false;}
    if(changed && !waitingTiles)renderer.shadowMap.needsUpdate=true;
    if(waitingTiles)invalidate();
  }
  // The outside cut of the frame is visible where the relief reaches an edge.
  const rimMat = new THREE.MeshStandardMaterial({color:0xa1a694,roughness:.96,side:THREE.DoubleSide});
  let rim=null, terrace=null;
  function surfaceLevel(baseHeight) {
    const value=baseHeight*state.mult;
    return state.step ? Math.floor(value/state.step+1e-7)*state.step : value;
  }
  function makeRim() {
    if(rim){scene.remove(rim);rim.geometry.dispose();}
    const p=[];
    function add(a,b) {
      const v1=surfaceLevel(elevation[a]),v2=surfaceLevel(elevation[b]);
      if(v1<=0 && v2<=0) return;
      const ax=(a%nx)*dx-w/2,az=Math.floor(a/nx)*dz-h/2, bx=(b%nx)*dx-w/2,bz=Math.floor(b/nx)*dz-h/2;
      const point=t=>[ax+(bx-ax)*t,az+(bz-az)*t];
      function quad(t0,t1,y1,y2){
        const [x0,z0]=point(t0),[x1,z1]=point(t1);
        p.push(x0,y1,z0,x1,y2,z1,x1,-.025,z1,x0,y1,z0,x1,-.025,z1,x0,-.025,z0);
      }
      if(!state.step || v1===v2){quad(0,1,v1,v2);return;}
      const h0=elevation[a]*state.mult,h1=elevation[b]*state.mult;
      const cuts=[0,1];
      for(let n=Math.floor(Math.min(h0,h1)/state.step)+1;n<=Math.floor(Math.max(h0,h1)/state.step);n++) {
        const t=(n*state.step-h0)/(h1-h0);
        if(t>0 && t<1) cuts.push(t);
      }
      cuts.sort((a,b)=>a-b);
      for(let i=1;i<cuts.length;i++){
        const y=Math.floor((h0+(h1-h0)*(cuts[i-1]+cuts[i])/2)/state.step)*state.step;
        if(y>0) quad(cuts[i-1],cuts[i],y,y);
      }
    }
    for(let i=0;i<nx-1;i++){add(i,i+1);add((ny-1)*nx+i,(ny-1)*nx+i+1);}
    for(let j=0;j<ny-1;j++){add(j*nx,(j+1)*nx);add(j*nx+nx-1,(j+1)*nx+nx-1);}
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(p,3));geo.computeVertexNormals();
    rim=new THREE.Mesh(geo,rimMat);scene.add(rim);
  }

  // All buildings share one buffer and one draw call. Heights are above local ground.
  const cityGeometry = new THREE.BufferGeometry();
  const cityPositions=[],cityColours=[],cityY=[],cityNodes=[],cityRoofs=[];
  const cityMaterial = new THREE.MeshStandardMaterial({color:0xffffff,roughness:.87,vertexColors:true,side:THREE.DoubleSide});
  const footprintColor = new THREE.Color();
  for(const item of (D.landmarks||[])){
    const type=String(item.kind||'').toLowerCase();
    footprintColor.setHex(/runway|跑道/.test(type)?0x89928f:/airport|机场/.test(type)?0xb0b6b1:0xb1b4ae);
    for(let pi=0;pi<(item.polys||[]).length;pi++){
      const ring=raw=>(raw||[]).map(p=>new THREE.Vector2(p[0],p[1]));
      const outline=ring(item.polys[pi]);
      if(outline.length<3) continue;
      const holes=pi===0?(item.holes||[]).map(r=>ring(r)).filter(r=>r.length>=3):[];
      const faces=THREE.ShapeUtils.triangulateShape(outline,holes);
      const all=outline.concat(...holes);
      const startNode=cityNodes.length, roofIndex=cityRoofs.length;
      cityNodes.push(...all);
      cityRoofs.push({start:startNode,end:cityNodes.length});
      const height=Math.max(0,Number(item.height)||0)*mmPerMetre;
      const symbol=/runway|跑道/.test(type)||height<.05;
      function put(i,roof){
        const p=all[i];
        cityPositions.push(p.x,0,-p.y);
        cityColours.push(footprintColor.r,footprintColor.g,footprintColor.b);
        cityY.push(startNode+i,roof&&!symbol?roofIndex:-1,roof?height+.045:-.065,roof?1:0);
      }
      for(const face of faces) for(const i of face)put(i,true);
      if(symbol) continue;
      let start=0;
      for(const contour of [outline,...holes]){
        for(let k=0;k<contour.length;k++){
          const a=start+k,b=start+(k+1)%contour.length;
          put(a,true);put(b,false);put(b,true);put(a,true);put(a,false);put(b,false);
        }
        start+=contour.length;
      }
    }
  }
  const cityCoordinates=new THREE.Float32BufferAttribute(cityPositions,3);
  cityGeometry.setAttribute('position',cityCoordinates);
  cityGeometry.setAttribute('color',new THREE.Float32BufferAttribute(cityColours,3));
  const cityMesh=new THREE.Mesh(cityGeometry,cityMaterial);
  cityMesh.castShadow=cityMesh.receiveShadow=true;
  scene.add(cityMesh);
  function updateCity(){
    const heights=cityNodes.map(p=>groundAt(p.x,p.y));
    const roofs=cityRoofs.map(({start,end})=>{
      let sum=0;for(let i=start;i<end;i++)sum+=heights[i];
      return surfaceLevel(sum/(end-start));
    });
    for(let i=0;i<cityCoordinates.count;i++){
      const local=surfaceLevel(heights[cityY[i*4]]), roofIndex=cityY[i*4+1];
      const reference=roofIndex<0?local:roofs[roofIndex], offset=cityY[i*4+2];
      cityCoordinates.setY(i,cityY[i*4+3]?Math.max(local+.045,reference+offset):local+offset);
    }
    cityCoordinates.needsUpdate=true;
    cityGeometry.computeVertexNormals();cityGeometry.computeBoundingSphere();
  }

  // Split triangles at exact model-height intervals, retaining horizontal tops and vertical risers.
  // This worker owns the transient buffers so dragging the camera remains responsive.
  function terraceWorker(){
    self.onmessage=({data:q})=>{
      const {nx,ny,w,h,scale,step}=q, heights=new Float32Array(q.values);
      let positions=new Float32Array(1<<20), used=0;
      const dx=w/(nx-1),dz=h/(ny-1);
      function write(p,height){
        if(used+3>positions.length){const next=new Float32Array(positions.length*2);next.set(positions);positions=next;}
        positions[used++]=p[0];positions[used++]=height;positions[used++]=p[1];
      }
      function clip(input,z,above){
        const out=[];
        for(let i=0;i<input.length;i++){
          const a=input[i],b=input[(i+1)%input.length],ia=above?a[2]>=z:a[2]<=z,ib=above?b[2]>=z:b[2]<=z;
          if(ia)out.push(a);
          if(ia!==ib){const t=(z-a[2])/(b[2]-a[2]);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,z]);}
        }
        return out;
      }
      function tri(a,b,c){
        const min=Math.min(a[2],b[2],c[2]),max=Math.max(a[2],b[2],c[2]);
        const lo=Math.floor(min/step),hi=Math.floor(max/step);
        if(!hi)return;
        if(lo===hi){const y=lo*step;write(a,y);write(b,y);write(c,y);return;}
        const verts=[a,b,c];
        for(let level=Math.max(1,lo);level<=hi;level++){
          const y=level*step,upper=clip(verts,y,true);
          const top=level===hi?upper:clip(upper,y+step,false);
          for(let i=1;i<top.length-1;i++){write(top[0],y);write(top[i],y);write(top[i+1],y);}
          if(y<=min)continue;
          for(let i=0;i<upper.length;i++){
            const p=upper[i],r=upper[(i+1)%upper.length];
            if(p[2]!==y||r[2]!==y||(p[0]===r[0]&&p[1]===r[1]))continue;
            write(r,y);write(p,y);write(p,y-step);write(r,y);write(p,y-step);write(r,y-step);
            break;
          }
        }
      }
      for(let j=0;j<ny-1;j++)for(let i=0;i<nx-1;i++){
        const idx=j*nx+i,v0=heights[idx]*scale,v1=heights[idx+1]*scale,v2=heights[idx+nx]*scale,v3=heights[idx+nx+1]*scale;
        if(Math.max(v0,v1,v2,v3)<step)continue;
        const x=i*dx-w/2,z=j*dz-h/2;
        const a=[x,z,v0],b=[x+dx,z,v1],c=[x,z+dz,v2],d=[x+dx,z+dz,v3];
        tri(a,c,d);tri(a,d,b);
      }
      const pos=positions.slice(0,used),uv=new Float32Array(used/3*2),normal=new Int8Array(used);
      for(let i=0,k=0;i<used;i+=9){
        const ax=pos[i+3]-pos[i],ay=pos[i+4]-pos[i+1],az=pos[i+5]-pos[i+2];
        const bx=pos[i+6]-pos[i],by=pos[i+7]-pos[i+1],bz=pos[i+8]-pos[i+2];
        const x=ay*bz-az*by,y=az*bx-ax*bz,z=ax*by-ay*bx,m=127/(Math.hypot(x,y,z)||1);
        for(let j=i;j<i+9;j+=3){
          normal[j]=Math.round(x*m);normal[j+1]=Math.round(y*m);normal[j+2]=Math.round(z*m);
          uv[k++]=pos[j]/w+.5;uv[k++]=.5-pos[j+2]/h;
        }
      }
      self.postMessage({pos:pos.buffer,uv:uv.buffer,normal:normal.buffer},[pos.buffer,uv.buffer,normal.buffer]);
    };
  }
  const workerURL=URL.createObjectURL(new Blob(['('+terraceWorker.toString()+')()'],{type:'text/javascript'}));
  let worker=null,texture=null,textureReady=false;
  function rebuild(){
    if(worker){worker.terminate();worker=null;}
    if(terrace){scene.remove(terrace);terrace.geometry.dispose();terrace=null;}
    land.visible=true;land.scale.y=state.mult;sheet.scale.y=state.mult;
    if(detailSpec)materialState();
    makeRim();updateCity();trailLayer?.surfaceChanged();
    renderer.shadowMap.needsUpdate=true;
    if(!state.step){message(textureReady?'':'正在载入地形…');invalidate();return;}
    message('正在生成等高台阶…');
    worker=new Worker(workerURL);
    worker.onmessage=({data})=>{
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(data.pos),3));
      geometry.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(data.uv),2));
      geometry.setAttribute('normal',new THREE.BufferAttribute(new Int8Array(data.normal),3,true));
      terrace=new THREE.Mesh(geometry,terraceMaterial);
      terrace.castShadow=terrace.receiveShadow=true;
      scene.add(terrace);land.visible=false;trailLayer?.surfaceChanged();
      worker.terminate();worker=null;
      renderer.shadowMap.needsUpdate=true;message(textureReady?'':'正在载入地形…');invalidate();
    };
    worker.onerror=()=>{
      worker.terminate();worker=null;state.step=0;syncControls();rebuild();
      message('浏览器无法生成台阶，已恢复连续地形。');
    };
    const values=elevation.slice().buffer;
    worker.postMessage({nx,ny,w,h,scale:state.mult,step:state.step,values},[values]);
    invalidate();
  }

  function materialState(){
    for(const m of [material,terraceMaterial]){
      const continuous=detailSpec && !state.step && m===material;
      const map=state.mono?null:continuous?(detailColour||texture):texture;
      const normal=continuous?detailNormal:null;
      if(m.normalMap!==normal){
        m.normalMapType=THREE.ObjectSpaceNormalMap;
        m.normalMap=normal;m.needsUpdate=true;
      }
      if(m.map!==map){m.map=map;m.needsUpdate=true;}
      m.color.setHex(state.mono?0xc1c4bb:0xffffff);
    }
    syncAerialCredit();
    closeMaterial.normalMap=detailNormal;closeMaterial.map=state.mono?null:(detailColour||texture);closeMaterial.color.copy(material.color);closeMaterial.needsUpdate=true;
    for(const entry of closeActive.values())if(entry.texture){
      const m=entry.mesh.material;m.color.copy(material.color);m.map=state.mono?null:entry.texture;m.needsUpdate=true;
    }
    baseMaterial.color.setHex(state.mono?0xb0b3a9:0xb7bdad);
    rimMat.color.setHex(state.mono?0xb5b8ad:0xa1a694);
    cityMaterial.vertexColors=!state.mono;
    cityMaterial.color.setHex(state.mono?0xb5b8af:0xffffff);
    cityMaterial.needsUpdate=true;
    cityMesh.visible=state.city;
    renderer.shadowMap.needsUpdate=true;
    invalidate();
  }

  // Preset targets are easting/northing metres in the Hong Kong 1980 Grid.
  const views={
    all:{yaw:-.26,pitch:Math.PI/4},
    top:{yaw:0,pitch:Math.PI/2},
    ridge:{xy:[830875,830125],width:157,yaw:-.43,pitch:.63},
    lantau:{xy:[810305,812491],width:176,yaw:-.20,pitch:.71},
    harbour:{xy:[835147,817010],width:112,yaw:.05,pitch:.71},
    saikung:{xy:[855434,828538],width:173,yaw:.33,pitch:.83},
    ...D.viewOverrides
  };
  const modelX=e=>(e-(frame[0]+frame[2])/2)*mmPerMetre;
  const modelZ=n=>((frame[1]+frame[3])/2-n)*mmPerMetre;
  const orbit={x:0,y:0,z:0,yaw:views.all.yaw,pitch:views.all.pitch,span:h};
  let animation=null,raf=0;
  let width=1,height=1;
  function fullSpan(key='all'){
    const {yaw,pitch}=views[key];
    const projectedWidth=Math.abs(Math.cos(yaw))*w+Math.abs(Math.sin(yaw))*h;
    const depth=Math.abs(Math.cos(yaw))*h+Math.abs(Math.sin(yaw))*w;
    return 1.085*Math.max(projectedWidth*height/width, depth*Math.sin(pitch)+24*Math.cos(pitch));
  }
  function viewGoal(key){
    const v=views[key];
    if(!v.xy)return {x:0,y:3,z:0,span:fullSpan(key),yaw:v.yaw,pitch:v.pitch};
    const x=modelX(v.xy[0]),z=modelZ(v.xy[1]);
    return {x,y:coarseAt(x,-z)*1.7,z,span:Math.max(v.width*.65,v.width*height/width),yaw:v.yaw,pitch:v.pitch};
  }
  function zoomTo(value){
    orbit.span=Math.max(closeSpec?2.5:12,Math.min(value,Math.max(1200,fullSpan()*1.65)));
  }
  function updateCamera(){
    const aspect=width/height,edge=orbit.span/2;
    const cs=Math.cos(orbit.pitch),sa=Math.sin(orbit.yaw),ca=Math.cos(orbit.yaw);
    camera.left=-edge*aspect;camera.right=edge*aspect;camera.top=edge;camera.bottom=-edge;
    camera.position.set(orbit.x+1200*cs*sa,orbit.y+1200*Math.sin(orbit.pitch),orbit.z+1200*cs*ca);
    camera.lookAt(orbit.x,orbit.y,orbit.z);camera.updateProjectionMatrix();
    const targetMetres=Math.max(1,80*orbit.span/height/mmPerMetre);
    const decade=10**Math.floor(Math.log10(targetMetres));
    const metres=[1,2,5].reduce((last,n)=>n*decade<=targetMetres?n:last,1)*decade;
    $('scale-label').textContent=metres>=1000?(metres/1000)+' km':metres+' m';
    $('scale-rule').style.width=metres*mmPerMetre*height/orbit.span+'px';
    $('compass').style.transform='rotate('+Math.atan2(sa,ca*Math.sin(orbit.pitch))+'rad)';
  }
  function draw(now){
    raf=0;
    if(animation){
      const t=Math.min(1,(now-animation.time)/310),f=1-(1-t)**3;
      for(const k of Object.keys(orbit))orbit[k]=animation.start[k]+(animation.goal[k]-animation.start[k])*f;
      if(t===1)animation=null;
    }
    if(contextGone)return;
    if(detailDeferred && orbit.span<fullSpan()*.8){
      detailDeferred=false;detailLoading=true;loadDetail();
    }
    updateCamera();updateTiles();trailLayer?.frame();renderer.render(scene,camera);
    window.hkPhotos?.frame();
    $('png').disabled=!textureReady || !!worker || detailLoading || waitingTiles || !!animation;
    if(animation)invalidate();
  }
  function invalidate(){if(!raf)raf=requestAnimationFrame(draw);}
  function lens(key,animated=true){
    if(!views[key])return;
    state.view=key;
    const goal=viewGoal(key);
    goal.yaw=orbit.yaw+Math.atan2(Math.sin(goal.yaw-orbit.yaw),Math.cos(goal.yaw-orbit.yaw));
    animation=null;
    if(animated&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
      animation={start:{...orbit},goal,time:performance.now()};
    }else Object.assign(orbit,goal);
    syncControls();invalidate();
  }
  function customView(){
    animation=null;
    if(state.view!=='custom'){
      state.view='custom';
      for(const el of $('views').querySelectorAll('button'))el.setAttribute('aria-pressed','false');
    }
  }
  function definitionCaption(){
    if(!detailSpec || !$('definition-caption'))return;
    const pixels=renderer.domElement;
    const limit=renderRatio+1e-4<state.definition?' · 已按设备上限调整':'';
    $('definition-caption').textContent='画布 '+pixels.width+' × '+pixels.height+' 像素'+limit+
      (detailNotes.length?'。'+detailNotes.join('。'):'');
  }
  function sizeCanvas(){
    if(detailSpec){
      const maxPixels=matchMedia('(pointer:coarse)').matches?8000000:16000000;
      renderRatio=Math.min(state.definition, lowMemoryMode?1:Infinity, maxViewport[0]/width, maxViewport[1]/height,
        maxSurface/width, maxSurface/height, Math.sqrt(maxPixels/(width*height)));
      renderer.setPixelRatio(renderRatio);
    }
    renderer.setSize(width,height,false);
    definitionCaption();
  }
  function resize(){
    const newW=Math.max(1,viewport.clientWidth),newH=Math.max(1,viewport.clientHeight);
    if(newW===width && newH===height)return;
    width=newW;height=newH; sizeCanvas();
    if(views[state.view])lens(state.view,false);
    invalidate();
  }

  function scaleZoom(factor){customView();zoomTo(orbit.span*factor);invalidate();}
  function pan(px,py){
    const scale=orbit.span/height;
    const ca=Math.cos(orbit.yaw),sa=Math.sin(orbit.yaw),pitch=Math.max(.13,Math.sin(orbit.pitch));
    orbit.x=Math.max(-w*.6,Math.min(w*.6,orbit.x-scale*(px*ca+py*sa/pitch)));
    orbit.z=Math.max(-h*.6,Math.min(h*.6,orbit.z+scale*(px*sa-py*ca/pitch)));
  }
  const pointers=new Map();
  let pinch=null;
  function pinchInfo(){
    const [a,b]=Array.from(pointers.values());
    return {angle:Math.atan2(b.y-a.y,b.x-a.x),x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  viewport.addEventListener('contextmenu',e=>e.preventDefault());
  viewport.addEventListener('pointerdown',e=>{
    if(e.button>2)return;
    viewport.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===1||e.button===2});
    if(pointers.size===2)pinch=pinchInfo();
  });
  viewport.addEventListener('pointermove',e=>{
    const prev=pointers.get(e.pointerId);
    if(!prev)return;
    const moveX=e.clientX-prev.x,moveY=e.clientY-prev.y;
    if(!moveX&&!moveY)return;
    customView();pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,pan:prev.pan});
    if(pointers.size===2){
      const next=pinchInfo();
      if(pinch){
        orbit.yaw+=Math.atan2(Math.sin(next.angle-pinch.angle),Math.cos(next.angle-pinch.angle));
        zoomTo(orbit.span*pinch.d/next.d);
        pan(next.x-pinch.x,next.y-pinch.y);
      }
      pinch=next;
    }else if(pointers.size===1){
      if(prev.pan||e.shiftKey)pan(moveX,moveY);
      else{orbit.yaw-=moveX*.006;orbit.pitch=Math.max(.16,Math.min(1.566,orbit.pitch+moveY*.005));}
    }
    invalidate();
  });
  function release(e){pointers.delete(e.pointerId);pinch=pointers.size===2?pinchInfo():null;}
  for(const name of ['pointerup','pointercancel','lostpointercapture'])viewport.addEventListener(name,release);
  viewport.addEventListener('wheel',e=>{
    e.preventDefault();
    const delta=e.deltaY*(e.deltaMode===1?12:e.deltaMode===2?height:1);
    scaleZoom(Math.exp(Math.max(-.5,Math.min(.5,delta*.0014))));
  },{passive:false});
  viewport.addEventListener('dblclick',()=>lens('all'));
  viewport.addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','=','-','Home'].includes(e.key))return;
    e.preventDefault();
    if(e.key==='Home'){lens('all');return;}
    if(['+','=','-'].includes(e.key)){scaleZoom(e.key==='-'?1.2:1/1.2);return;}
    customView();pan(e.key==='ArrowLeft'?24:e.key==='ArrowRight'?-24:0,e.key==='ArrowUp'?24:e.key==='ArrowDown'?-24:0);invalidate();
  });
  $('plus').onclick=()=>scaleZoom(1/1.28);$('minus').onclick=()=>scaleZoom(1.28);
  $('north').onclick=()=>{customView();orbit.yaw=0;invalidate();};
  for(const button of $('views').querySelectorAll('button'))button.onclick=()=>lens(button.dataset.view);
  if($('definition'))for(const b of $('definition').querySelectorAll('button[data-value]')){
    b.onclick=()=>{
      state.definition=Number(b.dataset.value);
      syncControls();sizeCanvas();invalidate();
    };
  }
  function syncControls(){
    if($('definition'))for(const b of $('definition').querySelectorAll('button[data-value]'))
      b.setAttribute('aria-pressed',String(Number(b.dataset.value)===state.definition));
    for(const [id,field] of [['mult','mult'],['terraces','step']]){
      const el=$(id), value=state[field];
      if(el.type==='range'){
        const text=id==='mult'?(value===1?'1× · 真实高度':value+'×'):(value===0?'连续':value+' mm');
        el.value=value; el.setAttribute('aria-valuetext',text); $(id+'-out').value=text;
      }else for(const button of el.querySelectorAll('button')){
        button.setAttribute('aria-pressed',String(Number(button.dataset.value)===value));
      }
    }
    $('height-caption').textContent='每 100 米高差，模型起伏 '+(100*mmPerMetre*state.mult).toFixed(2)+' 毫米。';
    for(const el of $('views').querySelectorAll('button'))el.setAttribute('aria-pressed',String(el.dataset.view===state.view));
    $('city').checked=state.city;$('mono').checked=state.mono;
  }
  let rebuildTimer;
  for(const [id,field] of [['mult','mult'],['terraces','step']]){
    const el=$(id);
    if(el.type==='range'){
      el.oninput=()=>{
        state[field]=el.valueAsNumber;
        syncControls();
        clearTimeout(rebuildTimer);
        rebuildTimer=setTimeout(rebuild,100);
      };
      el.onchange=()=>{clearTimeout(rebuildTimer);state[field]=el.valueAsNumber;syncControls();rebuild();};
    }else for(const button of el.querySelectorAll('button')){
      button.onclick=()=>{state[field]=Number(button.dataset.value);syncControls();rebuild();};
    }
  }
  $('mono').onchange=e=>{state.mono=e.target.checked;materialState();};
  $('city').onchange=e=>{state.city=e.target.checked;materialState();};
  $('ratio-out').textContent='1 ∶ '+Math.round(1000/mmPerMetre).toLocaleString('en-US');
  $('size-out').textContent=w+' × '+h+' mm';
  const precision=document.createElement('p');
  precision.textContent=(detailSpec?'连续地形远景使用 50 米格网，近景按需载入 25 米格网，并以约 14 米的实测地形法线表现细部光照。台阶模型使用 50 米格网。':
      '显示格网约 '+Math.round(dx/mmPerMetre)+' 米。')+'地形倍率仅改变地表起伏，地标相对地面的高度另行计算。';
  if(closeSpec)precision.textContent='连续地形以 50 米、25 米格网显示，拉近后按视野读取香港地政总署原始 5 米测量点，局部光照同样从 5 米高程计算。香港境外及原始缺测位置沿用较粗高程。台阶使用 50 米格网。';
  $('source-body').appendChild(precision);
  if(aerialInfo){
    const para=document.createElement('p');
    para.append(document.createTextNode('© 香港特别行政区政府地政总署航空照片 · 空间数据共享平台 CSDI。近景保留绿色地表配色，细部明暗取自航摄。 '));
    for(const [label,url] of [['影像资料',aerialInfo.source||'https://portal.csdi.gov.hk/csdi-webpage/apidoc/ImageryMapAPI'],
      ['使用条款',aerialInfo.terms||'https://portal.csdi.gov.hk/csdi-webpage/doc/TNC']]){
      const link=document.createElement('a');link.textContent=label;link.href=url;link.target='_blank';link.rel='noopener noreferrer';
      para.append(link,document.createTextNode(' '));
    }
    $('source-body').appendChild(para);
  }
  for(const item of D.sources||[]){
    const para=document.createElement('p');
    const node=document.createElement(/^https?:\/\//.test(item.url)?'a':'span');
    node.textContent=item.label||item.name||'资料来源';
    if(node.tagName==='A'){node.href=item.url;node.target='_blank';node.rel='noopener noreferrer';}
    para.appendChild(node);
    if(item.note){para.append(document.createElement('br'),document.createTextNode(item.note));}
    $('source-body').appendChild(para);
  }
  function panel(open){
    $('controls').hidden=!open;
    $('panel-toggle').setAttribute('aria-expanded',String(open));
  }
  $('panel-toggle').onclick=()=>panel($('controls').hidden);
  $('panel-close').onclick=()=>{panel(false);$('panel-toggle').focus();};
  function clean(on){
    document.body.classList.toggle('clean',on);$('return-ui').hidden=!on;trailLayer?.clean(on);
    if(on)$('viewport').focus({preventScroll:true});
  }
  $('clean').onclick=()=>clean(true);
  $('return-ui').onclick=()=>clean(false);
  document.addEventListener('keydown',e=>{if(e.key==='Escape')clean(false);});
  $('png').onclick=()=>{
    if(contextGone||!textureReady||worker||detailLoading||waitingTiles)return;
    updateCamera();trailLayer?.frame();
    function snapshot(){
      renderer.render(scene,camera);
      let target=renderer.domElement;
      if(window.hkPhotos?.hasVisiblePins?.() || !credit.hidden){
        const composite=document.createElement('canvas');
        composite.width=target.width;composite.height=target.height;
        const ctx=composite.getContext('2d');
        ctx.drawImage(target,0,0);
        window.hkPhotos?.drawOnExport(ctx,target.width/viewport.clientWidth,target.height/viewport.clientHeight);
        drawAerialCredit(ctx,target.width/viewport.clientWidth,target.height);
        target=composite;
      }
      target.toBlob(blob=>{
        if(!blob){message('浏览器未能保存画面。');return;}
        const link=document.createElement('a');link.href=URL.createObjectURL(blob);
        link.download=(D.title || '香港全貌')+'_'+state.mult+'倍_'+(state.step?state.step+'mm台阶':'连续地形')+'.png';
        link.click();setTimeout(()=>URL.revokeObjectURL(link.href),2000);
      },'image/png');
    }
    if(trailLayer)trailLayer.withSelectedOnly(snapshot);else snapshot();
  };
  const imageDataURI=s=>D.networkAssets || s.startsWith('data:')?s:'data:image/png;base64,'+s;
  async function loadHeights(){
    if(detailSpec.nx!==2*nx-1 || detailSpec.ny!==2*ny-1)throw Error('格网尺寸不匹配');
    const image=new Image();image.src=imageDataURI(detailSpec.heightPng);
    await image.decode();
    if(image.naturalWidth!==detailSpec.nx || image.naturalHeight!==detailSpec.ny)throw Error('高程图尺寸不匹配');
    const canvas=document.createElement('canvas');
    canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(image,0,0);
    const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    const heights=new Uint16Array(canvas.width*canvas.height);
    for(let i=0,j=0;i<heights.length;i++,j+=4){
      heights[i]=rgba[j+2]?rgba[j]+256*rgba[j+1]:0;
    }
    canvas.width=canvas.height=1;
    detailHeight=heights;
  }
  async function detailTexture(src,colour){
    const asset=await new THREE.TextureLoader().loadAsync(imageDataURI(src));
    asset.colorSpace=colour?THREE.SRGBColorSpace:THREE.NoColorSpace;
    asset.anisotropy=Math.min(12,renderer.capabilities.getMaxAnisotropy());
    asset.needsUpdate=true;
    return asset;
  }
  async function loadDetail(){
    const tasks=[
      loadHeights(),
      detailTexture(detailSpec.normalPng,false).then(t=>{detailNormal=t;}),
      detailTexture(detailSpec.colourUrl,true).then(t=>{detailColour=t;})
    ];
    const unavailable=['近景高程未能载入，当前使用 50 米格网','实测法线未能载入，当前使用网格照明','高清配色未能载入，当前使用基础配色'];
    const results=await Promise.allSettled(tasks);
    results.forEach((r,i)=>{if(r.status==='rejected')detailNotes.push(unavailable[i]);});
    if(detailNormal && Math.max(detailNormal.image.width,detailNormal.image.height)>renderer.capabilities.maxTextureSize)
      detailNotes.push('设备已降低纹理分辨率');
    if(lowMemoryMode)releaseHighDetail();
    detailLoading=false;definitionCaption();materialState();invalidate();
  }
  function releaseHighDetail(){
    detailHeight=null;
    if(detailNormal)detailNormal.dispose();
    if(detailColour)detailColour.dispose();
    detailNormal=detailColour=null;
    for(const tile of fineTiles){
      land.remove(tile.fine);tile.fine.geometry.dispose();tile.fine=null;tile.low.visible=true;
    }
    for(const [key,entry] of closeActive)dropClose(key,entry);
    closeOrder.clear();closeSignature='';fineTiles.clear();tileOrder=[];waitingTiles=false;
  }
  renderer.domElement.addEventListener('webglcontextlost',event=>{
    event.preventDefault();contextGone=true;$('png').disabled=true;
    message('三维图形资源中断，正在等待设备恢复。');
  });
  renderer.domElement.addEventListener('webglcontextrestored',()=>{
    contextGone=false;
    if(detailSpec){
      lowMemoryMode=true;releaseHighDetail();
      if(!detailNotes.includes('图形设备已恢复，采用基础格网及最高 1× 画面'))detailNotes.push('图形设备已恢复，采用基础格网及最高 1× 画面');
    }
    state.step=0;sizeCanvas();syncControls();materialState();rebuild();
  });
  if(window.createHKTrailLayer){
    trailLayer=window.createHKTrailLayer({
      THREE,scene,camera,renderer,viewport,groundAt,surfaceLevel,modelX,modelZ,invalidate,
      terrainState:()=>({step:land.visible?0:state.step,mult:state.mult,spacing:closeActive.size?5:fineTiles.size?25:50}),terrainSpacingAt,gridOrigin:[frame[0],frame[1]],
      onEndpoint:endpoint=>window.hkTrailUI?.previewEndpoint(endpoint),
      onAdd:id=>window.hkTrailUI?.add(id),
      fit:bounds=>{
        const center=bounds.getCenter(new THREE.Vector3());
        const size=bounds.getSize(new THREE.Vector3());
        const yaw=orbit.yaw,pitch=Math.max(.69,orbit.pitch);
        const ca=Math.abs(Math.cos(yaw)),sa=Math.abs(Math.sin(yaw));
        const wide=(ca*size.x+sa*size.z)*height/width;
        const tall=(sa*size.x+ca*size.z)*Math.sin(pitch)+size.y*Math.cos(pitch);
        const goal={x:center.x,y:center.y,z:center.z,yaw,pitch,span:Math.max(17,1.35*wide,1.35*tall)};
        customView();
        state.view='trail';
        if(matchMedia('(prefers-reduced-motion: reduce)').matches)Object.assign(orbit,goal);
        else animation={start:{...orbit},goal,time:performance.now()};
        syncControls();invalidate();
      }
    });
    window.hkTrailLayer=trailLayer;
  }
  if(window.createHKPhotoMap && D.photoProjection){
    window.hkPhotoMap=window.createHKPhotoMap({
      THREE,camera,viewport,groundAt,modelX,modelZ,metres:mmPerMetre,frame,projection:D.photoProjection,
      displayedHeight:raw=>land.visible?raw*state.mult:surfaceLevel(raw),
      focus(e,n,overhead){
        const x=modelX(e),z=modelZ(n);
        customView();orbit.x=x;orbit.z=z;orbit.y=surfaceLevel(groundAt(x,-z));
        if(overhead)orbit.pitch=1.566;
        orbit.span=Math.max(12,Math.min(orbit.span,42));syncControls();invalidate();
      }
    });
  }
  const observer=new ResizeObserver(resize);
  panel(!matchMedia('(max-width:760px)').matches);
  observer.observe(viewport);resize();lens('all',false);syncControls();
  texture = new THREE.TextureLoader().load(D.texture,()=>{
    textureReady=true;
    texture.colorSpace=THREE.SRGBColorSpace;
    texture.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
    texture.needsUpdate=true;materialState();
    if(!worker)message('');
  },undefined,()=>message('地图纹理载入失败。请重新打开完整的离线文件。'));
  texture.colorSpace=THREE.SRGBColorSpace;
  if(detailSpec && !D.networkAssets)loadDetail();
  materialState();rebuild();
  window.hkViewer={state(){
    return {ready:textureReady&&!contextGone&&!worker&&!animation&&!detailLoading&&!waitingTiles&&!raf,
      definition:state.definition,renderPixels:[renderer.domElement.width,renderer.domElement.height],
      detail:{heightLoaded:!!detailHeight,normalLoaded:!!detailNormal,colourLoaded:!!detailColour,
        normalActive:!!material.normalMap,coarseSpacingM:Math.round(dx/mmPerMetre),fineSpacingM:detailSpec?.spacingM,
        normalSpacingM:detailSpec?.texelM,fineTiles:fineTiles.size,selectedTiles:tileOrder.length,
        nativeSpacingM:closeSpec?.stepM,nativeNormalSpacingM:closeSpec?.stepM,nativeTiles:closeActive.size,
        selectedNativeTiles:closeOrder.size,nativePhotoTiles:closePhotos,photoTexelM:closeSpec?.photoSpacingM,
        highPhotoTiles:[...closeActive.values()].filter(a=>a.texture && a.photoClass===2).length,basePhotoTexelM:closeSpec?.basePhotoSpacingM,
        availableNativeTiles,renderRatio,warnings:[...detailNotes]},exaggeration:state.mult,step:state.step,
      camera:{position:camera.position.toArray(),target:[orbit.x,orbit.y,orbit.z],zoom:orbit.span},
      triangles:renderer.info.render.triangles,view:state.view,landmarks:(D.landmarks||[]).length,
      city:state.city,monochrome:state.mono,clean:document.body.classList.contains('clean'),sourceSize:[nx,ny]};
  }};
})();
