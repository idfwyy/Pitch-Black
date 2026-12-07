'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
function controls(){
  const start=html.indexOf('/* ---------- seeded encounter schedule and bounded lifetime ---------- */');
  const end=html.indexOf('function disposeEncounter',start);
  assert.ok(start>=0&&end>start,'encounter implementation is available');
  return vm.runInNewContext(html.slice(start,end)+'\n({encounterRandom,encounterSequence,createEncounterQueue,ENCOUNTER_TYPES})');
}
function plain(value){return JSON.parse(JSON.stringify(value));}

test('the first journey is Mars, Sun, Jupiter, Saturn, Uranus and Neptune with 900-1400 travel gaps',()=>{
  const {encounterSequence}=controls(),sequence=encounterSequence(442);
  const objects=Array.from({length:6},()=>sequence.next());
  assert.deepEqual(objects.map(e=>e.name),['Mars','Sun','Jupiter','Saturn','Uranus','Neptune']);
  assert.equal(objects[0].moons,2);
  assert.equal(objects[1].cinematic,true);
  assert.equal(objects[1].starOrdinal,1);
  assert.equal(objects[3].ring,true);assert.equal(objects[4].ring,true);
  for(const e of objects){assert.ok(e.at-e.prevAt>=900&&e.at-e.prevAt<=1400);assert.ok(e.depth<0);}
});

test('the same seed reproduces every descriptor while different seeds vary placement and shape',()=>{
  const {encounterSequence}=controls(),a=encounterSequence(1977),b=encounterSequence(1977),c=encounterSequence(1978);
  for(let i=0;i<100;i++){
    const one=a.next(),two=b.next(),other=c.next();
    assert.deepEqual(plain(one),plain(two));
    assert.notEqual(one.seed,other.seed);
    assert.ok(one.side===1||one.side===-1);
    assert.ok(one.spin!==0&&Number.isFinite(one.tilt));
    if(one.type!=='nebula')assert.equal(Math.sign(one.offsetY),one.side);
  }
});

test('procedural decks cover every kind, never repeat adjacent types, and keep black holes ten encounters apart',()=>{
  const {encounterSequence,ENCOUNTER_TYPES}=controls();
  for(const seed of [1,17,442,123456789]){
    const sequence=encounterSequence(seed),seen=new Set();let previous=null,lastBlack=-100,star=0;
    for(let i=0;i<1000;i++){
      const e=sequence.next();
      assert.notEqual(e.type,previous);previous=e.type;
      assert.ok(e.at-e.prevAt>=900&&e.at-e.prevAt<=1400);
      if(i>=6)seen.add(e.type);
      if(e.type==='black-hole'){assert.ok(i-lastBlack>=10);lastBlack=i;}
      if(e.star){star++;assert.equal(e.starOrdinal,star);assert.equal(e.cinematic,e.type==='sun'||star%3===0);}
      else assert.equal(e.cinematic,false);
      if(i>=6)assert.match(e.name,/^(Kepler|HD|TOI|Gliese)-\d+ [b-e]$/);
    }
    assert.deepEqual([...seen].sort(),Array.from(ENCOUNTER_TYPES).sort());
  }
});

function world(){
  const {createEncounterQueue}=controls(),alive=new Set(),retired=[];
  const build=e=>{
    const g={visible:false,position:{set(x,y,z){this.x=x;this.y=y;this.z=z;}}};
    const body={g,points:40000,update(){}};alive.add(body);return body;
  };
  const queue=createEncounterQueue(442,build,body=>{assert.ok(alive.delete(body));retired.push(body.g);});
  return {queue,alive,retired};
}

test('one-ahead construction is bounded and passed encounters are released as travel advances',()=>{
  const {queue,alive}=world();queue.update(0,0,0.05,2);
  assert.equal(alive.size,1,'only the first nearby geometry is initially built');
  let visited=0;
  for(let distance=0;distance<50000;distance+=20){
    queue.update(distance,distance/160,0.05,2);
    assert.ok(alive.size<=2,'current plus at most one ahead');
    assert.equal(alive.size,queue.snapshot().live);
    for(const e of queue.entries)if(e.body){
      assert.equal(e.body.g.position.x,e.at-distance);
      if(e.body.g.visible&&e.type!=='nebula')assert.equal(e.body.g.position.y,(e.cinematic?0:2)+e.offsetY);
    }
    visited=Math.max(visited,queue.snapshot().visited.length);
  }
  const snapshot=queue.snapshot();
  assert.equal(visited,16,'visit history stays bounded');
  assert.ok(snapshot.disposed>30,'old objects are actually retired');
  assert.equal(snapshot.built-snapshot.disposed,alive.size);
  for(const e of snapshot.visited){assert.ok(!('body' in e));assert.ok(e.points<=60000);}
});

test('the route switches to the upcoming encounter after passing a center, without wrapping travel',()=>{
  const {queue}=world();queue.update(0,0,0.05,0);
  const first=queue.next,at=first.at;assert.equal(first.name,'Mars');
  queue.update(at,1,0.05,0);assert.equal(queue.next.name,'Mars');
  queue.update(at+1,2,0.05,0);assert.equal(queue.next.name,'Sun');
  assert.ok(queue.next.at>at);
  queue.update(100000,3,0.05,0);assert.ok(queue.next.at>=100000);
});

test('only cinematic stars produce the slingshot heat and nebulae surround the camera height',()=>{
  const {queue}=world();
  for(let i=0;i<60;i++){
    const e=queue.entries[0];queue.update(e.at,e.at/160,0.05,6);
    if(e.cinematic){assert.equal(queue.heat,1);assert.equal(queue.star.index,e.index);}
    else assert.equal(queue.heat,0);
    if(e.type==='nebula')assert.equal(e.body.g.position.y,6*.35);
    queue.update(e.at+e.range+81,e.at/160+1,0.05,6);
  }
});

test('cinematic stars keep their full surface outside the steering corridor', () => {
  const {queue}=world();
  queue.update(1500,1,0.05,10);
  const sun=queue.entries.find(e=>e.type==='sun');
  queue.update(sun.at-100,2,0.05,10);
  const height=sun.body.g.position.y;
  queue.update(sun.at,3,0.05,-10);
  assert.equal(sun.body.g.position.y,height,'steering cannot pull the Sun into the flight path');
  assert.equal(height,sun.offsetY);
  assert.ok(Math.abs(height)-sun.radius>12.5,'clearance includes the entire allowed vertical corridor');
});
