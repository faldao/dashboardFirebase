import { QueueClient } from '@vercel/queue';
export const DEVELOPMENT_TOPIC='studio-development';
export function createDevelopmentQueue({client=new QueueClient()}={}) {
  return {
    send(payload,{delaySeconds=0,key}={}) { return client.send(DEVELOPMENT_TOPIC,payload,{idempotencyKey:key||`${payload.taskId}:${payload.operationId}:${payload.tick||0}`,delaySeconds,retentionSeconds:86400}); },
    consumer(handler) { return client.handleNodeCallback(handler,{visibilityTimeoutSeconds:300,retry:(_error,metadata)=>({afterSeconds:Math.min(60,5*(metadata?.deliveryCount||1))})}); },
  };
}
