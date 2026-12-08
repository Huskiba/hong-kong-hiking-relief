(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const routes = window.HK.trails;
  const layer = window.hkTrailLayer;
  if (!Array.isArray(routes) || !layer) return;
  const families = {maclehose:'麦理浩径',wilson:'卫奕信径',lantau:'凤凰径',hongkong:'港岛径'};
  const names = {afcd:'渔护署',geopark:'地质公园',lcsd:'康文署',had:'民政事务总署',cedd:'土木工程拓展署',cco:'乡郊保育办公室',wsd:'水务署',hikingtrailhk:'香港远足路线',np360:'昂坪360'};
  const mapped=routes.filter(r=>r.paths.length).length;
  const chosen = new Set(), reversed = new Set();
  let focusedId = null;
  const byId = new Map(routes.map(r => [r.id,r]));
  const input = $('trail-query'), toggle = $('trail-toggle');
  let context = '', previewId = '', pageSize = 12, browse = false;

  function chinese(s) {
    return Array.from(String(s || ''), c=>HK.trailChars[c] || c).join('');
  }
  function compact(s) {
    return chinese(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
  }
  function name(r) {
    return window.hkTrailStyles.displayName(r);
  }
  function keywords(values) {
    return values.flat(Infinity).filter(v=>typeof v==='string' && v.length).map(compact);
  }
  for (const r of routes) {
    r.nameKeys=keywords([r.name,r.en,name(r),r.aliases || [],r.code || '',families[r.family] || '']);
    r.otherKeys=keywords([r.start,r.end,r.start_en,r.end_en,r.region,r.category,r.type,names[r.source],(r.otherSources || []).map(s=>names[s.source])]);
  }
  const numeral = {'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
  function number(raw) {
    if (/^\d+$/.test(raw)) return Number(raw);
    if (raw.includes('十')) {
      const [t,u]=raw.split('十');
      return (t ? numeral[t] : 1)*10+(numeral[u] || 0);
    }
    return numeral[raw];
  }
  function parse(s) {
    const text=chinese(s).normalize('NFKC').toLowerCase().trim();
    const digit='([0-9]+|[零〇一二两三四五六七八九十]+)';
    const family=Object.keys(families).find(k=>[families[k],k,k==='hongkong'?'hong kong':''].some(v=>v && compact(text).includes(compact(v))));
    let match=text.match(new RegExp('(?:第\\s*)?'+digit+'\\s*[段節节]')) ||
              text.match(new RegExp('(?:section|stage)\\s*[-.]?\\s*'+digit,'i'));
    if (!match && (family || /^(?:第\s*)?(?:[0-9]+|[一二两三四五六七八九十]+)$/.test(text)))
      match=text.match(new RegExp('(?:第\\s*)?'+digit+'$'));
    const term=compact(match ? text.replace(match[0],'') : text);
    return {term,stage:match ? number(match[1]) : null,family:family || (!term && match ? context : '')};
  }
  function matches() {
    const q=parse(input.value);
    if (!q.term && q.stage===null && !browse) return [];
    const hits=[];
    for (const r of routes) {
      if (q.stage!==null && r.section!==q.stage) continue;
      if (q.family && q.stage!==null && r.family!==q.family) continue;
      const score=!q.term ? 2 : r.nameKeys.includes(q.term) ? 0 :
        r.nameKeys.some(k=>k.includes(q.term)) ? 1 : r.otherKeys.some(k=>k.includes(q.term)) ? 2 : 9;
      if(score<9) hits.push({r,score});
    }
    return hits.sort((a,b)=>a.score-b.score ||
      (a.r.family && a.r.family===b.r.family ? a.r.section-b.r.section : 0) ||
      name(a.r).localeCompare(name(b.r),'zh-Hans-CN',{numeric:true})).map(x=>x.r);
  }
  function element(tag,cls,txt) {
    const node=document.createElement(tag);
    if(cls) node.className=cls;
    if(txt!==undefined) node.textContent=txt;
    return node;
  }
  function button(label,action,cls) {
    const b=element('button',cls,label);
    b.type='button';b.onclick=action;
    return b;
  }
  function sourceLink(r,ref=r,label='来源') {
    const a=element('a','',label);
    a.href=ref.url;a.target='_blank';a.rel='noopener noreferrer';a.setAttribute('aria-label',name(r)+'的'+(names[ref.source] || '')+'资料');
    return a;
  }
  function endpointNames(r) {
    const a=chinese(r.start).trim(), b=chinese(r.end).trim();
    if(!a || !b)return a || b;
    if(a===b)return '起讫同地 · '+a;
    return reversed.has(r.id)?'B '+b+' → A '+a:'A '+a+(r.endLocations?' → B ':' ↔ B ')+b;
  }
  function routeStats(r) {
    const km=r.officialKm ?? r.km;
    const distance=Number.isFinite(km) ? km.toFixed(1)+' km' : '距离暂无';
    const totals=reversed.has(r.id) && r.elevationTotals ? [...r.elevationTotals].reverse() : r.elevationTotals;
    const line=element('small','trail-stats',distance+(totals
      ? ' · ↑'+totals[0]+' m · ↓'+totals[1]+' m' : ' · 升降暂无'));
    line.title=(r.officialKm!=null?'来源公布里程。':Number.isFinite(km)?'按完整轨迹量距。':'暂无完整轨迹。')+
      (totals?'累计上升与下降按轨迹方向和 5 米地形估算。':'暂无完整高程数据。');
    return line;
  }
  function drawResults(resetScroll=false) {
    const list=$('trail-results');
    const pos=resetScroll ? 0 : list.scrollTop;
    const rows=matches(), searching=!!input.value.trim() || browse;
    const scoped=parse(input.value);
    const scope=scoped.stage!==null && !scoped.term && scoped.family ? families[scoped.family]+' · ' : '';
    $('trail-summary').textContent=searching ? scope+(rows.length ? rows.length+' 个结果' : '没有匹配的路线') : '共 '+routes.length+' 项，'+mapped+' 项可在本幅地图高亮';
    list.replaceChildren();
    for(const r of rows.slice(0,pageSize)) {
      const outside=!r.paths.length, selected=chosen.has(r.id);
      const node=outside ? sourceLink(r) : button('',()=>add(r.id),'trail-result');
      node.className='trail-result'+(outside?' outside':'');
      node.style.setProperty('--route-colour',window.hkTrailStyles.classInfo(r).color);
      node.replaceChildren();node.dataset.id=r.id;
      if (!outside) node.setAttribute('aria-pressed',String(selected));
      const desc=element('span','trail-desc');
      desc.append(element('strong','',name(r)));
      const meta=[endpointNames(r)].filter(Boolean);
      if(r.coverage==='outside') meta.push('画幅外 · 官方资料');
      else if(r.coverage==='reference') meta.push('仅图文 · 官方资料');
      else if(r.coverage==='partial') meta.push('部分在画幅外');
      const stats=routeStats(r);
      if(meta.length)desc.append(element('small','trail-ends',meta.join(' · ')));
      desc.append(stats);
      node.append(desc,element('span','trail-action',outside?'↗':selected?'✓':'＋'));
      node.setAttribute('aria-label',(outside?'查看资料 ':selected?'已显示 ':'显示 ')+name(r)+'，'+meta.join('，')+'，'+stats.textContent.replace('↑','累计上升').replace('↓','累计下降'));
      list.append(node);
    }
    if(rows.length>pageSize) list.append(button('显示更多（余 '+(rows.length-pageSize)+'）',()=>{pageSize+=12;drawResults();},'trail-more'));
    list.scrollTop=pos;
  }
  function selection(){return Array.from(chosen,id=>byId.get(id));}
  function endpoints(){return selection().flatMap(r=>r.joins || []).filter(e=>!chosen.has(e.neighborId));}
  function previewEndpoint(endpoint) {
    const r=endpoint && toggle.checked && !chosen.has(endpoint.neighborId) ? byId.get(endpoint.neighborId) : null;
    if((r?.id || '')===previewId) return;
    previewId=r?.id || '';
    const callout=$('trail-callout');
    callout.hidden=!r;
    if(r)callout.textContent='＋ '+name(r);
    layer.setPreview(r || null);
  }
  function drawSelection() {
    const selected=selection(), selectedList=$('trail-selected'), neighbours=$('trail-neighbours');
    $('trail-selection').hidden=!selected.length;
    selectedList.replaceChildren();neighbours.replaceChildren();
    const groups=new Map();
    for(const r of selected) {
      const key=r.family || r.id;
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(r);
    }
    const ordered=Array.from(groups.values()).flatMap(group=>group.sort((a,b)=>a.section-b.section));
    for(const r of ordered) {
      const row=element('div','trail-chosen');
      row.dataset.route=r.id;row.style.setProperty('--route-colour',window.hkTrailStyles.classInfo(r).color);
      const remove=button('×',()=>{chosen.delete(r.id);if(!selected.some(x=>chosen.has(x.id) && x.family===context))context=selection().filter(x=>x.family).at(-1)?.family || '';refresh();});
      remove.setAttribute('aria-label','移除 '+name(r));
      const focus=button(name(r)+(r.coverage==='partial'?'（部分入镜）':''),()=>add(r.id),'trail-focus');
      focus.title='在地图上查看这条路线';
      focus.setAttribute('aria-pressed',String(focusedId===r.id));
      row.append(focus);
      if(r.otherSources?.length){
        row.classList.add('multi');
        const refs=element('div','trail-refs');
        for(const ref of [r,...r.otherSources])refs.append(sourceLink(r,ref,names[ref.source]));
        row.append(refs);
      }else row.append(sourceLink(r,r,'来源'));
      row.append(remove);
      selectedList.append(row);
      if(r.start && r.end && r.endLocations) {
        const info=element('div','trail-direction');
        const swap=button(reversed.has(r.id)?'恢复正向':'反穿',()=>{
          if(reversed.has(r.id))reversed.delete(r.id);else reversed.add(r.id);
          focusedId=r.id;refresh();
          selectedList.querySelector('[data-direction="'+r.id+'"]')?.focus({preventScroll:true});
        });
        swap.dataset.direction=r.id;
        swap.setAttribute('aria-label',swap.textContent+' '+name(r));
        info.append(element('span','',endpointNames(r)),swap,routeStats(r));
        selectedList.append(info);
      }
      if(r.note)selectedList.append(element('small','trail-note',r.note));
    }
    const seen=new Set();
    for(const e of endpoints().sort((a,b)=>byId.get(a.neighborId).section-byId.get(b.neighborId).section)) {
      if(seen.has(e.neighborId))continue;
      seen.add(e.neighborId);
      const r=byId.get(e.neighborId);
      const label='＋ '+(selected.every(item=>item.family===r.family)?'第 '+r.section+' 段':name(r));
      const b=button(label,()=>add(r.id));
      b.dataset.neighbor=r.id;b.setAttribute('aria-label','接上 '+name(r));
      b.onmouseenter=b.onfocus=()=>previewEndpoint(e);
      b.onmouseleave=b.onblur=()=>previewEndpoint(null);
      neighbours.append(b);
    }
    const hint=$('trail-endpoint-hint');
    hint.hidden=!seen.size;
    hint.textContent=matchMedia('(pointer:coarse)').matches?'轻点端点预览相邻段，再点灰线添加。':'移到端点预览相邻段，点灰线添加。';
    $('trail-mobile').hidden=!toggle.checked;
    $('trail-mobile').textContent=selected.length?'已选路线 · '+selected.length:'搜索远足路线';
  }
  function refresh() {
    previewEndpoint(null);
    if(!chosen.has(focusedId))focusedId=selection().at(-1)?.id;
    layer.setSelection(toggle.checked?selection():[],toggle.checked?endpoints():[],toggle.checked?byId.get(focusedId):null);
    drawResults();drawSelection();
  }
  function add(id) {
    const r=byId.get(id);
    if(!r || !r.paths.length || !toggle.checked)return;
    if(r.family)context=r.family;
    const already=chosen.has(id);
    focusedId=id;chosen.add(id);refresh();
    if(matchMedia('(max-width:760px)').matches){
      input.blur();if(!$('controls').hidden)$('panel-close').click();
    }
    layer.fit(already?[r]:selection());
  }
  window.hkTrailUI={previewEndpoint,add};
  $('trail-callout').onclick=()=>{if(previewId)add(previewId);};
  function search(text,all=false) {
    input.value=text;browse=all;pageSize=12;drawResults(true);
  }
  const legend=element('details','trail-legend');
  legend.id='trail-legend';legend.append(element('summary','','路线图例'));
  const legendEntries=element('div','trail-legend-entries');
  const usedStyles=new Set(routes.filter(r=>r.paths.length).map(r=>window.hkTrailStyles.classInfo(r)));
  for(const style of Object.values(window.hkTrailStyles.palette))if(usedStyles.has(style)){
    const entry=element('div','trail-key-row',style.label);
    entry.style.setProperty('--route-colour',style.color);legendEntries.append(entry);
  }
  legend.append(legendEntries);$('trail-tools').append(legend);
  const shortcuts=$('trail-shortcuts');
  for (const f of Object.values(families)) shortcuts.append(button(f,()=>search(f)));
  shortcuts.append(button('全部',()=>search('',true)));
  input.oninput=()=>{browse=false;pageSize=12;drawResults(true);};
  input.onkeydown=e=>{
    if(e.isComposing) return;
    if(e.key==='ArrowDown'){e.preventDefault();$('trail-results').querySelector('button,a')?.focus();}
    if(e.key==='Enter'){
      const hits=matches();
      if(hits.length===1 && hits[0].paths.length){e.preventDefault();add(hits[0].id);}
    }
  };
  toggle.onchange=()=>{
    $('trail-tools').hidden=!toggle.checked;
    refresh();
    if(toggle.checked)input.focus({preventScroll:true});
  };
  $('trail-clear').onclick=()=>{chosen.clear();reversed.clear();context='';refresh();};
  $('trail-fit').onclick=()=>layer.fit(selection());
  $('trail-mobile').onclick=()=>{
    if($('controls').hidden)$('panel-toggle').click();
    $('trail-panel').scrollIntoView({block:'nearest'});input.focus({preventScroll:true});
  };
  refresh();
})();
