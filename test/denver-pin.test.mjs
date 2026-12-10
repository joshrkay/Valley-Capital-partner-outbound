// Pins what Denver stores, so a refactor of the helpers it shares with other places (src/place.mjs) cannot move a shard or change a stored document: a few shard names,
// one built shard byte for byte, the state document byte for byte, and a hash over every built document of a small pull. Invented records only (test/denver-kit.mjs).
// Written before the refactor and passing on the code as it stood; it must pass unchanged after.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildDocuments, loadDenverRules, shardName, parcelShardPath, indexShardPath, STATE_PATH } from '../src/denver.mjs';
import { shardOf } from '../src/streets.mjs';
import { parcelAttrs, permitAttrs, NOW } from './denver-kit.mjs';

const built = () => buildDocuments({
  parcels: [parcelAttrs(), parcelAttrs({ OBJECTID: 2, SCHEDNUM: '9000000000002', SITUS_ADDR_NBR: '88', SITUS_STR_NAME: 'SAMPLE', SITUS_STR_NAME_PRE_DIR: null, SITUS_STR_NAME_POST_TYPE: 'ST' })],
  permits: [permitAttrs(), permitAttrs({ OBJECTID: 2, PERMIT_NUM: '2026-COMMCON-0002', SCHEDNUM: '9000000000002' })],
  rules: loadDenverRules(), pullId: 'pin-1', now: NOW, edited: { parcels: Date.UTC(2026, 11, 9), permits: Date.UTC(2026, 11, 9) } });

test('Denver shard names are pinned', () => {
  assert.deepEqual(['QUILLON', 'SAMPLE', 'EXAMPLE', 'ZEPHYR', 'MARIGOLD', '9000000000001'].map((c) => shardOf(c)), ['31', '14', '12', '39', '58', '18']);
  assert.equal(shardName(7), '07');
  assert.equal(parcelShardPath('31'), 'place/denver/parcels/31.json');
  assert.equal(indexShardPath('18'), 'place/denver/index/18.json');
  assert.equal(STATE_PATH, 'place/denver/state.json');
});

test('a built Denver shard and the state document are pinned byte for byte, and so is the whole set', () => {
  const b = built();
  assert.equal(b.ok, true);
  assert.equal(b.bytes, 34068);
  assert.equal(JSON.stringify(b.docs['place/denver/parcels/31.json']), '{"schema":1,"pullId":"pin-1","pulledOn":"2026-12-12","kind":"denver-parcels","layerEdited":"2026-12-09","cols":["s","n","ns","pre","name","type","post","utype","unit","zip","class","dclass","zone","land","imp","total","asLocal","asSch","landArea","resYear","resArea","comYear","comGross","comNet","struct","units","saleDate","salePrice"],"permitCols":["no","issued","class","units","valuation","final","cancel","co"],"parcels":[[["9000000000001",4417,null,"E","QUILLON","WAY",null,null,null,"80299","1225","MF5P","G-MU-5",1000000,6650000,7650000,500000,480000,20000,null,0,1998,90000,80000,"Apartment",118,"2017-07-14",5000000],[["2026-COMMCON-0001","2026-06-01","Alteration/Tenant Finish",0,250000,null,"No",null]]]]}');
  assert.equal(JSON.stringify(b.docs[STATE_PATH]), '{"schema":1,"pullId":"pin-1","pulledOn":"2026-12-12","kind":"denver-state","complete":true,"layers":{"parcels":{"edited":"2026-12-09","read":2,"kept":2},"permits":{"edited":"2026-12-09","read":2,"stored":2}},"counts":{"parcelsRead":2,"parcelsKept":2,"parcelsDropped":{"schedule":0,"class":0,"duplicate":0},"permitsRead":2,"permitsStored":2,"permitsDropped":{"number":0,"date":0,"window":0,"unlinked":0,"ambiguous":0,"duplicate":0},"notOnList":{"classLabel":0,"classCode":0,"zone":0,"structure":0,"permitClass":0,"cancel":0}},"bytes":34068,"documents":129}');
  const names = Object.keys(b.docs).sort();
  assert.equal(names.length, 129);
  assert.equal(createHash('sha256').update(names.map((n) => `${n}\n${JSON.stringify(b.docs[n])}`).join('\n')).digest('hex'), '573732a6804cfe3ba5da7dae44b84867eb9e3420b0fc5838e25e17f2cfeae60c');
});
