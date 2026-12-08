(() => {
  'use strict';
  const panel=document.getElementById('photo-panel'), overlay=document.getElementById('photo-pins');
  const viewport=document.getElementById('viewport'), map=window.hkPhotoMap;
  if(!panel || !overlay || !viewport || !map) return;
  const frame=window.HK.frame, families={maclehose:'麦理浩径',wilson:'卫奕信径',hongkong:'港岛径',lantau:'凤凰径'};
  const photos=new Map(), routeIndex=new Map();
  let counter=0, picking=null, openId=null, scenePins=[], selectionSign='', needsLayout=true;
  const byId=id=>document.getElementById(id);
  const svgNS='http://www.w3.org/2000/svg';
  function node(tag,cls,text) {
    const n=document.createElement(tag);
    if(cls)n.className=cls;
    if(text!==undefined)n.textContent=text;
    return n;
  }
  function svgNode(name,attrs) {
    const n=document.createElementNS(svgNS,name);
    for(const [key,val] of Object.entries(attrs)) n.setAttribute(key,String(val));
    return n;
  }
  function action(text,fn,cls='') {
    const b=node('button',cls,text); b.type='button'; b.addEventListener('click',fn);return b;
  }
  function formatRoute(r) {
    if(r.family && r.section) return (families[r.family]||r.name)+' 第 '+r.section+' 段';
    return Array.from(r.name,c=>window.HK.trailChars?.[c]||c).join('');
  }
  function indexFor(route) {
    let saved=routeIndex.get(route.id);
    if(saved)return saved;
    let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity,dist=0;
    const parts=[];
    for(const path of route.paths) {
      const km=new Float64Array(path.length);
      for(let i=0;i<path.length;i++) {
        const [x,y]=path[i];
        west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);
        if(i) dist+=Math.hypot(x-path[i-1][0],y-path[i-1][1]);
        km[i]=dist;
      }
      if(path.length>1) parts.push({path,dist:km});
    }
    saved={route,west,east,south,north,length:dist,parts};
    routeIndex.set(route.id,saved); return saved;
  }
  function selection() {
    const ids=window.hkTrailLayer?.getSelection?.()??[];
    return new Set(Array.from(ids,r=>typeof r==='string'?r:r.id));
  }
  function within([e,n]) {return e>=frame[0] && n>=frame[1] && e<=frame[2] && n<=frame[3];}
  function nearestOnRoute(index,x,y) {
    let best=Infinity,result=null;
    for(const {path,dist} of index.parts)for(let i=1;i<path.length;i++) {
      const a=path[i-1],b=path[i],dx=b[0]-a[0],dy=b[1]-a[1],length2=dx*dx+dy*dy;
      if(!length2)continue;
      const t=Math.min(1,Math.max(0,((x-a[0])*dx+(y-a[1])*dy)/length2));
      const e=a[0]+t*dx,n=a[1]+t*dy,d2=(x-e)**2+(y-n)**2;
      if(d2<best){best=d2;result={route:index.route,point:[e,n],metres:Math.sqrt(d2),along:dist[i-1]+t*Math.sqrt(length2)};}
    }
    return result;
  }
  function match(photo) {
    photo.match=null;photo.candidates=[];photo.point=null;photo.nearest=null;
    const xy=photo.manual||photo.gpsXY;
    if(!xy){photo.status=photo.gps?'GPS 在画幅外':'无 GPS · 可手动定位';return;}
    if(!within(xy)){photo.status='GPS 在画幅外 · 可手动定位';return;}
    photo.point=xy;
    const max=Number(radius.value), chosen=selection(), useSelected=scope.value==='auto' && chosen.size>0;
    const rankings=[];
    for(const r of window.HK.trails) {
      if(!r.paths?.length || (useSelected && !chosen.has(r.id)))continue;
      const idx=indexFor(r);
      const dx=Math.max(0,idx.west-xy[0],xy[0]-idx.east),dy=Math.max(0,idx.south-xy[1],xy[1]-idx.north);
      rankings.push({idx,bound:Math.hypot(dx,dy)});
    }
    rankings.sort((a,b)=>a.bound-b.bound);
    for(const {idx,bound} of rankings) {
      if(bound>max && photo.nearest && bound>photo.nearest.metres)break;
      const m=nearestOnRoute(idx,...xy);
      if(!m)continue;
      if(!photo.nearest || m.metres<photo.nearest.metres)photo.nearest=m;
      if(m.metres<=max)photo.candidates.push(m);
    }
    photo.candidates.sort((a,b)=>a.metres-b.metres||a.route.id.localeCompare(b.route.id));
    if(photo.choice!=='raw')photo.match=photo.candidates.find(c=>c.route.id===photo.choice)||photo.candidates[0]||null;
    const source=photo.manual?'手动点位':'GPS 原位';
    if(photo.match){
      photo.point=photo.match.point;photo.status=formatRoute(photo.match.route)+' · 距'+source+' '+Math.round(photo.match.metres)+' m';
    }else if(photo.choice==='raw'){
      photo.status=source+' · 未吸附';
    }else if(photo.nearest){
      photo.status=source+' · 最近路线 '+Math.round(photo.nearest.metres)+' m，超出 '+max+' m';
    }else{photo.status=source+' · 无可匹配线段';}
  }
  function recalculate(){
    for(const p of photos.values())match(p);
    render();if(openId && dialog.open)showDetails(photos.get(openId),false);
  }

  const title=node('h3','','沿线照片');
  const pickerLabel=node('label','photo-import','导入照片');
  const input=node('input');input.id='photo-input';input.type='file';input.multiple=true;
  input.accept='image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif,image/tiff,.heic,.heif,.tif,.tiff';
  pickerLabel.append(input);
  const head=node('div','photo-head');head.append(title,pickerLabel);
  const message=node('p','photo-message','照片在本机读取。');message.setAttribute('role','status');
  const form=node('div','photo-options');
  const scopeLabel=node('label','','匹配范围'),scope=node('select');scope.id='photo-scope';
  for(const [v,txt] of [['auto','有已选路线时，匹配已选'],['all','全部有线位路线']]){
    const o=node('option','',txt);o.value=v;scope.append(o);
  }
  scopeLabel.append(scope);
  const radiusLabel=node('label','','吸附距离'),radius=node('select');radius.id='photo-radius';
  for(const n of [20,50,100,200,500]){const o=node('option','',n+' m');o.value=String(n);radius.append(o);}
  radius.value='100';radiusLabel.append(radius);
  const pinLabel=node('label','photo-visibility');
  const visible=node('input');visible.type='checkbox';visible.checked=true;visible.id='photo-visible';
  pinLabel.append(visible,document.createTextNode('显示照片卡片'));
  form.append(scopeLabel,radiusLabel,pinLabel);
  const list=node('div','photo-list');list.id='photo-list';
  panel.append(head,message,form,list);
  scope.addEventListener('change',recalculate);radius.addEventListener('change',recalculate);
  visible.addEventListener('change',()=>{needsLayout=true;layout();});
  const guide=svgNode('svg',{'aria-hidden':'true',class:'photo-leaders'});
  overlay.append(guide);
  const placing=node('div','photo-placing');placing.hidden=true;
  const placingText=node('span');placing.append(placingText,action('取消',()=>setPicking(null)));
  byId('stage').append(placing);
  function setPicking(id) {
    picking=id;window.hkPhotoPicking=Boolean(id);
    placing.hidden=!id; viewport.classList.toggle('photo-picking',!!id);
    if(id){
      placingText.textContent='轻点地形或路线，定位「'+photos.get(id).name+'」';
      if(matchMedia('(max-width:760px)').matches && !byId('controls').hidden)byId('panel-close').click();
    }
  }
  let down=null;
  viewport.addEventListener('pointerdown',e=>{if(picking)down=[e.clientX,e.clientY];},true);
  viewport.addEventListener('pointercancel',()=>{down=null;});
  viewport.addEventListener('click',e=>{
    if(!picking)return;
    e.stopImmediatePropagation();e.preventDefault();
    if(down && Math.hypot(e.clientX-down[0],e.clientY-down[1])>7){down=null;return;}
    down=null;
    const point=map.unproject(e.clientX,e.clientY);
    if(!point || !within(point)){placingText.textContent='请在模型的地形或海面上选择位置。';return;}
    const p=photos.get(picking);p.manual=[point[0],point[1]];p.choice=null;savePhoto(p);
    setPicking(null);match(p);render();
  },true);
  document.addEventListener('keydown',e=>{if(e.key==='Escape' && picking)setPicking(null);});
  window.addEventListener('hk-trails-change',()=>{if(photos.size && scope.value==='auto')recalculate();});

  const dialog=node('dialog','photo-dialog');dialog.id='photo-dialog';
  const dialogBody=node('div','photo-dialog-body');
  dialog.append(dialogBody);document.body.append(dialog);
  let detail=null;
  function releaseDetail(){
    if(!detail)return;
    detail.controller.abort();
    if(detail.url)URL.revokeObjectURL(detail.url);
    detail=null;
  }
  dialog.addEventListener('close',()=>{if(!dialog.open){releaseDetail();openId=null;dialogBody.replaceChildren();}});
  dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
  function profile(photo) {
    const match=photo.match;if(!match || typeof map.height!=='function')return null;
    const idx=indexFor(match.route); if(!(idx.length>0))return null;
    const sampled=[];let high=0,low=Infinity;
    for(const part of idx.parts) {
      const bounds=part.dist, path=part.path, begin=bounds[0],end=bounds[bounds.length-1];
      const count=Math.max(2,Math.ceil((end-begin)/idx.length*150));const run=[];
      let i=1;
      for(let k=0;k<=count;k++){
        const pos=begin+k/count*(end-begin);
        while(i<bounds.length-1 && bounds[i]<pos)i++;
        const v=(pos-bounds[i-1])/(bounds[i]-bounds[i-1]||1),a=path[i-1],b=path[i];
        const h=map.height(a[0]+v*(b[0]-a[0]),a[1]+v*(b[1]-a[1]));
        if(!Number.isFinite(h))continue;
        high=Math.max(high,h);low=Math.min(low,h);run.push([pos,h]);
      }
      if(run.length)sampled.push(run);
    }
    if(!sampled.length)return null;
    const floor=Math.floor(low/25)*25,ceil=Math.max(floor+25,Math.ceil(high/25)*25);
    const px=s=>30+300*s/idx.length,py=h=>88-50*(h-floor)/(ceil-floor);
    const wrap=node('section','photo-profile');wrap.append(node('strong','','沿线地形剖面'));
    const svg=svgNode('svg',{viewBox:'0 0 340 107',role:'group','aria-label':formatRoute(match.route)+'的图内地形剖面与沿途照片'});
    for(const h of [floor,ceil]){
      const grid=svgNode('line',{x1:30,x2:330,y1:py(h),y2:py(h),stroke:'#d3dbce'});svg.append(grid);
      const label=svgNode('text',{x:0,y:py(h)+3});label.textContent=Math.round(h)+'m';svg.append(label);
    }
    for(const run of sampled)svg.append(svgNode('polyline',{points:run.map(([s,h])=>px(s).toFixed(1)+','+py(h).toFixed(1)).join(' '),fill:'none',stroke:'#527356','stroke-width':1.8}));
    const onRoute=[...photos.values()].filter(p=>p.match?.route.id===match.route.id);
    const points=[];
    for(const other of onRoute){
      const h=map.height(...other.match.point);if(!Number.isFinite(h))continue;
      points.push({photo:other,x:px(other.match.along),y:py(h)});
    }
    const nearest=p=>Math.abs(p.photo.match.along-match.along);
    // Keep the current picture and nearby pictures legible; every measured position retains a dot.
    const cards=points.filter(p=>p.photo.thumb).sort((a,b)=>(b.photo===photo)-(a.photo===photo)||nearest(a)-nearest(b))
      .slice(0,6).sort((a,b)=>a.x-b.x);
    let right=12;
    for(let i=0;i<cards.length;i++){
      const pin=cards[i],w=34,h=24;
      const left=Math.max(right,Math.min(pin.x-w/2,334-(cards.length-i)*(w+2)));
      right=left+w+2;
      const leader=svgNode('line',{x1:left+w/2,y1:28,x2:pin.x,y2:pin.y,stroke:'#85917e','stroke-width':.85});
      svg.append(leader);
      const card=svgNode('g',{role:'button',tabindex:0,'aria-label':'查看 '+pin.photo.name,class:'photo-profile-card'});
      const info=svgNode('title',{});info.textContent=pin.photo.name;
      card.append(info,svgNode('rect',{x:left-1,y:3,width:w+2,height:h+2,rx:2,fill:'#fcfcf5',stroke:pin.photo===photo?'#9d481f':'#6d806d','stroke-width':pin.photo===photo?1.6:1}),
        svgNode('image',{href:pin.photo.thumb.src,x:left,y:4,width:w,height:h,preserveAspectRatio:'xMidYMid slice'}));
      const select=()=>showDetails(pin.photo,false);
      card.addEventListener('click',select);
      card.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select();}});
      svg.append(card);
    }
    for(const pin of points){
      const dot=svgNode('circle',{cx:pin.x,cy:pin.y,r:pin.photo===photo?3.5:2.4,fill:pin.photo===photo?'#cb5826':'#677f54'});
      const title=svgNode('title',{});title.textContent=pin.photo.name;dot.append(title);svg.append(dot);
    }
    const origin=svgNode('text',{x:30,y:102});origin.textContent='0 km';
    const caption=svgNode('text',{x:330,y:102,'text-anchor':'end'});caption.textContent=(idx.length/1000).toFixed(1)+' km（图内）';svg.append(origin,caption);
    wrap.append(svg);return wrap;
  }
  function exifSummary(ex) {
    if(!ex)return {};
    function asDate(v){
      if(!v)return null;
      if(v instanceof Date && Number.isFinite(v.valueOf())) {
        const pad=n=>String(n).padStart(2,'0');
        return v.getFullYear()+'-'+pad(v.getMonth()+1)+'-'+pad(v.getDate())+' '+[v.getHours(),v.getMinutes(),v.getSeconds()].map(pad).join(':');
      }
      return String(v);
    }
    const meta={};
    const date=asDate(ex.DateTimeOriginal||ex.CreateDate); if(date)meta['拍摄时间']=date+(ex.OffsetTimeOriginal?' '+ex.OffsetTimeOriginal:'');
    const camera=[ex.Make,ex.Model].filter(v=>typeof v==='string'&&v.trim()).join(' · ');if(camera)meta['相机']=camera;
    if(ex.LensModel)meta['镜头']=String(ex.LensModel);
    const settings=[];
    if(Number.isFinite(ex.FocalLength))settings.push(ex.FocalLength+' mm');
    if(Number.isFinite(ex.FNumber))settings.push('ƒ/'+ex.FNumber);
    if(ex.ExposureTime>0)settings.push((ex.ExposureTime<1?'1/'+Math.round(1/ex.ExposureTime):ex.ExposureTime)+' s');
    if(ex.ISO)settings.push('ISO '+ex.ISO);
    if(settings.length)meta['拍摄参数']=settings.join(' · ');
    if(Number.isFinite(ex.GPSAltitude))meta['照片高度']=Math.round((ex.GPSAltitudeRef===1||/below/i.test(String(ex.GPSAltitudeRef))?-1:1)*ex.GPSAltitude)+' m（EXIF）';
    return meta;
  }
  function showDetails(p,show=true){
    if(!p)return;
    if(openId!==p.id)releaseDetail();
    openId=p.id;const top=node('div','photo-dialog-head');top.append(node('h3','',p.name),action('关闭',()=>dialog.close()));
    const image=p.thumb?node('img','photo-original'):node('p','photo-unreadable','当前浏览器无法显示此图片，可将照片转成 JPEG 后重新导入。');
    if(p.thumb){
      image.src=p.localHeic?p.thumb.src:p.url;image.alt=p.name;
      if(p.localHeic){
        if(!detail){
          const job={controller:new AbortController(),url:null};
          detail=job;
          job.task=window.hkHeic.convert(p.file,1920,job.controller.signal).then(blob=>{
            if(!job.controller.signal.aborted)job.url=URL.createObjectURL(blob);
            return job.url;
          }).catch(()=>null);
        }
        if(detail.url)image.src=detail.url;
        else detail.task.then(url=>{if(url && openId===p.id && image.isConnected)image.src=url;});
      }
    }
    const details=node('dl','photo-meta');
    const fields={...p.meta,'原始 GPS':p.gps?p.gps[1].toFixed(6)+'°, '+p.gps[0].toFixed(6)+'°':'未读取到 GPS','显示位置':p.status};
    if(p.manual)fields['手动点位']=p.manual.map(v=>Math.round(v)).join(' / ')+' m（香港方格网）';
    if(p.match){
      fields['路线里程']='距图内轨迹起点约 '+(p.match.along/1000).toFixed(2)+' km';
      fields['路线点位']=p.match.point.map(v=>Math.round(v)).join(' / ')+' m（香港方格网）';
    }
    for(const [title,value] of Object.entries(fields))details.append(node('dt','',title),node('dd','',value));
    dialogBody.replaceChildren(top,image,details);
    const chart=profile(p);if(chart)dialogBody.append(chart);
    if(show && !dialog.open){dialog.showModal();dialog.scrollTop=0;}
  }
  function createPin(p){
    const b=action('',()=>showDetails(p),'photo-pin');b.dataset.photoId=p.id;
    b.setAttribute('aria-label','查看照片 '+p.name);b.title=p.name;
    if(p.thumb){const img=node('img');img.src=p.thumb.src;img.alt='';b.append(img);}else b.append(node('span','photo-filemark','照片'));
    const label=node('small','',p.name);b.append(label);
    const line=svgNode('line',{}),dot=svgNode('circle',{r:3});
    guide.append(line,dot);overlay.append(b);p.ui={b,line,dot};needsLayout=true;
  }
  function remove(p){
    if(openId===p.id){releaseDetail();dialog.close();}
    if(picking===p.id)setPicking(null);
    if(p.ui){p.ui.b.remove();p.ui.line.remove();p.ui.dot.remove();}
    photos.delete(p.id);savePhoto(p,true);
    URL.revokeObjectURL(p.url);if(p.localHeic && p.thumb)URL.revokeObjectURL(p.thumb.src);render();
  }
  function render(){
    list.replaceChildren();form.hidden=!photos.size;
    if(!photos.size)message.textContent=window.HK.networkAssets?'照片保存在此浏览器，可在刷新后查看。':'本机读取 JPEG、PNG 和 iPhone HEIC 等照片。';
    else message.textContent=photos.size+' 张照片 · '+Array.from(photos.values()).filter(p=>p.point).length+' 张已定位';
    for(const p of photos.values()){
      const row=node('article','photo-row');row.dataset.photoId=p.id;
      const thumb=action('',()=>showDetails(p),'photo-thumb');thumb.title='查看 '+p.name;
      if(p.thumb){const img=node('img');img.src=p.thumb.src;img.alt=p.name;thumb.append(img);}else thumb.textContent='文件';
      const text=node('div','photo-row-text');text.append(node('strong','',p.name),node('small','photo-status',p.status));
      if(!p.thumb)text.append(node('small','photo-warning','当前浏览器无法解码图片；可导入 JPEG。'));
      const main=node('div','photo-row-main');main.append(thumb,text);row.append(main);
      if(p.candidates.length){
        const options=node('select','photo-candidates');options.setAttribute('aria-label',p.name+'的吸附路线');
        for(const c of p.candidates){
          const o=node('option','',formatRoute(c.route)+' · '+Math.round(c.metres)+' m');o.value=c.route.id;options.append(o);
        }
        const raw=node('option','',p.manual?'使用手动位置':'使用原始 GPS 位置');raw.value='raw';options.append(raw);
        options.value=p.match?p.match.route.id:'raw';
        options.onchange=()=>{p.choice=options.value;savePhoto(p);match(p);render();};row.append(options);
      }
      const buttons=node('div','photo-buttons');
      if(p.point)buttons.append(action('查看位置',()=>map.focus?.(...p.point)));
      buttons.append(action('手动定位',()=>setPicking(p.id)),action('详情',()=>showDetails(p)));
      if(p.manual && p.gps)buttons.append(action('恢复 GPS',()=>{p.manual=null;p.choice=null;savePhoto(p);match(p);render();}));
      buttons.append(action('移除',()=>remove(p)));row.append(buttons);list.append(row);
      if(!p.ui)createPin(p);
    }
    needsLayout=true;layout();
  }
  const overlap=(a,b)=>Math.max(0,Math.min(a.l+a.w,b.l+b.w)-Math.max(a.l,b.l))*Math.max(0,Math.min(a.t+a.h,b.t+b.h)-Math.max(a.t,b.t));
  function layout(){
    const w=overlay.clientWidth,h=overlay.clientHeight;
    const projected=[];
    for(const p of photos.values()){
      const xy=visible.checked && p.point?map.project(...p.point):null;
      if(xy && xy.visible!==false && xy.x>=0&&xy.x<=w&&xy.y>=0&&xy.y<=h) projected.push({p,x:xy.x,y:xy.y});
    }
    const sign=visible.checked+'|'+w+'/'+h+'/'+projected.map(v=>v.p.id+':'+v.x.toFixed(1)+','+v.y.toFixed(1)).join('|');
    if(!needsLayout && selectionSign===sign)return;
    selectionSign=sign;needsLayout=false;scenePins=[];
    for(const p of photos.values())for(const n of [p.ui?.b,p.ui?.line,p.ui?.dot])if(n)n.style.display='none';
    const cw=w<500?64:82,ch=w<500?47:58;
    for(const {p,x,y} of projected) {
      if(!p.ui || w<=cw || h<=ch)continue;
      let best=null;
      for(const scale of [1,2.3,4])for(const [dx,dy] of [[1,-1],[-1,-1],[1,1],[-1,1],[0,-1],[0,1]]){
        const gap=14*scale;
        const l=Math.max(2,Math.min(w-cw-2,x+dx*gap-(dx<0?cw:dx===0?cw/2:0)));
        const t=Math.max(2,Math.min(h-ch-2,y+dy*gap-(dy<0?ch:0)));
        const rect={l,t,w:cw,h:ch};
        const cost=scenePins.reduce((v,q)=>v+overlap(rect,q),0)*10+Math.hypot(l+cw/2-x,t+ch/2-y);
        if(!best||cost<best.cost)best={...rect,cost};
      }
      const pin={...best,p,x,y};scenePins.push(pin);
      const {b,line,dot}=p.ui;
      b.style.display='';b.style.width=cw+'px';b.style.height=ch+'px';b.style.transform='translate('+best.l+'px,'+best.t+'px)';
      line.style.display=dot.style.display='';
      const endX=Math.max(best.l,Math.min(best.l+cw,x)),endY=Math.max(best.t,Math.min(best.t+ch,y));
      for(const [k,v] of Object.entries({x1:x,y1:y,x2:endX,y2:endY}))line.setAttribute(k,String(v));
      dot.setAttribute('cx',String(x));dot.setAttribute('cy',String(y));pin.endX=endX;pin.endY=endY;
    }
  }
  function drawOnExport(ctx,sx,sy){
    if(!visible.checked || !photos.size)return;
    layout();ctx.save();ctx.scale(sx,sy);ctx.lineWidth=1.5;
    for(const p of scenePins){
      ctx.strokeStyle='#525e4a';ctx.fillStyle='#faf9eb';ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p.endX,p.endY);ctx.stroke();
      ctx.beginPath();ctx.arc(p.x,p.y,3,0,2*Math.PI);ctx.fill();ctx.stroke();
    }
    for(const pin of scenePins){
      const {p,l,t,w,h}=pin;
      ctx.fillStyle='#faf9eb';ctx.fillRect(l,t,w,h);ctx.strokeStyle='#465445';ctx.strokeRect(l,t,w,h);
      if(p.thumb){
        const im=p.thumb,iw=im.naturalWidth,ih=im.naturalHeight,ih2=h-16,s=Math.max((w-4)/iw,ih2/ih);
        ctx.save();ctx.beginPath();ctx.rect(l+2,t+2,w-4,ih2);ctx.clip();ctx.drawImage(im,l+w/2-iw*s/2,t+2+ih2/2-ih*s/2,iw*s,ih*s);ctx.restore();
      }
      ctx.fillStyle='#29382c';ctx.font='10px sans-serif';ctx.fillText(p.name,l+4,t+h-3,w-8);
    }
    ctx.restore();
  }

  function decodeImage(url){return new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=reject;im.src=url;});}
  async function makeThumb(url,file){
    let im;
    try{im=await decodeImage(url);}
    catch(e){
      if(!window.hkHeic || !(/\.hei[cf]$/i.test(file.name)||/^image\/hei[cf]/i.test(file.type)))throw e;
      const thumbURL=URL.createObjectURL(await window.hkHeic.convert(file,300));
      try{return {thumb:await decodeImage(thumbURL),localHeic:true};}
      catch(fail){URL.revokeObjectURL(thumbURL);throw fail;}
    }
    const ratio=Math.min(1,300/Math.max(im.naturalWidth,im.naturalHeight));
    const c=node('canvas');c.width=Math.max(1,Math.round(im.naturalWidth*ratio));c.height=Math.max(1,Math.round(im.naturalHeight*ratio));
    c.getContext('2d').drawImage(im,0,0,c.width,c.height);
    return {thumb:await decodeImage(c.toDataURL('image/jpeg',.83)),localHeic:false};
  }
  // Store the album only in this browser's origin. IndexedDB keeps the original
  // blob and the prepared preview so reopening a HEIC album needs no re-encoding.
  const savedHint=node('p','photo-message');
  if(window.HK.networkAssets)panel.append(savedHint);
  function storageError(){savedHint.textContent='本机存储不可用或已满，当前操作只在本页生效。';}
  const albumDB=window.HK.networkAssets?new Promise(resolve=>{
    try{
      const req=indexedDB.open('hk-terrain-album',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('photos',{keyPath:'id'});
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>{storageError();resolve(null);};
    }catch{storageError();resolve(null);}
  }):Promise.resolve(null);
  async function savePhoto(p,erase=false){
    if(!window.HK.networkAssets)return;
    const db=await albumDB;if(!db)return;
    try{
      const tx=db.transaction('photos','readwrite'),store=tx.objectStore('photos');
      if(erase)store.delete(p.id);
      else store.put({id:p.id,name:p.name,file:p.file,thumbnail:p.savedThumb,localHeic:p.localHeic,
        meta:p.meta,gps:p.gps,manual:p.manual,choice:p.choice});
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    }catch{storageError();}
  }
  async function restoreAlbum(){
    const db=await albumDB;if(!db)return;
    try{
      const records=await new Promise((resolve,reject)=>{
        const req=db.transaction('photos').objectStore('photos').getAll();
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
      });
      for(const rec of records){
        const thumbURL=rec.thumbnail?URL.createObjectURL(rec.thumbnail):null;
        const p={...rec,savedThumb:rec.thumbnail,url:URL.createObjectURL(rec.file),
          thumb:thumbURL?await decodeImage(thumbURL):null,gpsXY:rec.gps?map.grid(...rec.gps):null};
        photos.set(p.id,p);match(p);
      }
      if(records.length)render();
    }catch{storageError();}
  }
  let importing=restoreAlbum();
  const album=byId('album-open');
  album.onclick=()=>input.click();
  input.onchange=()=>{
    const files=Array.from(input.files||[]);input.value='';
    if(files.length && matchMedia('(max-width:760px)').matches){
      if(byId('controls').hidden)byId('panel-toggle').click();
      panel.scrollIntoView({block:'nearest'});
    }
    importing=importing.then(async()=>{
      for(const file of files) {
        if(!/\.(jpe?g|png|webp|heic|heif|avif|gif|tiff?)$/i.test(file.name) && !/^image\/(jpe?g|png|webp|heic|heif|avif|gif|tiff)$/i.test(file.type)){message.textContent='请选择 JPEG、PNG、WebP 或手机照片文件。';continue;}
        const url=URL.createObjectURL(file);
        message.textContent='正在读取 '+file.name;
        const [directTags,preview]=await Promise.all([window.exifr?.parse(file).catch(()=>null),makeThumb(url,file).catch(()=>null)]);
        let tags=directTags;
        if(!tags && (/\.hei[cf]$/i.test(file.name)||/^image\/hei[cf]/i.test(file.type)))
          tags=await window.hkHeic?.readExif(file).catch(()=>null);
        const hasGPS=Number.isFinite(tags?.latitude)&&Number.isFinite(tags?.longitude)&&Math.abs(tags.latitude)<=90&&Math.abs(tags.longitude)<=180;
        const gps=hasGPS?[tags.longitude,tags.latitude]:null;
        const p={id:'local-photo-'+(window.HK.networkAssets?Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'):++counter),name:file.name,url,file,thumb:preview?.thumb,localHeic:!!preview?.localHeic,meta:exifSummary(tags),gps,gpsXY:gps?map.grid(...gps):null,manual:null,choice:null};
        if(window.HK.networkAssets && p.thumb)p.savedThumb=await (await fetch(p.thumb.src)).blob();
        await savePhoto(p);photos.set(p.id,p);match(p);render();
      }
    }).catch(e=>{message.textContent='未能导入照片：'+(e.message||String(e));});
  };
  window.hkPhotos={frame:layout,drawOnExport,hasVisiblePins:()=>visible.checked&&scenePins.length>0,selectionChanged:recalculate,
    diagnostics:()=>({count:photos.size,visible:visible.checked,picking,shown:scenePins.length,
      items:Array.from(photos.values(),p=>({id:p.id,name:p.name,gps:p.gps,gpsXY:p.gpsXY,manual:p.manual,point:p.point,route:p.match?.route.id||null,
        distance:p.match?.metres??null,candidates:p.candidates.map(c=>c.route.id),status:p.status,hasImage:!!p.thumb,meta:p.meta})),
      pins:scenePins.map(({p,x,y,l,t,w,h})=>({id:p.id,x,y,l,t,w,h}))})};
  render();
})();
