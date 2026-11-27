const object=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
const id=value=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/u.test(value)?value:Number.isSafeInteger(value)&&value>=0?String(value):'';
const clean=(value,max=200)=>typeof value==='string'?value.replace(/<[^>]*>/gu,' ').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max):'';

export function reservationImageUrl(value){
 if(typeof value!=='string'||value.length>4096)return '';
 try{
  const url=new URL(value.trim()),host=url.hostname.toLowerCase();
  if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||!host.includes('.')||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal')||host.includes(':')||/^127\.|^0\.|^10\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\./u.test(host))return '';
  if([...url.searchParams.keys()].some(key=>/^(?:api[_-]?key|access[_-]?token|authorization|password|client[_-]?secret)$/iu.test(key)))return '';
  return url.href;
 }catch{return '';}
}

/** Every distinct public photograph in source order; no carousel-sized cap. */
export function publicReservationGallery(value,fallback){
 const list=Array.isArray(value)?value:[],seen=new Set(),images=[];
 for(const item of list){
  const url=reservationImageUrl(typeof item==='string'?item:object(item)?item.originalUrl||item.url:'');
  if(!url||seen.has(url))continue;
  const media=object(item)?publicReservationPhotoMedia(item.media):null;
  seen.add(url);images.push({url:media?.gallery.url||url,alt:clean(object(item)?item.alt||item.tag||item.descripcion:'',160),...(media?{originalUrl:url,media}:{})});
 }
 if(!Array.isArray(value)&&!images.length){const url=reservationImageUrl(typeof fallback==='string'?fallback:fallback?.url);if(url)images.push({url,alt:''});}
 return images;
}

/** Only completed, bounded public JPEG variants participate in presentation.
 * Storage paths, source-owner metadata and pending processing records do not. */
export function publicReservationPhotoMedia(value){
 if(!object(value)||value.schemaVersion!==1||value.status!=='ready'||!/^[a-f0-9]{64}$/u.test(value.contentHash||''))return null;
 const result={schemaVersion:1,status:'ready',contentHash:value.contentHash};
 for(const [name,maximum]of [['thumbnail',800],['gallery',1600]]){
  const variant=value[name],url=reservationImageUrl(variant?.url);
  if(!url||variant.mime!=='image/jpeg'||!Number.isSafeInteger(variant.bytes)||variant.bytes<1||variant.bytes>5*1024*1024||!Number.isSafeInteger(variant.width)||variant.width<1||variant.width>maximum||!Number.isSafeInteger(variant.height)||variant.height<1||variant.height>maximum)return null;
  result[name]={url,mime:'image/jpeg',bytes:variant.bytes,width:variant.width,height:variant.height};
 }
 return result;
}
export function reservationPhotoUrl(photo,variant='gallery'){
 const value=publicReservationGallery(photo?[photo]:[])[0];
 return value?.media?.[variant]?.url||value?.url||'';
}

export function publicReservationLocation(value){
 if(typeof value==='string')return clean(value,240);
 if(!object(value))return undefined;
 const result={};
 for(const key of ['zona','ciudad','provincia','pais']){const text=clean(value[key],100);if(text)result[key]=text;}
 return Object.keys(result).length?result:undefined;
}
export const reservationLocationText=value=>typeof value==='string'?clean(value,240):object(value)?[...new Set(['zona','ciudad','provincia','pais'].map(key=>clean(value[key],100)).filter(Boolean))].join(' · '):'';

export function normalizeReservationInteraction(value){
 if(!object(value)||!['select','gallery','page'].includes(value.type)||!['property','unit'].includes(value.entityType)||!/^c[0-9a-f]{16}$/u.test(value.collectionId||''))return null;
 const result={type:value.type,entityType:value.entityType,collectionId:value.collectionId};
 if(value.type==='page'){
  if(!Number.isSafeInteger(value.page)||value.page<0||value.page>9999)return null;
  result.page=value.page;
 }else{const entityId=id(value.id);if(!entityId)return null;result.id=entityId;const parentId=id(value.parentId);if(parentId)result.parentId=parentId;}
 return result;
}
export function encodeReservationInteraction(value){
 const action=normalizeReservationInteraction(value);if(!action)return '';
 return `nr1:${action.collectionId}:${{select:'s',gallery:'g',page:'p'}[action.type]}:${action.entityType==='unit'?'u':'p'}:${action.type==='page'?action.page:action.id}`;
}
export function decodeReservationInteraction(value){
 if(typeof value!=='string'||value.length>256)return null;
 const match=/^nr1:(c[0-9a-f]{16}):([sgp]):([pu]):(.+)$/u.exec(value);if(!match)return null;
 return normalizeReservationInteraction({collectionId:match[1],type:{s:'select',g:'gallery',p:'page'}[match[2]],entityType:match[3]==='u'?'unit':'property',...(match[2]==='p'?{page:/^\d+$/u.test(match[4])?Number(match[4]):-1}:{id:match[4]})});
}
export function reservationInteractionReply(value){
 const interaction=normalizeReservationInteraction(value);if(!interaction)return null;
 const fallback={select:'Elegir esta opción',gallery:'Ver más fotos',page:'Ver otras opciones'}[interaction.type];
 return {text:clean(value.label,200)||fallback,interaction};
}
