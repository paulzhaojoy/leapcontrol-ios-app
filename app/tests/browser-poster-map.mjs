import assert from 'node:assert/strict';
import { browser } from './cdp.mjs';

// Vite only. No map key, trip data or external map requests are needed here.
const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const b = await browser('about:blank', 390, 844);
try {
  await b.navigate(app);
  const result = await b.run(`(async () => {
    const { trackImage, TrackMapError } = await import('/src/features/records/trackExport.ts');
    const start = Date.now() - 600000;
    const trip = { startedAt: start, endedAt: start + 600000, speeds: [], route: [0,1].map(i => ({
      at: start + i * 15000, lat: 31.22 + i * .002, lon: 121.5 + i * .002, coordinate: 'gcj02'
    })) };
    const image = (w,h,color) => {
      const c = document.createElement('canvas');
      c.width=w; c.height=h;
      const ctx=c.getContext('2d');
      ctx.fillStyle=color; ctx.fillRect(0,0,w,h);
      return c;
    };
    const sample = async options => {
      const bitmap = await createImageBitmap(await trackImage(trip, options));
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(bitmap,-90,-678); bitmap.close();
      return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(c=>c>200);
    };
    const get=window.fetch;
    let offline=false, invalid=false;
    window.fetch=async (input, init) => {
      const url=new URL(input instanceof Request?input.url:input,location.href);
      if(!['restapi.amap.com','autonavi.com'].some(host=>url.host===host || url.host.endsWith('.'+host)))return get(input,init);
      if(offline)throw Error('offline');
      const size=url.searchParams.get('size');
      const isStatic=url.pathname==='/v3/staticmap';
      if(isStatic && invalid)return Response.json({status:'0'});
      const [w,h]=isStatic?size.split('*').map(x=>2*Number(x)):[256,256];
      const tile=image(w,h,isStatic?'#ff0000':url.searchParams.get('style')==='6'?'#00ff00':'#0000ff');
      return new Response(await new Promise(r=>tile.toBlob(r)));
    };
    const config={ key:'1'.repeat(32), satellite:false, illustrated:false, appleMaps:false };
    const keyed=await sample(config);
    invalid=true;
    const tiles=await sample(config);
    const satellite=await sample({...config,satellite:true});
    offline=true;
    let refused=false;
    try { await sample(config); } catch(e){refused=e instanceof TrackMapError;}
    const withoutMap=await sample(null);
    return {keyed,tiles,satellite,refused,withoutMap};
  })()`);
  assert.deepEqual(result, { keyed:[true,false,false], tiles:[false,false,true], satellite:[false,true,false],
    refused:true, withoutMap:[true,true,true] });
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.webkit = {messageHandlers:{bridge:{}}};
    window.Capacitor = {
      PluginHeaders:[{name:'LeapMap',methods:[{name:'snapshot',rtype:'promise'}]}],
      nativePromise:async (plugin, method, {width,height})=>{
        if(plugin!=='LeapMap' || method!=='snapshot')return {};
        const canvas=document.createElement('canvas');
        canvas.width=width*2; canvas.height=height*2;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#00ffff'; ctx.fillRect(0,0,canvas.width,canvas.height);
        const x=width/2-3,y=height/2+2;
        ctx.fillStyle='#ff0000'; ctx.fillRect(x*2-2,y*2-2,4,4);
        return {width,height,x,y,factorX:1.02,factorY:.98,image:canvas.toDataURL('image/jpeg',1).split(',')[1]};
      }
    };` });
  await b.reload();
  const centered = await b.run(`(async()=>{
    const {posterBasemap}=await import('/src/features/records/trackBasemap.ts');
    const draw=await posterBasemap({width:976,height:674,x:13000,y:17000,zoom:8},{appleMaps:true});
    const canvas=document.createElement('canvas');canvas.width=976;canvas.height=674;
    const ctx=canvas.getContext('2d');draw(ctx);
    const [r,g,b]=ctx.getImageData(488,337,1,1).data;
    return r>180 && g<100 && b<100;
  })()`);
  assert.ok(centered, 'MapKit snapshot origin must coincide with the viewport center');
  console.log('PNG 像素校验通过，高德高清底图、无效 Key 瓦片回退、卫星图、MapKit 快照偏移、断网提示和主动无底图导出。');
} finally { await b.close(); }
