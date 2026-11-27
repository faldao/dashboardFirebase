import { loadDevelopmentServices, authenticateDevelopment, requireDevelopmentBearer, sendError } from '../lib/development/server.mjs';
import { publicTask } from '../lib/development/model.mjs';
export function createDevelopmentEventsHandler({services=loadDevelopmentServices}={}) {
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(req.method!=='GET')return res.status(405).json({error:'Usá GET para recuperar los eventos de una tarea.'});
    try {
      requireDevelopmentBearer(req);const s=await services(),owner=await authenticateDevelopment(req,s),url=new URL(req.url,'https://studio.invalid');
      const id=url.searchParams.get('taskId'),after=Math.max(0,Number(url.searchParams.get('after'))||0),task=await s.store.load(id,owner),events=await s.store.events(id,owner,after);
      res.setHeader('Content-Type','text/event-stream; charset=utf-8');res.setHeader('X-Accel-Buffering','no');res.statusCode=200;
      // A finite persisted stream fits serverless hosting. The client reconnects with
      // cursor and reloads the task too: SSE alone is never assumed to replay history.
      for(const event of events)res.write(`id: ${event.sequence}\nevent: progress\ndata: ${JSON.stringify(event)}\n\n`);
      res.write(`event: state\ndata: ${JSON.stringify({task:publicTask(task),cursor:task.cursor})}\n\n`);res.end();
    }catch(error){return sendError(res,error);}
  };
}
export default createDevelopmentEventsHandler();
