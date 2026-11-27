import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
export function studioOperatorAuth() {
  const existing=getApps().find(app=>app.name==='studio-http-operator');
  if(existing)return getAuth(existing);
  const auth=getAuth(initializeApp(getApp().options,'studio-http-operator'));
  if(typeof location!=='undefined'&&getApp().options.projectId==='demo-agent-studio')connectAuthEmulator(auth,`${location.origin}/__auth`,{disableWarnings:true});
  return auth;
}
