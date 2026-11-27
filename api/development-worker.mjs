import { createDevelopmentQueue } from '../lib/development/queue.mjs';
import { loadDevelopmentServices } from '../lib/development/server.mjs';
// Private queue/v2beta consumer. Vercel verifies delivery; no public command API.
export default createDevelopmentQueue().consumer(async payload=>{
  const services=await loadDevelopmentServices();await services.coordinator.run(payload);
});
