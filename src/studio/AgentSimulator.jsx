import {useCallback,useEffect,useRef,useState} from 'react';
import {Bot,RotateCcw,Send,MessageSquare,LoaderCircle} from 'lucide-react';
import {useAgentWorkspace} from './AgentWorkspace';
import {requestAgentRuntime} from './agent-runtime-client';
import {reservationInteractionReply} from '../../lib/studio/reservation-media.mjs';
import ReservationAttachments from './ReservationAttachments';
import './agent-simulator.css';

export default function AgentSimulator(){
  const {agentId,agent}=useAgentWorkspace();
  const [session,setSession]=useState(null),[messages,setMessages]=useState([]),[input,setInput]=useState(''),[pending,setPending]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(null);
  const starting=useRef(null),mounted=useRef(false),inFlight=useRef(false),bottom=useRef(null),currentId=useRef(agentId);currentId.current=agentId;
  const append=useCallback((result,eventId)=>setMessages(previous=>{
    const known=new Set(previous.map(item=>item.id));return[...previous,...(result.messages||[]).map(item=>({...item,id:`${eventId}:${item.key}`,role:'assistant'})).filter(item=>!known.has(item.id))];
  }),[]);
  const start=useCallback(async()=>{
    if(inFlight.current)return;inFlight.current=true;setPending(true);setError('');setAttempt(null);setMessages([]);setSession(null);
    const id=agentId;try{const result=await requestAgentRuntime('test_start',{agentId:id});if(mounted.current&&currentId.current===id){setSession(result);append(result,'start');}}
    catch(failure){if(mounted.current&&currentId.current===id)setError(failure.message);}
    finally{inFlight.current=false;if(mounted.current&&currentId.current===id)setPending(false);}
  },[agentId,append]);
  useEffect(()=>{mounted.current=true;if(starting.current!==agentId){starting.current=agentId;void start();}return()=>{mounted.current=false;};},[agentId,start]);
  useEffect(()=>{bottom.current?.scrollIntoView({block:'nearest',behavior:'smooth'});},[messages,pending]);
  async function send(text=input,interaction,retry){
    if(inFlight.current||!session||!text.trim()||text.length>4096||attempt&&!retry)return;
    const next=retry||{eventId:crypto.randomUUID(),message:text.trim(),...(interaction?{interaction}:{})};
    inFlight.current=true;setPending(true);setError('');setAttempt(next);setInput('');
    if(!retry)setMessages(previous=>[...previous,{id:`guest:${next.eventId}`,role:'user',text:next.message}]);
    const id=agentId;try{const result=await requestAgentRuntime('test_turn',{agentId:id,runtimeId:session.runtimeId,...next});if(mounted.current&&currentId.current===id){append(result,next.eventId);setAttempt(null);}}
    catch(failure){if(mounted.current&&currentId.current===id)setError(failure.message);}
    finally{inFlight.current=false;if(mounted.current&&currentId.current===id)setPending(false);}
  }
  function action(value){const reply=reservationInteractionReply(value);if(reply)void send(reply.text,reply.interaction);}
  return <section className="agent-simulator" aria-label={`Prueba de ${agent?.name||'agente'}`}>
    <header className="agent-simulator-heading"><span className="agent-simulator-avatar"><Bot size={24}/></span><div><h1>{agent?.name} · Prueba</h1><p>{session?`Desarrollo v${session.version} · revisión ${session.revision}`:'Preparando la versión de desarrollo'}</p></div><button type="button" className="studio-button secondary" onClick={start} disabled={pending}><RotateCcw size={16}/>Reiniciar prueba</button></header>
    <div className="agent-simulator-notice"><span/>Prueba privada · IA y disponibilidad reales · Sin enviar mensajes a WhatsApp</div>
    {session&&agent?.draftRevision!==session.revision&&<p className="agent-simulator-changed" role="status">El desarrollo tiene cambios nuevos. Reiniciá la prueba para usarlos.</p>}
    <div className="agent-simulator-chat" role="log" aria-live="polite" aria-busy={pending}>
      {!messages.length&&!pending&&!error&&<div className="agent-simulator-empty"><MessageSquare size={28}/><h2>Empezá la conversación</h2><p>Probá el recorrido de tu huésped con esta revisión del agente.</p></div>}
      {messages.map(message=><article key={message.id} className={`agent-simulator-message ${message.role}`}>
        {message.text&&<p>{message.text}</p>}{message.imageUrl&&<img src={message.imageUrl} alt="Imagen enviada por el agente" referrerPolicy="no-referrer"/>}
        <ReservationAttachments attachments={message.attachments} onAction={action} disabled={pending||Boolean(attempt)}/>
      </article>)}
      {pending&&<div className="agent-simulator-typing" role="status"><LoaderCircle size={15} className="agent-spin"/>{session?'El agente está respondiendo…':'Cargando la revisión…'}</div>}
      {error&&<div className="agent-simulator-error" role="alert"><p>{error}</p>{attempt&&<button className="studio-button secondary" onClick={()=>send(attempt.message,attempt.interaction,attempt)} disabled={pending}>Reintentar el mismo mensaje</button>}{!session&&<button className="studio-button secondary" onClick={start} disabled={pending}>Volver a intentar</button>}</div>}<div ref={bottom}/>
    </div>
    <form className="agent-simulator-composer" onSubmit={event=>{event.preventDefault();void send();}}><label className="sr-only" htmlFor="agent-test-message">Mensaje del huésped</label><input id="agent-test-message" value={input} onChange={event=>setInput(event.target.value)} placeholder="Escribí como si fueras el huésped…" maxLength={4096} disabled={!session||pending||Boolean(attempt)}/><button className="studio-button" aria-label="Enviar mensaje de prueba" disabled={!session||pending||Boolean(attempt)||!input.trim()}><Send size={19}/></button></form>
  </section>;
}
