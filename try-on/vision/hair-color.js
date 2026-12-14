import { FilesetResolver, ImageSegmenter } from './vision_bundle.js';

let enginePromise;
function segmenter() {
  return enginePromise ??= (async () => {
    const files = await FilesetResolver.forVisionTasks(new URL('./wasm',import.meta.url).href);
    return ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: new URL('./hair.tflite',import.meta.url).href, delegate: 'CPU' },
      runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false
    });
  })().catch(error => { enginePromise = undefined; throw error; });
}
const clamp = (x, min=0, max=1) => Math.min(max, Math.max(min, x));
const lerp = (a,b,t) => a+(b-a)*t;
const linear = Array.from({length:256},(_,i) => i <= 10 ? i/3294.6 : ((i/255+.055)/1.055)**2.4);
const encode = c => 255*(c <= .0031308 ? 12.92*c : 1.055*c**(1/2.4)-.055);
function lab(r,g,b) {
  r=linear[r]; g=linear[g]; b=linear[b];
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return [.2104542553*l+.793617785*m-.0040720468*s, 1.9779984951*l-2.428592205*m+.4505937099*s, .0259040371*l+.7827717662*m-.808675766*s];
}
function rgb(l,a,b) {
  const x=(l+.3963377774*a+.2158037573*b)**3;
  const y=(l-.1055613458*a-.0638541728*b)**3;
  const z=(l-.0894841775*a-1.291485548*b)**3;
  return [encode(clamp(4.0767416621*x-3.3077115913*y+.2309699292*z)), encode(clamp(-1.2684380046*x+2.6097574011*y-.3413193965*z)), encode(clamp(-.0041960863*x-.7034186147*y+1.707614701*z))];
}
async function pixels(source) {
  const img = new Image();
  img.src=source;
  await img.decode();
  const c=document.createElement('canvas');
  c.width=img.naturalWidth; c.height=img.naturalHeight;
  const ctx=c.getContext('2d',{alpha:false,willReadFrequently:true});
  ctx.drawImage(img,0,0);
  return {c,ctx,img, image:ctx.getImageData(0,0,c.width,c.height)};
}
function hairMask(seg,{c,img}) {
  let mask;
  seg.segment(img,({confidenceMasks})=>{
    const hair=confidenceMasks?.[1]; // Labels: background, hair
    if(!hair) return;
    const mw=hair.width,mh=hair.height, w=c.width,h=c.height;
    const array=hair.getAsFloat32Array();
    mask=new Float32Array(w*h);
    for(let y=0;y<h;y++){
      const v=clamp((y+.5)*mh/h-.5,0,mh-1), b=Math.floor(v), bottom=Math.min(mh-1,b+1);
      for(let x=0;x<w;x++){
        const u=clamp((x+.5)*mw/w-.5,0,mw-1),a=Math.floor(u),right=Math.min(mw-1,a+1);
        mask[y*w+x]=lerp(lerp(array[b*mw+a],array[b*mw+right],u-a),lerp(array[bottom*mw+a],array[bottom*mw+right],u-a),v-b);
      }
    }
  });
  return mask;
}
const quantile=(a,q)=>a[Math.round((a.length-1)*q)];
function profile(data,mask,w,h){
  const ll=[],aa=[],bb=[];
  for(let y=1;y<h-1;y+=2)for(let x=1;x<w-1;x+=2){
    const j=y*w+x;
    if(Math.min(mask[j],mask[j-1],mask[j+1],mask[j-w],mask[j+w])<.87)continue;
    const i=4*j; const [l,a,b]=lab(data[i],data[i+1],data[i+2]);
    ll.push(l);aa.push(a);bb.push(b);
  }
  if(ll.length < Math.max(34,w*h*.00125) || ll.length>w*h*.17)return null;
  const sort=a=>a.sort((x,y)=>x-y);
  sort(ll);sort(aa);sort(bb);
  return [quantile(ll,.15),quantile(ll,.5),quantile(ll,.87),quantile(aa,.5),quantile(bb,.5)];
}
function paint(target,mask,p,q){
  const d=target.data;
  for(let j=0;j<mask.length;j++){
    const c=mask[j];
    if(c<=.56)continue;
    const a=clamp((c-.56)/.34), t=a*a*(3-2*a);
    const i=j*4;
    const [l,x,y]=lab(d[i],d[i+1],d[i+2]);
    const q0=l<q[1]?q[0]:q[2], p0=l<q[1]?p[0]:p[2];
    const spread=clamp(Math.abs(p0-p[1])/Math.max(.035,Math.abs(q0-q[1])),.58,1.8);
    const goal=p[1]+(l-q[1])*spread;
    const shadeKeep=p[1]>q[1] ? clamp((q[1]-l)/.28)*.30 : 0;
    const L=clamp(lerp(goal,l,shadeKeep),.018,.975);
    const saturation=1-.18*clamp(Math.abs(L-p[1])/.27);
    const out=rgb(L,p[3]*saturation+clamp(x-q[3],-.045,.045)*.55,p[4]*saturation+clamp(y-q[4],-.055,.055)*.55);
    for(let k=0;k<3;k++)d[i+k]=lerp(d[i+k],out[k],t);
  }
}
function shadeProfile(hex){
  if(!/^#[0-9a-f]{6}$/i.test(hex))throw new Error('Invalid palette color');
  const [l,a,b]=lab(...hex.slice(1).match(/../g).map(c=>parseInt(c,16)));
  const softness=l < .35 ? .65 : 1;
  return [clamp(l-.145*softness,.027,.94),l,clamp(l+.097,.06,.97),a*.86,b*.86];
}
export async function makeHairColorEditor(original,generated){
  const [seg,dst]=await Promise.all([segmenter(),pixels(generated)]);
  const targetMask=hairMask(seg,dst);
  const baseProfile=targetMask&&profile(dst.image.data,targetMask,dst.c.width,dst.c.height);
  if(!baseProfile)throw new Error('Could not confidently segment rendered hair');
  let originalProfile;
  async function getOriginalProfile(){
    const src=await pixels(original), mask=hairMask(seg,src);
    const picked=mask&&profile(src.image.data,mask,src.c.width,src.c.height);
    if(!picked)throw new Error('Could not confidently sample original hair');
    return picked;
  }
  return async(color,hex)=>{
    const targetProfile=color==='original'?await (originalProfile??=getOriginalProfile()):shadeProfile(hex);
    // Always start from the immutable, unretouched generated result.
    const variant=dst.ctx.createImageData(dst.c.width,dst.c.height);
    variant.data.set(dst.image.data);
    paint(variant,targetMask,targetProfile,baseProfile);
    dst.ctx.putImageData(variant,0,0);
    return dst.c.toDataURL('image/png');
  };
}
