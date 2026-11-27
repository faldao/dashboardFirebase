import { publicReservationOption, reservationOptionDescription, reservationTariffLine } from './new-reservation-presentation.mjs';
import { publicReservationGallery, reservationLocationText } from './reservation-media-data.mjs';
export { normalizeReservationInteraction, encodeReservationInteraction, decodeReservationInteraction, reservationInteractionReply } from './reservation-media-data.mjs';
export const RESERVATION_CAROUSEL_SIZE=10;
const isUnit=entityType=>entityType==='unit';
const collection=(state,entityType)=>isUnit(entityType)?state.units||[]:state.properties||[];
const sourceCaption=item=>item.gallerySource?.entityType==='unit'?`Fotos de ${item.gallerySource.title}, dentro de ${item.nombre}.`:'';
export function reservationPage(state,entityType){
 const list=collection(state,entityType),last=Math.max(0,Math.ceil(list.length/RESERVATION_CAROUSEL_SIZE)-1),requested=state.mediaPages?.[entityType]||0;
 return Math.min(last,Math.max(0,Number.isSafeInteger(requested)?requested:0));
}
export function reservationPageOptions(state,entityType){const start=reservationPage(state,entityType)*RESERVATION_CAROUSEL_SIZE;return collection(state,entityType).slice(start,start+RESERVATION_CAROUSEL_SIZE);}
/** A revision-bound public collection identifier, never an authorization token. */
export function reservationCollectionId(state,entityType){
 const source=JSON.stringify([entityType,state.data,state.propertyId||null,state.mediaRevision||0,reservationPage(state,entityType),collection(state,entityType).map(item=>item.id)]);
 let hash=14695981039346656037n;
 for(const character of source){hash^=BigInt(character.codePointAt(0));hash=BigInt.asUintN(64,hash*1099511628211n);}
 return `c${hash.toString(16).padStart(16,'0')}`;
}
function itemCard(state,item,entityType,collectionId,index){
 const unit=isUnit(entityType),safe=publicReservationOption(item,unit);
 const images=publicReservationGallery(safe.galeria).map((photo,i)=>({...photo,alt:photo.alt||`${safe.nombre} · Foto ${i+1}`}));
 const identity={entityType,id:safe.id,...(unit?{parentId:state.propertyId}:{}),collectionId};
 const parent=state.properties?.find(property=>property.id===state.propertyId);
 return {id:safe.id,...(unit?{parentId:state.propertyId}:{}),number:index+1,title:safe.nombre,
  description:reservationOptionDescription(safe),location:reservationLocationText(safe.ubicacion)||reservationLocationText(unit?parent?.ubicacion:null),
  ...(safe.caracteristicas?{features:safe.caracteristicas}:{}),...(unit?{priceText:reservationTariffLine(safe.totalRate)}:{}),...(sourceCaption(safe)?{imageCaption:sourceCaption(safe)}:{}),images,
  actions:[{...identity,type:'select',label:`Elegir ${safe.nombre}`},{...identity,type:'gallery',label:`Más fotos de ${safe.nombre}`} ]};
}
export function reservationAttachments(state){
 if(!state||!['properties','property','units','unit'].includes(state.stage))return [];
 const view=state.mediaView;
 if(view?.type==='gallery'){
  const item=collection(state,view.entityType).find(option=>option.id===view.id);
  if(!item||view.entityType==='unit'&&view.parentId!==state.propertyId)return [];
  const unit=view.entityType==='unit',collectionId=reservationCollectionId(state,view.entityType);
  const identity={entityType:view.entityType,id:item.id,...(unit?{parentId:state.propertyId}:{}),collectionId};
  const active=unit?['units','unit'].includes(state.stage):['properties','property'].includes(state.stage);
  const actions=active?[{...identity,type:'select',label:`Elegir ${item.nombre}`},{type:'page',entityType:view.entityType,collectionId,page:Math.floor(collection(state,view.entityType).findIndex(option=>option.id===item.id)/10),label:'Volver a opciones'}]:[];
  return [{type:'gallery',version:1,entityType:view.entityType,id:item.id,...(unit?{parentId:state.propertyId}:{}),title:item.nombre,actions,...(sourceCaption(item)?{imageCaption:sourceCaption(item)}:{}),
   images:publicReservationGallery(item.galeria).map((photo,i)=>({...photo,alt:photo.alt||`${item.nombre} · Foto ${i+1}`}))}];
 }
 const entityType=['units','unit'].includes(state.stage)?'unit':'property',list=collection(state,entityType);
 if(!list.length)return [];
 const selected=state.stage==='unit'?state.unitId:state.stage==='property'?state.propertyId:null;
 const shown=selected?list.filter(item=>item.id===selected):reservationPageOptions(state,entityType);
 const page=reservationPage(state,entityType),collectionId=reservationCollectionId(state,entityType);
 const actions=[];
 if(!selected&&page>0)actions.push({type:'page',entityType,collectionId,page:page-1,label:'Opciones anteriores'});
 if(!selected&&(page+1)*RESERVATION_CAROUSEL_SIZE<list.length)actions.push({type:'page',entityType,collectionId,page:page+1,label:'Ver más opciones'});
 const text=selected?`${entityType==='unit'?'Unidad':'Propiedad'} elegida: ${shown[0]?.nombre||''}.`:`${entityType==='unit'?'Departamentos':'Propiedades'} disponibles · ${page*10+1}–${page*10+shown.length} de ${list.length}.`;
 return [{type:'carousel',version:1,entityType,collectionId,page,pageSize:10,total:list.length,text,
  replaceText:!selected,items:shown.map((item,index)=>itemCard(state,item,entityType,collectionId,index)),actions}];
}
