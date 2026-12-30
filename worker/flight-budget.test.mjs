import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { FlightBudget } from './worker.js';

function fixture() {
  const map = new Map();
  const db = { get:k=>structuredClone(map.get(k)), put:(k,v)=>map.set(k,structuredClone(v)),
    transaction:fn=>fn(db), getAlarm:()=>null, setAlarm:()=>{} };
  const object = new FlightBudget({storage:db},{RAPIDAPI_KEY:'test'});
  return { map, env:{APP_PASSCODE:'fixture', FLIGHT_BUDGET:{idFromName:x=>x,get:()=>({fetch:url=>object.fetch(new Request(url))})}} };
}
const call = (env,path,key=true) => worker.fetch(new Request('https://worker.test/api/'+path,
  {headers:key?{'X-App-Key':'fixture'}:{}}),env);
const flight='?fno=JX725&date=2026-12-30';

test('public gate, airport, invalid date, denied aircraft and global calls never use RapidAPI',async t=>{
  const {env}=fixture();
  let n=0;
  t.mock.method(globalThis,'fetch',async()=>{n++;throw Error()});
  assert.equal((await (await call(env,'airport?iata=RMQ',false)).json()).icao,'RCMQ');
  assert.equal((await call(env,'gate'+flight,false)).status,200);
  assert.equal((await call(env,'global-gate'+flight,false)).status,401);
  assert.equal((await call(env,'aircraft'+flight,false)).status,401);
  assert.equal((await call(env,'global-gate?fno=JX725&date=bad')).status,400);
  assert.equal(n,0);
});
test('Taiwan gate remains available without AeroDataBox',async t=>{
  const {env}=fixture();
  const urls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    urls.push(url);
    return url.includes('/token') ? Response.json({access_token:'tdx',expires_in:3600}) : Response.json([{Gate:' A5 '}]);
  });
  const data=await (await call(env,'gate'+flight+'&dep=TPE&dest=NRT')).json();
  assert.equal(data.departure.gate,'A5');
  assert.ok(urls.every(u=>u.startsWith('https://tdx.transportdata.tw/')));
});
test('manual calls share one result with no inferred arrival, blocked budget still allows cache',async t=>{
  const {env,map}=fixture();
  const urls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    urls.push(url);return Response.json([{departure:{airport:{iata:'NRT'},gate:'1'},arrival:{airport:{iata:'BKK'}}}]);
  });
  const get=async()=> (await call(env,'global-gate'+flight)).json();
  const [a,b]=await Promise.all([get(),get()]);
  assert.equal(a.departure.gate,'1');
  assert.equal(b.arrival.gate,null);
  assert.equal(map.get('budget').calls.length,1);
  map.get('budget').calls=Array(5).fill(Date.now()-2000);
  assert.equal((await get()).departure.gate,'1');
  assert.equal((await (await call(env,'global-gate'+flight.replace('725','726'))).json()).warning,'limited');
  assert.equal(urls.length,1);
});
test('verified Logbook user gets only registration projection; unauthorized token cannot read it',async t=>{
  const {env}=fixture();
  env.NOTICES_KV={get:async()=>({aircraft:'B-58201',source:'LIDO/OFP'})};
  let ok=false;
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://roster-calendar.karsten77114.workers.dev/credentials');
    return Response.json({configured:true}, {status:ok?200:401});
  });
  const request=()=>worker.fetch(new Request('https://worker.test/api/aircraft?fno=JX300&date='+new Date().toISOString().slice(0,10),
    {headers:{Authorization:'Bearer '+'a'.repeat(60)}}),env);
  assert.equal((await request()).status,401);
  ok=true;
  assert.equal((await (await request()).json()).aircraft,'B-58201');
});
