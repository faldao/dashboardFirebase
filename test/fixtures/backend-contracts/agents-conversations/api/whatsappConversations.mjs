import { createInboxEndpoint } from '../lib/whatsapp-inbox/endpoint.mjs';
import { createRuntimeInbox } from '../lib/whatsapp-inbox/runtime.mjs';
import { withHandoffFollowup } from '../lib/whatsapp-inbox/followup.mjs';
import { createRuntimeGuestHandoff } from '../lib/knowledge/guest-handoff.mjs';

export default createInboxEndpoint({ createService: async ({ phoneNumberId } = {}) => {
  const { firestore } = await import('../lib/firebaseAdmin.js');
  const env={...process.env,WHATSAPP_CONVERSATIONS_ENABLED:'true',...(phoneNumberId ? {WHATSAPP_PHONE_NUMBER_ID:phoneNumberId} : {})};
  const inbox=createRuntimeInbox({ firestore,env });
  return withHandoffFollowup({inbox,createHandoff:()=>createRuntimeGuestHandoff({firestore,env})});
} });
