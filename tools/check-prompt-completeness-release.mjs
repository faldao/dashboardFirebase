import assert from 'node:assert/strict';
const expectedBundle=process.argv[2]||'/assets/index-Bdxc9DeX.js';
assert.match(expectedBundle,/^\/assets\/index-[\w-]+\.js$/u);
const checks=[
  ['studio','https://dashboard-firebase-wine.vercel.app/simular/06d94e6d-8a78-4e44-b1af-59d1651229d9',200],
  ['studio-private','https://dashboard-firebase-wine.vercel.app/api/studio-http',401],
  ['guest-assistance-private','https://viproomertest5.vercel.app/api/guestAssistance',401],
];
for(const [name,url,status] of checks){
  const response=await fetch(url,{...(status===401?{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}:{}),redirect:'error',signal:AbortSignal.timeout(20000)});
  assert.equal(response.status,status,name);
  const body=await response.text();
  if(name==='studio') assert.ok(body.includes(expectedBundle),'Studio bundle is the reviewed release');
  console.log(JSON.stringify({check:name,http:response.status,passed:true}));
}
