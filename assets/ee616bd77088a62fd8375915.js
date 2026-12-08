/* Local HEVC/HEIF still-image fallback. The unmodified decoder and its licence
   are separate, replaceable data blocks in the offline HTML. */
(() => {
  'use strict';
  const metadata=new WeakMap();
  function decodeInWorker(){
    // Each job owns its WebAssembly memory. The main thread terminates this
    // worker after copying the small output buffer, including on failure.
    self.onmessage=async ({data:{file,limit,wasm}})=>{
      let exif=null;
      try {
        const lib=await libheif({wasmBinary:wasm});
        const bytes=new Uint8Array(await file.arrayBuffer());
        const context=lib._heif_context_alloc(),input=lib._malloc(bytes.length);
        const err=lib._malloc(12),out=lib._malloc(4);
        lib.HEAPU8.set(bytes,input);
        const u32=p=>lib.HEAPU32[p>>>2];
        function checked(fn,...args){
          fn(err,...args);
          if(u32(err))throw new Error('HEIF '+u32(err)+'/'+u32(err+4));
        }
        checked(lib._heif_context_read_from_memory_without_copy,context,input,bytes.length,0);
        checked(lib._heif_context_get_primary_image_handle,context,out);
        const primary=u32(out);
        // HEIF stores Exif as a separate item. Its first four bytes are the
        // big-endian offset from the following byte to the original TIFF.
        const type=lib._malloc(5);lib.HEAPU8.set([69,120,105,102,0],type);
        if(lib._heif_image_handle_get_list_of_metadata_block_IDs(primary,type,out,1)){
          const id=u32(out),length=lib._heif_image_handle_get_metadata_size(primary,id);
          if(length>4){
            const ptr=lib._malloc(length);
            lib._heif_image_handle_get_metadata(err,primary,id,ptr);
            if(!u32(err)){
              const offset=4+new DataView(lib.HEAPU8.buffer).getUint32(ptr,false);
              if(offset<length)exif=lib.HEAPU8.slice(ptr+offset,ptr+length);
            }
          }
        }
        if(!limit){self.postMessage({exif});return;}
        let handle=primary,size=Infinity;
        // iPhone photos can carry a separately encoded preview. Prefer it when
        // sufficiently large for this request; avoid unpacking the full frame.
        const n=lib._heif_image_handle_get_number_of_thumbnails(primary);
        if(n>0){
          const ids=lib._malloc(n*4),count=lib._heif_image_handle_get_list_of_thumbnail_IDs(primary,ids,n);
          for(let i=0;i<count;i++){
            lib._heif_image_handle_get_thumbnail(err,primary,u32(ids+i*4),out);
            if(u32(err))continue;
            const candidate=u32(out),edge=Math.max(lib._heif_image_handle_get_width(candidate),lib._heif_image_handle_get_height(candidate));
            if(edge<limit*.8||edge>=size){lib._heif_image_handle_release(candidate);continue;}
            if(handle!==primary)lib._heif_image_handle_release(handle);
            handle=candidate;size=edge;
          }
        }
        const channel=lib.heif_channel_interleaved.value;
        checked(lib._heif_decode_image,handle,out,lib.heif_colorspace_RGB.value,lib.heif_chroma_interleaved_RGBA.value,0);
        let img=u32(out);
        const width=lib._heif_image_get_width(img,channel),height=lib._heif_image_get_height(img,channel);
        const ratio=Math.min(1,limit/Math.max(width,height));
        const w=Math.max(1,Math.round(width*ratio)),h=Math.max(1,Math.round(height*ratio));
        if(ratio<1){
          checked(lib._heif_image_scale_image,img,out,w,h,0);
          lib._heif_image_release(img);img=u32(out);
        }
        const src=lib._heif_image_get_plane_readonly(img,channel,out),stride=u32(out);
        if(!src||stride<w*4)throw new Error('HEIF image plane');
        const pixels=new Uint8ClampedArray(w*h*4);
        for(let y=0;y<h;y++)pixels.set(lib.HEAPU8.subarray(src+y*stride,src+y*stride+w*4),y*w*4);
        self.postMessage({pixels,w,h,exif},[pixels.buffer]);
      }catch(e){self.postMessage({error:e.message||String(e),exif});}
    };
  }
  async function job(file,limit,signal){
    if(signal?.aborted)throw new DOMException('Aborted','AbortError');
    const assets=window.HK.heicAssets;
    const read=async(url,binary)=>{
      const res=await fetch(url);if(!res.ok)throw new Error('HEIC 解码器未能载入');
      return binary?new Uint8Array(await res.arrayBuffer()):res.text();
    };
    const glue=assets?await read(assets.glue,false):document.getElementById('hk-heif-glue')?.textContent;
    const binary=assets?await read(assets.wasm,true):document.getElementById('hk-heif-wasm')?.textContent;
    if(!glue||!binary)throw new Error('缺少离线 HEIC 解码器');
    const script=URL.createObjectURL(new Blob([glue,'\n(',decodeInWorker.toString(),')();'],{type:'text/javascript'}));
    let worker,abort;
    try{
      const wasm=assets?binary:Uint8Array.from(atob(binary.trim()),c=>c.charCodeAt(0));
      worker=new Worker(script);
      return await new Promise((resolve,reject)=>{
        abort=()=>reject(new DOMException('Aborted','AbortError'));
        signal?.addEventListener('abort',abort,{once:true});
        worker.onerror=e=>reject(new Error(e.message||'HEIC worker'));
        worker.onmessage=({data})=>{
          metadata.set(file,data.exif);
          if(data.error)reject(new Error(data.error));else resolve(data);
        };
        worker.postMessage({file,limit,wasm},[wasm.buffer]);
      });
    }finally{
      if(abort)signal?.removeEventListener('abort',abort);
      worker?.terminate();URL.revokeObjectURL(script);
    }
  }
  async function convert(file,limit,signal){
    const result=await job(file,limit,signal);
    const c=document.createElement('canvas');c.width=result.w;c.height=result.h;
    c.getContext('2d').putImageData(new ImageData(result.pixels,result.w,result.h),0,0);
    return new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(new Error('HEIC JPEG preview')),'image/jpeg',.89));
  }
  async function readExif(file){
    if(!metadata.has(file))await job(file,0);
    const bytes=metadata.get(file);
    return bytes?window.exifr?.parse(bytes):null;
  }
  window.hkHeic={convert,readExif};
})();
